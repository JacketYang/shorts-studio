import {
  auditPublishMetadata,
  diversifyMetadataLocal,
  type MetadataAuditReport,
} from '../domain/metadata-guard.ts';
import { evaluateNovelty, type NoveltyContext } from '../domain/novelty.ts';
import type { ChannelProfile, NoveltyReport, VideoSpec } from '../domain/types.ts';
import { toWorkbenchEnqueueItem, workbenchItemToStudioSpec } from './bridge.ts';
import type { Recipe } from './catalog/catalog.ts';
import type { VideoSpec as WorkbenchSpec } from './engine/types.ts';
import { THEMES } from './engine/util.ts';
import { buildScene } from './scenes/index.ts';

export const GATE_A_BLOCKED_ENGINES = new Set([
  'sorting',
  'sortrace',
  'rps',
  'plinko',
  'galton',
  'sieve',
  'race',
]);

const ACADEMIC_JARGON_RE =
  /\b(?:spectral footprint|array inversions?|bidirectional swaps?|boundary-triggered|ballistic physics)\b/i;

export interface WorkbenchMetaOverride {
  title: string;
  hook: string;
  description: string;
  tags: string[];
}

export interface WorkbenchAuditReport {
  passed: boolean;
  score: number;
  novelty: NoveltyReport;
  metadata: MetadataAuditReport;
  reasons: string[];
}

export interface WorkbenchAuditContext {
  channelProfile: ChannelProfile;
  channelHistory: NoveltyContext['channelHistory'];
  crossChannelSpecs: NoveltyContext['crossChannelSpecs'];
  recentTitles: string[];
  forbiddenTopics?: string[];
  now?: Date;
}

export function buildAuditContextFromHistory(params: {
  channelProfile: ChannelProfile;
  specs: Array<{ id: string; channel_id: string; spec: VideoSpec; created_at: string; status?: string }>;
  renders: Array<{ spec_id: string; file_sha256: string }>;
  videos: Array<{ spec_id: string; scheduled_at: string; state: string }>;
  remoteTitles?: string[];
  now?: Date;
}): WorkbenchAuditContext {
  const channelId = params.channelProfile.channel_id;
  const renderShaBySpec = new Map<string, string>();
  for (const r of params.renders) {
    renderShaBySpec.set(r.spec_id, r.file_sha256);
  }
  const scheduledBySpec = new Map<string, string>();
  const activeVideoSpecs = new Set<string>();
  for (const v of params.videos) {
    if (v.state !== 'withdrawn') {
      activeVideoSpecs.add(v.spec_id);
      scheduledBySpec.set(v.spec_id, v.scheduled_at);
    }
  }

  const channelHistory: NoveltyContext['channelHistory'] = [];
  const crossChannelSpecs: NoveltyContext['crossChannelSpecs'] = [];
  const recentTitles: string[] = [...(params.remoteTitles ?? [])];

  const committedStatuses = new Set(['scheduled', 'published', 'measured']);
  for (const s of params.specs) {
    const fileSha = renderShaBySpec.get(s.id);
    if (s.status && !committedStatuses.has(s.status) && !activeVideoSpecs.has(s.id)) {
      continue;
    }
    if (s.channel_id === channelId) {
      channelHistory.push({
        spec_id: s.id,
        spec: s.spec,
        created_at: s.created_at,
        scheduled_at: scheduledBySpec.get(s.id),
        file_sha256: fileSha,
      });
      if (s.spec.publish.title) recentTitles.push(s.spec.publish.title);
    } else {
      crossChannelSpecs.push({
        channel_id: s.channel_id,
        spec: s.spec,
        file_sha256: fileSha,
      });
    }
  }

  return {
    channelProfile: params.channelProfile,
    channelHistory,
    crossChannelSpecs,
    recentTitles,
    forbiddenTopics: params.channelProfile.brand.forbidden_topics,
    now: params.now,
  };
}

export function auditWorkbenchSpecStrict(
  wbSpec: WorkbenchSpec,
  ctx: WorkbenchAuditContext
): WorkbenchAuditReport {
  const studioSpec = workbenchItemToStudioSpec(
    toWorkbenchEnqueueItem(wbSpec, 25),
    ctx.channelProfile.channel_id || 'workbench'
  );
  const novelty = evaluateNovelty(studioSpec, {
    channelProfile: ctx.channelProfile,
    channelHistory: ctx.channelHistory,
    crossChannelSpecs: ctx.crossChannelSpecs,
    now: ctx.now,
  });

  const metadata = auditPublishMetadata({
    title: wbSpec.title,
    hookLine: wbSpec.hook,
    description: wbSpec.description,
    tags: wbSpec.tags,
    recentTitles: ctx.recentTitles,
    forbiddenTopics: ctx.forbiddenTopics ?? ctx.channelProfile.brand.forbidden_topics,
  });

  const reasons: string[] = [];
  for (const v of novelty.violations) {
    reasons.push(v.message);
  }
  for (const issue of metadata.issues) {
    if (
      issue.level === 'error' ||
      issue.code === 'AI_SLOP_FILLER' ||
      issue.code === 'TITLE_HASHTAG_SPAM' ||
      issue.code.startsWith('DUP_')
    ) {
      reasons.push(issue.message);
    }
  }

  const strictMetaClean =
    metadata.passed &&
    !metadata.issues.some(
      (i) =>
        i.code === 'POLICY_AI_SLOP_CLICHE' ||
        i.code === 'AI_SLOP_FILLER' ||
        i.code === 'TITLE_HASHTAG_SPAM' ||
        i.code.startsWith('DUP_')
    );

  const passed = novelty.verdict === 'pass' && strictMetaClean;
  const score = Math.round(novelty.score * 0.6 + metadata.score * 0.4);

  return {
    passed,
    score,
    novelty,
    metadata,
    reasons: Array.from(new Set(reasons)),
  };
}

export interface PassingVariantResult {
  variant: number;
  spec: WorkbenchSpec;
  metaOverride?: WorkbenchMetaOverride;
  audit: WorkbenchAuditReport;
}

export function findPassingVariant(
  recipe: Recipe,
  currentVariant: number,
  ctx: WorkbenchAuditContext,
  maxTries = 18
): PassingVariantResult {
  let best: PassingVariantResult | null = null;

  for (let step = 1; step <= maxTries; step++) {
    const v = currentVariant + step;
    const raw = recipe.spec(v);
    const directAudit = auditWorkbenchSpecStrict(raw, ctx);
    if (directAudit.passed) {
      return { variant: v, spec: raw, audit: directAudit };
    }

    const div = diversifyMetadataLocal({
      id: raw.id,
      engine: raw.engine,
      category: raw.category,
      baseTitle: raw.title,
      hookLine: raw.hook,
      description: raw.description,
      tags: raw.tags,
      params: raw.params,
      seed: raw.seed,
      variant: v,
      recentTitles: ctx.recentTitles,
      forbiddenTopics: ctx.forbiddenTopics ?? ctx.channelProfile.brand.forbidden_topics,
    });

    const mutated: WorkbenchSpec = {
      ...raw,
      title: div.title,
      hook: div.hookLine,
      description: div.description,
      tags: div.tags,
    };
    const mutatedAudit = auditWorkbenchSpecStrict(mutated, ctx);
    const candidate: PassingVariantResult = {
      variant: v,
      spec: mutated,
      metaOverride: {
        title: div.title,
        hook: div.hookLine,
        description: div.description,
        tags: div.tags,
      },
      audit: mutatedAudit,
    };

    if (mutatedAudit.passed) {
      return candidate;
    }

    if (!best || candidate.audit.score > best.audit.score) {
      best = candidate;
    }
    if (!best || directAudit.score > best.audit.score) {
      best = { variant: v, spec: raw, audit: directAudit };
    }
  }

  return best!;
}

export interface DiverseBatchSelection {
  picks: Array<{
    recipeId: string;
    variant: number;
    spec: WorkbenchSpec;
    metaOverride?: WorkbenchMetaOverride;
    audit: WorkbenchAuditReport;
  }>;
  variantsUpdate: Record<string, number>;
  metaOverridesUpdate: Record<string, WorkbenchMetaOverride>;
}

export function computeEngineBoostsFromRemote(
  remoteVideos: Array<{ title: string; views: number; stayed_to_watch_pct: number; avg_view_pct?: number; subs_gained?: number; is_legacy?: boolean; series_tag?: string }>
): Record<string, number> {
  const boosts: Record<string, number> = {};
  const acc = new Map<string, { weight: number; scoreSum: number }>();
  const add = (key: string, score: number, weight: number) => {
    const cur = acc.get(key) ?? { weight: 0, scoreSum: 0 };
    cur.weight += weight;
    cur.scoreSum += score * weight;
    acc.set(key, cur);
  };

  for (const v of remoteVideos) {
    if (v.is_legacy || v.views <= 0) continue;
    const t = v.title.toLowerCase();
    const stayed = v.stayed_to_watch_pct || 45;
    // Cap loop-inflated avg_view_pct at 100% (same rule as domain/analytics.ts)
    const avgView = Math.min(100, v.avg_view_pct ?? 60);
    const subs = v.subs_gained ?? 0;
    const subsPer1k = v.views > 0 ? (subs / v.views) * 1000 : 0;
    // Performance score centered around 0: >0 means outperforms channel baseline (~48% stayed, ~0.5 subs/1K)
    const lowStayPenalty = stayed > 0 && stayed < 38 ? -1.4 : 0;
    const zeroSubPenalty = v.views >= 300 && subs === 0 && stayed < 55 ? -0.35 : 0;
    const perf =
      (stayed - 48) * 0.1 +
      (avgView - 65) * 0.02 +
      (subsPer1k - 0.5) * 0.35 +
      subs * 0.12 +
      lowStayPenalty +
      zeroSubPenalty;
    const w = Math.min(3, Math.log10(Math.max(10, v.views)) / 2);

    if (/\bpendulum\b|\bpendulums\b|\bswing/.test(t)) add('pendwave', perf, w);
    else if (/\borbit|\bplanet|\balign/.test(t)) add('orbits', perf, w);
    else if (/\bcanon\b.*\bvoice|voice.*\bcanon/.test(t)) add('canon', perf, w);
    else if (/\brok\b|\brock-paper-scissors|\brock paper scissors/.test(t)) add('rps', perf, w);
    else if (/\bvs\b.*sort|sort.*\bvs\b/.test(t)) add('sortrace', perf, w);
    else if (/\bplinko\b|\bcolor bins?\b|\bhopper\b|(?:ball|marble)s?.*\bbins?\b/.test(t)) add('plinko', perf, w);
    else if (/\b(?:bubble|insertion|selection|quick|merge|heap|shell|comb|cocktail|radix|odd-even)\b|\bsorting\b|\barray inversions?\b/.test(t)) add('sorting', perf, w);
    else if (/\bfalling\b.*\b(?:sphere|spheres|note|notes|chord|chords)\b|\bdrop height\b|\brain\b/.test(t)) add('rain', perf, w);
    else if (/\bring\b|\bcavity\b|\bstar\b/.test(t)) add('ring', perf, w);
    else if (/\bmultiply|\bcloning\b|\bemitter\b|\bchoir\b/.test(t)) add('multiply', perf, w);
    else if (/\bpi\b|\bcollision|\b100\^/.test(t)) add('pi', perf, w);
    else if (/\bramp|\bbrachistochrone\b/.test(t)) add('race', perf, w);
    else if (/\bchladni\b|\bnodal\b|\bsand plate\b/.test(t)) add('chladni', perf, w);
    else if (/\b3-body\b|\bslingshot\b|\bfigure-8\b|\blagrange\b|\bgravity\b/.test(t)) add('gravity', perf, w);
    else if (/\bpolyrhythm\b|\bmandala\b|\bunison\b/.test(t)) add('polyrhythm', perf, w);
    else if (/\btorus\b|\bknot\b|\b3d\b/.test(t)) add('torus3d', perf, w);
    else if (/\bxylophone\b|\bbounce|\bhop\b|mountain king|canon in d|ode to joy|elise|turkish march/.test(t)) add('hop', perf, w);
  }

  for (const [key, agg] of acc.entries()) {
    boosts[key] = Number((agg.scoreSum / Math.max(0.5, agg.weight)).toFixed(3));
  }

  // Structural channel priors aligned with real Loops & Laws data (56 videos, +38 subs):
  // Boost proven classical-melody & pendulum/physics winners; suppress low-stay sorting/sortrace/rps drags.
  if (remoteVideos.some((v) => !v.is_legacy && v.views > 0)) {
    boosts.galton = Math.min(boosts.galton ?? -1.5, -1.5);
    boosts.sieve = Math.min(boosts.sieve ?? -1.3, -1.3);
    boosts.race = Math.min(boosts.race ?? -1.0, -1.0);
    boosts.sorting = Math.min(boosts.sorting ?? -0.9, -0.9);
    boosts.sortrace = Math.min(boosts.sortrace ?? -0.8, -0.8);
    boosts.rps = Math.min(boosts.rps ?? -0.6, -0.6);
    boosts.plinko = Math.min(boosts.plinko ?? -0.5, -0.5);
    boosts.rain = Math.max(boosts.rain ?? 0, 1.2);
    boosts.pendwave = Math.max(boosts.pendwave ?? 0, 1.2);
    boosts.ring = Math.max(boosts.ring ?? 0, 1.1);
    boosts.hop = Math.max(boosts.hop ?? 0, 1.0);
    boosts.multiply = Math.max(boosts.multiply ?? 0, 0.95);
    boosts.canon = Math.max(boosts.canon ?? 0, 0.9);
    boosts.pi = Math.max(boosts.pi ?? 0, 0.8);
    boosts.chladni = Math.max(boosts.chladni ?? 0, 0.7);
    boosts.gravity = Math.max(boosts.gravity ?? 0, 0.65);
    boosts.polyrhythm = Math.max(boosts.polyrhythm ?? 0, 0.65);
    boosts.torus3d = Math.max(boosts.torus3d ?? 0, 0.55);
  }

  return boosts;
}

export function pickDiversePassBatch(
  recipes: Recipe[],
  count: number,
  ctx: WorkbenchAuditContext,
  options?: {
    currentVariants?: Record<string, number>;
    excludeBaseIds?: Set<string>;
    analyticsBoost?: Record<string, number>;
    focus?: 'balanced' | 'gate_a_bleed_stop';
  }
): DiverseBatchSelection {
  const baseNow = ctx.now ?? new Date();
  const effectiveCap = ctx.channelProfile.is_new_channel
    ? Math.min(ctx.channelProfile.daily_cap, 2)
    : Math.max(1, ctx.channelProfile.daily_cap);

  const todayPrefix = baseNow.toISOString().slice(0, 10);
  const existingToday = ctx.channelHistory.filter((h) =>
    (h.scheduled_at ?? h.created_at).startsWith(todayPrefix)
  ).length;

  const simHistory: NoveltyContext['channelHistory'] = [...ctx.channelHistory];
  const simRecentTitles: string[] = [...ctx.recentTitles];
  const excluded = new Set(options?.excludeBaseIds ?? []);
  const usedEngines = new Set<string>();
  const usedBaseIds = new Set<string>();
  const boost = options?.analyticsBoost ?? {};
  const bleedStop = options?.focus === 'gate_a_bleed_stop';

  const categories = ['music', 'phys', 'math', 'algo', 'sort'];
  const byCategory = new Map<string, Recipe[]>();
  for (const c of categories) byCategory.set(c, []);
  for (const r of recipes) {
    if (excluded.has(r.id)) continue;
    if (bleedStop && GATE_A_BLOCKED_ENGINES.has(r.engine)) continue;
    const list = byCategory.get(r.category) ?? [];
    list.push(r);
    byCategory.set(r.category, list);
  }

  // Focus cadence on proven winners: classical music physics + pendulum/physics wonders (25-30s sweet spot)
  const hasAnalytics = Object.keys(boost).length > 0;
  const categorySchedule = bleedStop
    ? ['music', 'phys', 'music', 'phys', 'music', 'phys', 'music']
    : hasAnalytics
      ? ['music', 'phys', 'music', 'phys', 'math', 'music', 'phys', 'music', 'math', 'phys']
      : ['phys', 'music', 'math', 'algo', 'phys', 'music', 'sort'];

  const picks: DiverseBatchSelection['picks'] = [];
  const variantsUpdate: Record<string, number> = {};
  const metaOverridesUpdate: Record<string, WorkbenchMetaOverride> = {};
  const durationCache = new Map<string, number>();
  const getDurationCached = (recipeId: string, variant: number, spec: WorkbenchSpec): number => {
    const key = `${recipeId}:${variant}`;
    const hit = durationCache.get(key);
    if (hit !== undefined) return hit;
    const dur = buildScene(spec).duration;
    durationCache.set(key, dur);
    return dur;
  };
  let wantLight: boolean | null = null;
  let dayOffset = existingToday >= effectiveCap ? 1 : 0;
  let slotsInDay = dayOffset === 0 ? existingToday : 0;

  for (let round = 0; round < count * 4 && picks.length < count; round++) {
    const targetCat = categorySchedule[round % categorySchedule.length];
    const pool = byCategory.get(targetCat) ?? recipes;
    if (pool.length === 0) continue;

    // Prioritize unseen engines, avoid jargon titles, prefer 25-30s sweet spot in bleed-stop mode, then analytics boost
    const sortedPool = [...pool].sort((a, b) => {
      const aUsed = usedEngines.has(a.engine) ? 1 : 0;
      const bUsed = usedEngines.has(b.engine) ? 1 : 0;
      if (aUsed !== bUsed) return aUsed - bUsed;

      const va = options?.currentVariants?.[a.id] ?? 0;
      const vb = options?.currentVariants?.[b.id] ?? 0;
      const sa = a.spec(va);
      const sb = b.spec(vb);

      if (bleedStop) {
        const aJargon = ACADEMIC_JARGON_RE.test(sa.title) ? 1 : 0;
        const bJargon = ACADEMIC_JARGON_RE.test(sb.title) ? 1 : 0;
        if (aJargon !== bJargon) return aJargon - bJargon;

        const aDur = getDurationCached(a.id, va, sa);
        const bDur = getDurationCached(b.id, vb, sb);
        const aSweet = aDur >= 25 && aDur <= 30 ? 0 : 1;
        const bSweet = bDur >= 25 && bDur <= 30 ? 0 : 1;
        if (aSweet !== bSweet) return aSweet - bSweet;
      }

      if (hasAnalytics) {
        const ab = boost[a.engine] ?? 0;
        const bb = boost[b.engine] ?? 0;
        if (Math.abs(bb - ab) > 0.15) return bb - ab;
      }
      if (wantLight !== null) {
        const ta = THEMES[sa.theme % THEMES.length].isLight === wantLight ? 0 : 1;
        const tb = THEMES[sb.theme % THEMES.length].isLight === wantLight ? 0 : 1;
        if (ta !== tb) return ta - tb;
      }
      return 0;
    });

    const stepNow = new Date(baseNow.getTime() + dayOffset * 86_400_000);
    const stepCtx: WorkbenchAuditContext = {
      ...ctx,
      channelHistory: simHistory,
      recentTitles: simRecentTitles,
      now: stepNow,
    };

    let chosen: DiverseBatchSelection['picks'][number] | null = null;
    const roundBlockedNonSeriesEngines = new Set<string>();

    for (const recipe of sortedPool) {
      if (usedBaseIds.has(recipe.id)) continue;
      if (roundBlockedNonSeriesEngines.has(recipe.engine)) continue;

      const curV = options?.currentVariants?.[recipe.id] ?? 0;
      const curSpec = recipe.spec(curV);
      if (bleedStop && buildScene(curSpec).duration < 20) {
        continue;
      }
      const curAudit = auditWorkbenchSpecStrict(curSpec, stepCtx);
      const curLight = THEMES[curSpec.theme % THEMES.length].isLight;

      if (curAudit.passed && (wantLight === null || curLight === wantLight || round >= categories.length * 2)) {
        chosen = {
          recipeId: recipe.id,
          variant: curV,
          spec: curSpec,
          audit: curAudit,
        };
        break;
      }

      const violationRules = new Set(curAudit.novelty.violations.map((v) => v.rule));
      const hasEngineCap =
        violationRules.has('R1_MECHANIC_7D_CAP') || violationRules.has('R1_MECHANIC_30D_RATIO');
      if (hasEngineCap) {
        if (!curSpec.title.toLowerCase().includes('part ')) {
          roundBlockedNonSeriesEngines.add(recipe.engine);
        }
        continue;
      }
      if (violationRules.has('R6_CHANNEL_DAILY_CAP') || violationRules.has('R8_SERIES_WEEKLY_CAP')) {
        continue;
      }
      if (violationRules.has('R3_MUSIC_14D_COOLDOWN')) {
        const nextSpec = recipe.spec(curV + 1);
        const curSong = (curSpec.params as { song?: { name?: string } })?.song?.name;
        const nextSong = (nextSpec.params as { song?: { name?: string } })?.song?.name;
        if (curSong && curSong === nextSong) {
          continue;
        }
      }

      const mutated = findPassingVariant(recipe, curV, stepCtx, 12);
      if (mutated.audit.passed && (!bleedStop || buildScene(mutated.spec).duration >= 20)) {
        chosen = {
          recipeId: recipe.id,
          variant: mutated.variant,
          spec: mutated.spec,
          metaOverride: mutated.metaOverride,
          audit: mutated.audit,
        };
        break;
      }
    }

    if (!chosen) continue;

    usedBaseIds.add(chosen.recipeId);
    usedEngines.add(chosen.spec.engine);
    wantLight = !THEMES[chosen.spec.theme % THEMES.length].isLight;
    picks.push(chosen);
    variantsUpdate[chosen.recipeId] = chosen.variant;
    if (chosen.metaOverride) {
      metaOverridesUpdate[chosen.spec.id] = chosen.metaOverride;
    }

    const studioSpec = workbenchItemToStudioSpec(
      toWorkbenchEnqueueItem(chosen.spec, 25),
      ctx.channelProfile.channel_id || 'workbench'
    );
    const stamp = stepNow.toISOString();
    simHistory.unshift({
      spec_id: `sim-pick-${picks.length}`,
      spec: studioSpec,
      created_at: stamp,
      scheduled_at: stamp,
    });
    simRecentTitles.unshift(chosen.spec.title);

    slotsInDay++;
    if (slotsInDay >= effectiveCap) {
      dayOffset++;
      slotsInDay = 0;
    }
  }

  return { picks, variantsUpdate, metaOverridesUpdate };
}

export type CompilationThemeId =
  | 'pendulum-hypnosis'
  | 'classical-arcade'
  | 'kinetic-chain'
  | 'satisfying-mix';

export interface CompilationThemePreset {
  id: CompilationThemeId;
  labelZh: string;
  summaryZh: string;
  subtitleEn: string;
  defaultTitle: string;
  engines: string[];
}

export const COMPILATION_THEME_PRESETS: CompilationThemePreset[] = [
  {
    id: 'pendulum-hypnosis',
    labelZh: '钟摆谐振 & 轨道催眠',
    summaryZh: '全章统一为周期摆动、相位对齐与双摆/轨道几何运动，视觉气质高度一致，适合深度专注与助眠长播放。',
    subtitleEn: 'Phase-locked pendulum waves, double pendulums, and harmonic orbital loops in stereo.',
    defaultTitle: 'Watch 15 Pendulums Drift Into Chaos and Snap Back Into Sync',
    engines: ['pendwave', 'orbits', 'dpend', 'lissa', 'spiro', 'epicycle'],
  },
  {
    id: 'classical-arcade',
    labelZh: '古典名曲物理奏乐马拉松',
    summaryZh: '全章围绕可辨识古典名曲（弹跳/雨滴/圆环/卡农/裂变）按不重复曲目串联，靠“听歌+猜曲名”拉满完播。',
    subtitleEn: 'Iconic classical melodies performed by real-time physics collisions and bouncing spheres.',
    defaultTitle: 'Classical Masterpieces Played by Real-Time Physics Simulations',
    engines: ['hop', 'rain', 'ring', 'canon', 'multiply'],
  },
  {
    id: 'kinetic-chain',
    labelZh: '声波驻波 & 几何共振精选',
    summaryZh: '全章聚焦克拉尼驻波、引力井、多声部节奏与三维环面动力学，声画张力连贯统一。',
    subtitleEn: 'Acoustic nodal patterns, gravity wells, polyrhythms, and 3D torus dynamics.',
    defaultTitle: 'When Sound Waves Turn Into Geometry — Polyrhythms & Resonance',
    engines: ['chladni', 'gravity', 'polyrhythm', 'torus3d', 'times', 'rps'],
  },
  {
    id: 'satisfying-mix',
    labelZh: '高留存数据驱动精选串烧',
    summaryZh: '按当前频道 Analytics 留存加权挑选高表现引擎，自动平衡冷暖配色与节拍递增。',
    subtitleEn: 'Curated deterministic physics and procedural music simulations with seamless audio.',
    defaultTitle: 'Physics Simulations That Actually Line Up With the Music',
    engines: [
      'pendwave',
      'chladni',
      'polyrhythm',
      'orbits',
      'rain',
      'canon',
      'hop',
      'ring',
      'gravity',
      'torus3d',
      'multiply',
      'times',
      'spiro',
      'epicycle',
      'lissa',
      'rps',
    ],
  },
];

export interface CompilationRecipePick {
  recipeId: string;
  variant: number;
  spec: WorkbenchSpec;
  durationSec: number;
}

export interface CompilationRecipeBatch {
  picks: CompilationRecipePick[];
  estimatedTotalSec: number;
  themeId: CompilationThemeId;
  recommendedTitle: string;
}

export function pickCompilationRecipeBatch(
  recipes: Recipe[],
  count: number,
  options?: {
    excludeBaseIds?: Set<string>;
    analyticsBoost?: Record<string, number>;
    preferEngines?: string[];
    themeId?: CompilationThemeId;
  }
): CompilationRecipeBatch {
  const excluded = new Set(options?.excludeBaseIds ?? []);
  const boost = options?.analyticsBoost ?? {};
  const themePreset =
    COMPILATION_THEME_PRESETS.find((t) => t.id === (options?.themeId ?? 'satisfying-mix')) ??
    COMPILATION_THEME_PRESETS[3];
  const strictEngines =
    options?.themeId && options.themeId !== 'satisfying-mix'
      ? new Set(themePreset.engines)
      : null;

  const engineOrder = options?.preferEngines ?? themePreset.engines;
  const engineRank = new Map<string, number>();
  engineOrder.forEach((eng, idx) => {
    engineRank.set(eng, 1.15 - idx * 0.05);
  });

  const collectCandidates = (enforceStrictTheme: boolean) => {
    const out: Array<{
      recipe: Recipe;
      spec: WorkbenchSpec;
      durationSec: number;
      score: number;
      songName: string;
      isLight: boolean;
    }> = [];
    for (const r of recipes) {
      if (excluded.has(r.id)) continue;
      if (GATE_A_BLOCKED_ENGINES.has(r.engine)) continue;
      if (enforceStrictTheme && strictEngines && !strictEngines.has(r.engine)) continue;
      const spec = r.spec(0);
      const durationSec = Math.round(buildScene(spec).duration);
      if (durationSec < 20 || durationSec > 35) continue;
      const basePref = engineRank.get(r.engine) ?? 0.25;
      const remoteBoost = boost[r.engine] ?? 0;
      const sweetSpotBonus = durationSec >= 22 && durationSec <= 30 ? 0.45 : 0;
      const songName = String((spec.params as { song?: { name?: string } })?.song?.name ?? '');
      const isLight = THEMES[((spec.theme % THEMES.length) + THEMES.length) % THEMES.length].isLight;
      out.push({
        recipe: r,
        spec,
        durationSec,
        score: basePref + remoteBoost * 0.6 + sweetSpotBonus,
        songName,
        isLight,
      });
    }
    return out;
  };

  let candidates = collectCandidates(true);
  if (candidates.length < count && strictEngines) {
    candidates = collectCandidates(false);
  }

  candidates.sort((a, b) => b.score - a.score || b.durationSec - a.durationSec);

  const picks: CompilationRecipePick[] = [];
  const usedIds = new Set<string>();
  const engineCounts = new Map<string, number>();
  const songCounts = new Map<string, number>();
  let lastSong = '';
  let lastEngine = '';
  let wantLight: boolean | null = null;

  for (let slot = 0; slot < count && candidates.length > 0; slot++) {
    let bestIdx = -1;
    let bestSlotScore = -Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (usedIds.has(c.recipe.id)) continue;
      const eCount = engineCounts.get(c.recipe.engine) ?? 0;
      const sCount = c.songName ? songCounts.get(c.songName) ?? 0 : 0;
      let slotScore = c.score - eCount * (strictEngines ? 0.9 : 1.4) - sCount * 2.2;
      if (c.recipe.engine === lastEngine) slotScore -= 2.0;
      if (c.songName && c.songName === lastSong) slotScore -= 2.5;
      if (wantLight !== null && c.isLight === wantLight) slotScore += 0.35;
      if (slotScore > bestSlotScore) {
        bestSlotScore = slotScore;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    const chosen = candidates[bestIdx];
    usedIds.add(chosen.recipe.id);
    engineCounts.set(chosen.recipe.engine, (engineCounts.get(chosen.recipe.engine) ?? 0) + 1);
    if (chosen.songName) {
      songCounts.set(chosen.songName, (songCounts.get(chosen.songName) ?? 0) + 1);
    }
    lastEngine = chosen.recipe.engine;
    lastSong = chosen.songName;
    wantLight = !chosen.isLight;
    picks.push({
      recipeId: chosen.recipe.id,
      variant: 0,
      spec: chosen.spec,
      durationSec: chosen.durationSec,
    });
  }

  const estimatedTotalSec = picks.reduce((sum, p) => sum + p.durationSec, 0);
  return {
    picks,
    estimatedTotalSec,
    themeId: themePreset.id,
    recommendedTitle: themePreset.defaultTitle,
  };
}


