import { Type } from '@google/genai';
import { computeScoreboardAndMix } from '../domain/bandit.ts';
import {
  auditPublishMetadata,
  diversifyMetadataLocal,
  sanitizeMetadataCandidate,
  type MetadataAuditReport,
} from '../domain/metadata-guard.ts';
import { normalizeTitleForDupCheck, sampleNovelCombos } from '../domain/novelty.ts';
import { TEMPLATE_REGISTRY } from '../domain/templates.ts';
import type {
  AiProviderConfig,
  Channel,
  ChannelProfile,
  CommentRecord,
  IdeaItem,
  MelodyEntry,
  ReferenceVideoRecord,
  RemoteVideo,
  RenderRecord,
  SpecRecord,
  TrendSignalRecord,
  VideoSpec,
  VisualQAResult,
} from '../domain/types.ts';
import {
  callStructuredAi,
  fetchAvailableAiModels,
  GEMINI_MODEL_T1,
  testAiConnection,
} from './ai-protocols.ts';
import { buildWorkbenchBindingForDraft } from '../workbench/bridge.ts';
import { THEMES } from '../workbench/engine/util.ts';
import { DEFAULT_AI_CONFIG, normalizeAiConfig } from './store.ts';

export { fetchAvailableAiModels, GEMINI_MODEL_T1, testAiConnection };

function assertBudgetAvailable(profile: ChannelProfile, currentMonthSpendUsd: number) {
  if (currentMonthSpendUsd >= profile.ai_budget_monthly_usd) {
    throw new Error(
      `频道本月 AI 预算已达上限 ($${currentMonthSpendUsd.toFixed(2)} / $${profile.ai_budget_monthly_usd.toFixed(2)})`
    );
  }
}

function estimateCost(tokensIn: number, tokensOut: number): number {
  return Number(((tokensIn * 0.1 + tokensOut * 0.4) / 1_000_000).toFixed(5));
}

function buildAnalyticsGuidance(remoteVideos: RemoteVideo[] = [], history: SpecRecord[] = []) {
  const scoreboard = computeScoreboardAndMix(remoteVideos, history);
  const armWeights: Record<string, number> = {};
  for (const arm of scoreboard.arms) {
    const key = arm.arm.split('·')[0].trim();
    if (TEMPLATE_REGISTRY[key]) {
      armWeights[key] = Math.max(armWeights[key] ?? -99, arm.thompsonSampleScore);
    }
  }

  const active = remoteVideos.filter((v) => !v.is_legacy && v.views > 0);
  const prefixCounts = new Map<string, number>();
  for (const v of active) {
    const p3 = normalizeTitleForDupCheck(v.title).split(' ').slice(0, 3).join(' ');
    if (p3) prefixCounts.set(p3, (prefixCounts.get(p3) ?? 0) + 1);
  }
  const fatiguedOpeners = Array.from(prefixCounts.entries())
    .filter(([, cnt]) => cnt >= 3)
    .map(([prefix, cnt]) => `"${prefix}..." (${cnt} videos)`);

  // Penalize ball-sort slightly in armWeights if it already saturated >= 6 active videos
  const ballSortCount = active.filter((v) => v.series_tag === 'ball-sort').length;
  if (ballSortCount >= 6) {
    armWeights['ball-sort'] = (armWeights['ball-sort'] ?? 0) - 2.5;
  }

  const ranked = [...active].sort(
    (a, b) =>
      b.engaged_views + (b.subs_gained - b.subs_lost) * 160 + b.stayed_to_watch_pct * 6 + Math.min(100, b.avg_view_pct) * 3 -
      (a.engaged_views + (a.subs_gained - a.subs_lost) * 160 + a.stayed_to_watch_pct * 6 + Math.min(100, a.avg_view_pct) * 3)
  );
  const topWinners = ranked.slice(0, 4).map(
    (v) =>
      `${v.title} [${v.duration_sec}s, ${v.views} views, ${v.stayed_to_watch_pct.toFixed(1)}% stayed, ${v.avg_view_pct.toFixed(0)}% avg view, +${v.subs_gained - v.subs_lost} subs]`
  );
  const underperformers = active
    .filter((v) => (v.stayed_to_watch_pct > 0 && v.stayed_to_watch_pct < 38) || (v.duration_sec > 32 && v.avg_view_pct > 0 && v.avg_view_pct < 60))
    .slice(0, 5)
    .map((v) => `${v.title} [${v.duration_sec}s, ${v.stayed_to_watch_pct.toFixed(1)}% stayed, ${v.avg_view_pct.toFixed(0)}% avg view]`);

  const midDropAlerts = active
    .filter((v) => v.stayed_to_watch_pct >= 52 && v.avg_view_pct > 0 && v.avg_view_pct < 62)
    .slice(0, 3)
    .map((v) => `${v.title} [${v.stayed_to_watch_pct.toFixed(1)}% stayed -> ${v.avg_view_pct.toFixed(0)}% avg view: tighten to 20-24s & boost midpoint escalation]`);

  return { scoreboard, armWeights, fatiguedOpeners, topWinners, underperformers, midDropAlerts };
}

function buildSpecFromCreativeDraft(params: {
  channel: Channel;
  profile: ChannelProfile;
  combo: {
    mechanic: string;
    arena: string;
    rule: string;
    music_piece: string;
    hook_style: VideoSpec['axes']['hook_style'];
    title_pattern: VideoSpec['axes']['title_pattern'];
    ending: VideoSpec['axes']['ending'];
  };
  item: Record<string, unknown>;
  idx: number;
  promptVersion: string;
  intensityStep?: number;
  generatorKind?: 'llm' | 'bot';
}): VideoSpec {
  const { combo, item, idx } = params;
  const step = Math.max(0, params.intensityStep ?? idx);
  const seed = Math.floor(100000 + Math.random() * 899999);
  const dur = Math.min(34, Math.max(15, Number(item.duration_sec) || 21 + (idx % 3) * 2));
  const hookLine = String(item.hook_line || 'Guess this physics melody').slice(0, 48);
  const title = String(item.title || `${combo.arena} ${combo.rule} simulation`).slice(0, 100);
  const isMelodyBounce = combo.mechanic === 'melody-bounce';
  const isPendulumWave = combo.mechanic === 'pendulum-wave';
  const isOrbitSync = combo.mechanic === 'orbit-sync';

  const paramsObj = isPendulumWave
    ? {
        pendulum: {
          count: 14 + step * 2,
          length_min: 0.22,
          length_step: Number((0.02 + step * 0.002).toFixed(3)),
          max_angle_deg: Math.min(64, 52 + step * 3),
          damping: 0.0,
        },
        rule: {
          type:
            combo.rule === 'phase-flip'
              ? 'phase_flip'
              : combo.rule === 'gravity-pulse'
                ? 'gravity_pulse'
                : 'harmonic_sweep',
          cycle_sec: 22 + step * 2,
        },
        note_trigger: { on: 'center_crossing', velocity_from: 'phase' },
      }
    : isOrbitSync
      ? {
          orbits: {
            count: 9 + step * 2,
            base_radius: 0.11,
            radius_step: 0.032,
            base_omega: Number((1.05 + step * 0.12).toFixed(2)),
            resonance_ratio: 0.14,
          },
          rule: {
            type:
              combo.rule === 'reverse-outer'
                ? 'reverse_outer'
                : combo.rule === 'pulse-rings'
                  ? 'pulse_rings'
                  : 'harmonic_align',
            trigger_angle_deg: -90,
          },
          note_trigger: { on: 'beam_crossing', velocity_from: 'orbit_index' },
        }
      : isMelodyBounce
        ? {
            arena: {
              shape: ['circle', 'hexagon', 'triangle', 'ellipse', 'polygon'].includes(combo.arena) ? combo.arena : 'hexagon',
              size: 0.78,
              wall_thickness: 0.012,
              rotation_deg_per_s: 12 + step * 5,
            },
            balls: {
              count_start: 1,
              radius: 0.024,
              speed: Number((0.82 + step * 0.1).toFixed(2)),
              restitution: 1.0,
              gravity: 0.12,
              max_count: 48 + step * 16,
            },
            rule: {
              type:
                combo.rule === 'grow-on-bounce'
                  ? 'grow_on_bounce'
                  : combo.rule === 'speed-up'
                    ? 'speed_up'
                    : combo.rule === 'shrink-wall'
                      ? 'shrink_wall'
                      : 'split_on_bounce',
              every_n_bounces: Math.max(1, 3 - (step % 2)),
              scale_factor: Number((1.03 + step * 0.01).toFixed(3)),
            },
            note_trigger: { on: 'ball_wall_collision', velocity_from: 'impact' },
          }
        : {
            balls: { count: 20 + step * 4, colors: ['#FF595E', '#FFCA3A', '#8AC926', '#1982C4'] },
            bins: { count: 4, layout: 'under-funnel' },
            mechanism: {
              pegs: { rows: 7 + (step % 2), jitter: Number((0.22 + step * 0.04).toFixed(2)) },
              gates: [{ type: 'moving', period_s: Math.max(1.4, Number((2.4 - step * 0.2).toFixed(1))) }],
              spiral: { enabled: combo.arena === 'spiral' },
            },
            goal: { type: 'sorted_by_color', celebrate: 'confetti-light' },
          };

  const specKey = `${combo.mechanic.slice(0, 2)}-${combo.arena}-${seed}-${idx}`;
  const wbBinding = buildWorkbenchBindingForDraft({
    mechanic: combo.mechanic,
    arena: combo.arena,
    rule: combo.rule,
    musicPiece: combo.music_piece,
    durationSec: dur,
    seed,
    step,
    hookLine,
    title,
    specKey,
    engineChoice: item.engine_choice,
    songChoice: item.song_choice,
    voiceChoice: item.voice_choice,
    tempoScaleChoice: item.tempo_scale,
    themeIndexChoice: item.theme_index,
  });
  const wbTheme = THEMES[wbBinding.themeIndex];
  const enrichedParams: Record<string, unknown> = {
    ...paramsObj,
    workbench_engine: wbBinding.engine,
    workbench_params: wbBinding.params,
    workbench_theme: wbBinding.themeIndex,
    workbench_category: wbBinding.category,
    workbench_cat_label: wbBinding.catLabel,
    workbench_hook: hookLine,
    workbench_filename: specKey,
  };

  const seriesSlug = typeof item.series_slug === 'string' && item.series_slug.trim() ? item.series_slug.trim() : null;

  return {
    schema: 'videospec/1',
    spec_key: specKey,
    channel_slug: params.channel.slug,
    concept: {
      working_title: String(item.working_title || title),
      hook_line: hookLine,
      hook_style: combo.hook_style,
      payoff: String(item.payoff || 'Satisfying physics progression synced to every note.'),
      emotion: 'satisfying',
      series: seriesSlug
        ? {
            slug: seriesSlug.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
            episode: Number(item.series_episode) || 1,
            title: String(item.series_title || seriesSlug),
          }
        : null,
      novelty_notes: String(
        item.novelty_notes || `New combination: ${combo.mechanic} (${wbBinding.engine}) in ${combo.arena} with ${combo.rule} and ${wbBinding.melodyRefId}`
      ),
      // T12：模型必须给出 twist；缺失时用一个兜底值而不是留空，
      // 否则这条 spec 会直接被 W106/W107 之外的校验拦下
      twist: String(item.twist || '').trim() || `${combo.rule} flips the whole set at the drop`,
    },
    format: {
      aspect: '9:16',
      width: 1080,
      height: 1920,
      fps: 30,
      duration_sec: wbBinding.durationSec,
      loop: { enabled: combo.ending === 'loop', mode: combo.ending === 'loop' ? 'audio-return' : 'none' },
    },
    scene: {
      template: combo.mechanic,
      template_version: '^1.0',
      seed,
      style: {
        palette: {
          family: wbBinding.paletteFamily,
          colors: wbBinding.paletteColors,
        },
        background: { type: 'gradient', colors: wbBinding.bgColors },
        trail: { enabled: true, length_frames: 16, fade: 0.85 },
        // T12：fx.level 限定 2 或 3（模型给别的值时向下夹到 2）
        fx: { level: (Number(item.fx_level) >= 3 ? 3 : 2) as 2 | 3 },
      },
      // T12：arc 必填，climax_at 夹到 0.8–0.9
      arc: {
        preset: (() => {
          const allowed = ['ramp', 'tease-then-build', 'wave', 'countdown', 'drop'] as const;
          const raw = String(item.arc_preset || '');
          return (allowed as readonly string[]).includes(raw) ? (raw as typeof allowed[number]) : 'ramp';
        })(),
        climax_at: Math.min(0.9, Math.max(0.8, Number(item.arc_climax_at) || 0.86)),
        hook_peek: true,
      },
      // T12：hud 计数器
      hud: {
        counter: (() => {
          const allowed = ['none', 'balls', 'notes', 'bounces', 'bins_filled'] as const;
          const raw = String(item.hud_counter || 'notes');
          return (allowed as readonly string[]).includes(raw)
            ? (raw as typeof allowed[number])
            : (combo.mechanic === 'ball-sort' ? 'bins_filled' : 'notes');
        })(),
        label: String(item.hud_label || (combo.mechanic === 'ball-sort' ? 'BINS' : 'NOTES')).slice(0, 24),
        position: 'bottom-safe' as const,
      },
      params: enrichedParams,
    },
    timeline: [
      {
        t: 0,
        dur: 1.8,
        type: 'text',
        role: 'hook',
        text: hookLine,
        position: 'top-safe',
        style: wbTheme?.isLight ? 'clean-dark-ink' : 'bold-white-shadow',
      },
      { t: -2.0, dur: 2.0, type: 'text', role: 'end_card', text: 'Wait for the loop', position: 'bottom-safe', style: 'small-white' },
    ],
    audio: {
      mode: 'sim-driven',
      music: {
        melody_ref: { source: 'library', id: wbBinding.melodyRefId },
        transpose: typeof wbBinding.params.transpose === 'number' ? wbBinding.params.transpose : 0,
        tempo_bpm: wbBinding.tempoBpm,
        instrument: wbBinding.instrument,
        note_mapping: 'per_collision',
        wrap: 'loop',
        reverb: 0.12,
      },
      mix: { target_lufs: -14, true_peak_db: -1 },
    },
    publish: {
      title,
      description: `${String(item.description || hookLine)}\n\n#physics #simulation #acoustics`,
      tags: ['physics simulation', 'kinetic acoustics', combo.mechanic, wbBinding.engine],
      category_id: '24',
      made_for_kids: false,
      contains_synthetic_media: false,
      default_language: 'en',
      first_comment: String(item.first_comment || 'Which phase shift sounded sharpest to you?').slice(0, 200),
      schedule: { mode: 'auto', window_local: ['17:00', '22:00'] },
    },
    axes: {
      mechanic: combo.mechanic,
      arena: combo.arena,
      rule: combo.rule,
      music_piece: wbBinding.melodyRefId,
      hook_style: combo.hook_style,
      title_pattern: combo.title_pattern,
      ending: combo.ending,
      palette_family: wbBinding.paletteFamily,
      instrument: wbBinding.instrument,
    },
    provenance: {
      generator: {
        kind: params.generatorKind ?? 'llm',
        model: String(item._model || GEMINI_MODEL_T1),
        prompt_version: params.promptVersion,
      },
      created_at: new Date().toISOString(),
    },
  };
}

function parseJsonArray(text: string): Array<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('AI 返回内容不是合法 JSON 格式，请检查当前生效引擎或重试');
  }
  if (Array.isArray(parsed)) return parsed as Array<Record<string, unknown>>;
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    for (const key of ['items', 'specs', 'ideas', 'data', 'results']) {
      if (Array.isArray(obj[key])) return obj[key] as Array<Record<string, unknown>>;
    }
  }
  return [];
}

function mechanicToEngine(mechanic: string): string {
  if (mechanic === 'ball-sort') return 'plinko';
  if (mechanic === 'pendulum-wave') return 'pendwave';
  if (mechanic === 'orbit-sync') return 'orbits';
  return 'hop';
}

function sanitizeAndFinalizeSpec(params: {
  spec: VideoSpec;
  melodies: MelodyEntry[];
  recentTitles: string[];
  existingKeys: Set<string>;
  forbiddenTopics: string[];
  variantIdx: number;
}): VideoSpec {
  const compliantMelodies = params.melodies.filter((m) =>
    ['public-domain', 'cc0', 'original'].includes(m.license)
  );
  const melodyPool = compliantMelodies.length > 0 ? compliantMelodies : params.melodies;
  const spec = structuredClone(params.spec);

  // 1. Ensure unique spec_key matching ^[a-z0-9-]{6,80}$
  let key = spec.spec_key
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 72);
  if (key.length < 6) key = `spec-${Date.now().toString(36)}-${params.variantIdx}`;
  while (params.existingKeys.has(key)) {
    key = `${key.slice(0, 62)}-${Math.random().toString(36).slice(2, 6)}`;
  }
  params.existingKeys.add(key);
  spec.spec_key = key;

  // 2. Ensure melody license & library existence
  if (spec.audio.mode !== 'none' && spec.audio.music?.melody_ref.source === 'library') {
    const refId = spec.audio.music.melody_ref.id;
    const found = melodyPool.find((m) => m.id === refId);
    const chosen = found ?? melodyPool[params.variantIdx % Math.max(1, melodyPool.length)];
    if (chosen) {
      spec.audio.music.melody_ref.id = chosen.id;
      spec.axes.music_piece = chosen.id;
    }
  }

  // 3. Enforce 9:16 Shorts format & safe-zone timeline items
  spec.format.aspect = '9:16';
  spec.format.width = 1080;
  spec.format.height = 1920;

  // 4. Sanitize publish metadata & auto-diversify if exact duplicate or audit failure
  const sanitized = sanitizeMetadataCandidate({
    title: spec.publish.title,
    hookLine: spec.concept.hook_line,
    description: spec.publish.description,
    tags: spec.publish.tags,
    forbiddenTopics: params.forbiddenTopics,
  });

  const audit = auditPublishMetadata({
    title: sanitized.title,
    hookLine: sanitized.hookLine,
    description: sanitized.description,
    tags: sanitized.tags,
    recentTitles: params.recentTitles,
    forbiddenTopics: params.forbiddenTopics,
  });

  if (!audit.passed) {
    const melTitle =
      melodyPool.find((m) => m.id === spec.axes.music_piece)?.title ?? spec.axes.music_piece;
    const diversified = diversifyMetadataLocal({
      id: spec.spec_key,
      engine: mechanicToEngine(spec.axes.mechanic),
      category: spec.axes.mechanic === 'ball-sort' ? 'sort' : spec.axes.mechanic === 'melody-bounce' ? 'music' : 'phys',
      baseTitle: `${sanitized.title} (${melTitle})`,
      hookLine: sanitized.hookLine || `${spec.axes.arena} ${spec.axes.rule}`,
      description: sanitized.description,
      tags: sanitized.tags,
      params: {
        song: { name: melTitle },
        dur: spec.format.duration_sec,
        voice: spec.audio.music?.instrument ?? 'marimba',
      },
      seed: spec.scene.seed,
      variant: params.variantIdx,
      recentTitles: params.recentTitles,
      forbiddenTopics: params.forbiddenTopics,
    });
    spec.publish.title = diversified.title;
    spec.publish.description = diversified.description;
    spec.publish.tags = diversified.tags;
    spec.concept.hook_line = diversified.hookLine;
  } else {
    spec.publish.title = sanitized.title;
    spec.publish.description = sanitized.description;
    spec.publish.tags = sanitized.tags;
    spec.concept.hook_line = sanitized.hookLine;
  }

  params.recentTitles.unshift(spec.publish.title);
  spec.concept.working_title = spec.publish.title.slice(0, 140);
  if (spec.concept.novelty_notes.trim().length < 22) {
    spec.concept.novelty_notes = `Switches to ${spec.axes.arena} arena with ${spec.axes.rule} dynamics synced to ${spec.axes.music_piece}.`;
  }
  if (!spec.concept.twist || spec.concept.twist.trim().length < 12) {
    spec.concept.twist = `At ${Math.round((spec.scene.arc?.climax_at ?? 0.85) * spec.format.duration_sec)}s the ${spec.axes.rule} cadence doubles cleanly.`;
  }

  // Sync hook timeline item in top-safe zone
  const hookEvt = spec.timeline.find((t) => t.type === 'text' && t.role === 'hook');
  if (hookEvt && hookEvt.type === 'text') {
    hookEvt.t = 0;
    hookEvt.dur = Math.min(2.0, hookEvt.dur || 1.6);
    hookEvt.position = 'top-safe';
    hookEvt.text = spec.concept.hook_line;
  } else {
    spec.timeline.unshift({
      t: 0,
      dur: 1.6,
      type: 'text',
      role: 'hook',
      text: spec.concept.hook_line,
      position: 'top-safe',
      style: 'bold-white-shadow',
    });
  }

  return spec;
}

export interface SeriesSourceProfile {
  mechanic: string;
  arena: string;
  rule: string;
  musicPiece: string;
  melodyTitle: string;
  seriesSlug: string;
  seriesTitle: string;
  nextEpisodeStart: number;
  previousTwist: string | null;
}

export function inferSeriesProfileFromSource(params: {
  sourceTitle: string;
  sourceVideo?: RemoteVideo | null;
  sourceSpec?: SpecRecord | null;
  history: SpecRecord[];
  melodies: MelodyEntry[];
}): SeriesSourceProfile {
  const titleLower = `${params.sourceTitle} ${params.sourceVideo?.title ?? ''}`.toLowerCase();
  const compliantMelodies = params.melodies.filter((m) =>
    ['public-domain', 'cc0', 'original'].includes(m.license)
  );
  const melodyPool = compliantMelodies.length > 0 ? compliantMelodies : params.melodies;

  // 1. Mechanic
  let mechanic = params.sourceSpec?.spec.axes.mechanic ?? '';
  if (!mechanic && params.sourceVideo?.series_tag && TEMPLATE_REGISTRY[params.sourceVideo.series_tag]) {
    mechanic = params.sourceVideo.series_tag;
  }
  if (!mechanic) {
    if (/bin|sort|peg|plinko/.test(titleLower)) mechanic = 'ball-sort';
    else if (/orbit|planet|resonance/.test(titleLower)) mechanic = 'orbit-sync';
    else if (/pendulum|wave|oscillat/.test(titleLower)) mechanic = 'pendulum-wave';
    else mechanic = 'melody-bounce';
  }
  const tmpl = TEMPLATE_REGISTRY[mechanic] ?? TEMPLATE_REGISTRY['melody-bounce'];

  // 2. Music piece
  let matchedMel =
    (params.sourceSpec
      ? melodyPool.find((m) => m.id === params.sourceSpec!.spec.axes.music_piece)
      : undefined) ??
    melodyPool.find((m) => titleLower.includes(m.title.toLowerCase())) ??
    melodyPool.find((m) => /canon/.test(titleLower) && m.id.includes('canon')) ??
    melodyPool.find((m) => /ode/.test(titleLower) && m.id.includes('ode')) ??
    melodyPool.find((m) => /elise/.test(titleLower) && m.id.includes('elise')) ??
    melodyPool.find((m) => m.license === 'public-domain') ??
    melodyPool[0];

  const musicPiece = matchedMel?.id ?? 'pd:canon-in-d';
  const melodyTitle = matchedMel?.title ?? 'Canon in D';

  // 3. Series slug & next episode number (avoid collisions across repeated clicks)
  const rawSlug =
    params.sourceSpec?.spec.concept.series?.slug ||
    (matchedMel ? `${mechanic.slice(0, 4)}-${matchedMel.id.replace(/[^a-z0-9]+/gi, '-')}` : mechanic);
  const seriesSlug = rawSlug
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'sequel-series';

  const seriesTitle =
    params.sourceSpec?.spec.concept.series?.title ||
    (matchedMel ? `${melodyTitle} Escalation` : `${tmpl.name} Series`);

  const maxEp = params.history.reduce((max, rec) => {
    if (rec.series_id === seriesSlug || rec.spec.concept.series?.slug === seriesSlug) {
      return Math.max(max, rec.episode ?? rec.spec.concept.series?.episode ?? 1);
    }
    return max;
  }, params.sourceSpec?.episode ?? 1);

  return {
    mechanic,
    arena: params.sourceSpec?.spec.axes.arena ?? tmpl.allowedAxes.arena[0] ?? 'hexagon',
    rule: params.sourceSpec?.spec.axes.rule ?? tmpl.allowedAxes.rule[0] ?? 'split-on-bounce',
    musicPiece,
    melodyTitle,
    seriesSlug,
    seriesTitle,
    nextEpisodeStart: maxEp + 1,
    previousTwist: params.sourceSpec?.spec.concept.twist ?? null,
  };
}

export async function generateSpecBatchWithGemini(params: {
  channel: Channel;
  profile: ChannelProfile;
  melodies: MelodyEntry[];
  history: SpecRecord[];
  remoteVideos?: RemoteVideo[];
  count: number;
  currentMonthSpendUsd: number;
  aiConfig?: AiProviderConfig;
}): Promise<{
  specs: VideoSpec[];
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  model: string;
}> {
  assertBudgetAvailable(params.profile, params.currentMonthSpendUsd);
  const cfg = normalizeAiConfig(params.aiConfig ?? DEFAULT_AI_CONFIG);

  const guidance = buildAnalyticsGuidance(params.remoteVideos, params.history);
  const combos = sampleNovelCombos(
    params.count,
    params.profile,
    params.melodies.map((m) => m.id),
    params.history,
    guidance.armWeights
  );

  const recentTitles = params.history.slice(0, 15).map((h) => h.spec.publish.title);
  const melodySummary = params.melodies.map((m) => `${m.id} (${m.title})`).join(', ');

  const systemInstruction = cfg.prompts.specgen_system;

  const prompt = `Channel: ${params.channel.slug} (${params.profile.niche}, tone: ${params.profile.brand.tone_rules})
Allowed templates: ${Object.keys(TEMPLATE_REGISTRY).join(', ')}
Available melodies: ${melodySummary}
Data-driven 60/30/10 Bandit recommendation: ${guidance.scoreboard.weeklyHighlight}
Top-performing videos on this channel (emulate their instant curiosity hook, 18-26s pacing, & recognizable musical payoff): ${JSON.stringify(guidance.topWinners)}
Low-retention or over-long videos to AVOID repeating (<38% stayed or >32s sag): ${JSON.stringify(guidance.underperformers)}
Mid-video drop alerts (strong opener but weak midpoint — inject 40%-80% escalation): ${JSON.stringify(guidance.midDropAlerts)}
Fatigued title openers strictly BANNED: ${JSON.stringify(guidance.fatiguedOpeners)}
Recent titles to avoid: ${JSON.stringify(recentTitles)}
Assigned combinations (${combos.length}): ${JSON.stringify(combos)}

Audio-Visual Engine Direction (CRITICAL for visual impact & energetic sound):
- Choose varied high-impact engines in "engine_choice": chladni (sand nodal plate), gravity (3-body slingshot), polyrhythm (mandala sync), torus3d (3D torus knot), hop (3-round speedup), rain (chord waterfall), ring (spinning star ring), multiply (cloning storm), pendwave, orbits, plinko, sorting, spiro, epicycle, dpend, lorenz, pi, race.
- Choose high-energy recognizable public-domain songs in "song_choice": mountain (In the Hall of the Mountain King), turkish (Turkish March), carol (Carol of the Bells), beethoven5, canon, elise, prelude, ode, nachtmusik, saints.
- Choose punchy voices in "voice_choice": marimba, celesta, kalimba, bell, pizzicato, rhodes, pluck.
- Set lively "tempo_scale" between 1.12 and 1.45 and distinct vivid "theme_index" (4=Warm Obsidian Gold, 1=Blueprint, 3=Phosphor Scope, 7=Velvet, 2=Bauhaus, 0=Paper). Keep duration_sec crisp 18-25s.

Return JSON array of ${combos.length} creative specs matching fields: working_title, hook_line, payoff, emotion, novelty_notes, twist, duration_sec, title, description, first_comment, series_slug, series_episode, series_title, arc_preset, arc_climax_at, fx_level, hud_counter, hud_label, engine_choice, song_choice, voice_choice, tempo_scale, theme_index.`;

  const aiResult = await callStructuredAi({
    aiConfig: cfg,
    systemInstruction,
    prompt,
    expectArray: true,
    responseSchema: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          working_title: { type: Type.STRING },
          hook_line: { type: Type.STRING },
          payoff: { type: Type.STRING },
          emotion: { type: Type.STRING },
          novelty_notes: { type: Type.STRING },
          // T12：必填的"出人意料的那一刻"
          twist: { type: Type.STRING, description: '>=12 chars: the one unexpected beat in this video' },
          duration_sec: { type: Type.NUMBER },
          title: { type: Type.STRING },
          description: { type: Type.STRING },
          first_comment: { type: Type.STRING },
          series_slug: { type: Type.STRING },
          series_episode: { type: Type.INTEGER },
          series_title: { type: Type.STRING },
          // T12：强度曲线与特效档位（必填）
          arc_preset: {
            type: Type.STRING,
            enum: ['ramp', 'tease-then-build', 'wave', 'countdown', 'drop'],
            description: 'Intensity curve preset; pick by hook_style',
          },
          arc_climax_at: { type: Type.NUMBER, description: '0.80-0.90' },
          fx_level: { type: Type.INTEGER, enum: [2, 3], description: '2 or 3 only' },
          hud_counter: {
            type: Type.STRING,
            enum: ['none', 'balls', 'notes', 'bounces', 'bins_filled'],
            description: 'Live counter shown in the safe zone',
          },
          hud_label: { type: Type.STRING, description: '<=24 chars, e.g. BALLS' },
          engine_choice: { type: Type.STRING },
          song_choice: { type: Type.STRING },
          voice_choice: { type: Type.STRING },
          tempo_scale: { type: Type.NUMBER },
          theme_index: { type: Type.INTEGER },
        },
        required: [
          'working_title', 'hook_line', 'payoff', 'novelty_notes', 'twist',
          'duration_sec', 'title', 'description', 'first_comment',
          'arc_preset', 'arc_climax_at', 'fx_level',
        ],
      },
    },
  });

  const parsedItems = parseJsonArray(aiResult.text);

  const specs = combos.map((combo, idx) =>
    buildSpecFromCreativeDraft({
      channel: params.channel,
      profile: params.profile,
      combo,
      item: { ...(parsedItems[idx] ?? {}), _model: aiResult.model },
      idx,
      promptVersion: 'specgen-v1',
    })
  );

  return {
    specs,
    tokensIn: aiResult.tokensIn,
    tokensOut: aiResult.tokensOut,
    costUsd: estimateCost(aiResult.tokensIn, aiResult.tokensOut),
    model: aiResult.model,
  };
}

/**
 * Generates 3 new sequel VideoSpecs from a breakout video per docs 07 §9.1 ("做下一集").
 */
export async function generateNextEpisodeSpecsWithGemini(params: {
  channel: Channel;
  profile: ChannelProfile;
  melodies: MelodyEntry[];
  history: SpecRecord[];
  remoteVideos?: RemoteVideo[];
  sourceTitle: string;
  sourceMetricsSummary: string;
  sourceVideo?: RemoteVideo | null;
  sourceSpec?: SpecRecord | null;
  /** T12：上一集的 twist，续集必须换一个 */
  sourceTwist?: string | null;
  currentMonthSpendUsd: number;
  aiConfig?: AiProviderConfig;
}): Promise<{
  specs: VideoSpec[];
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  model: string;
  seriesProfile: SeriesSourceProfile;
}> {
  assertBudgetAvailable(params.profile, params.currentMonthSpendUsd);
  const cfg = normalizeAiConfig(params.aiConfig ?? DEFAULT_AI_CONFIG);

  const guidance = buildAnalyticsGuidance(params.remoteVideos, params.history);
  const seriesProfile = inferSeriesProfileFromSource({
    sourceTitle: params.sourceTitle,
    sourceVideo: params.sourceVideo,
    sourceSpec: params.sourceSpec,
    history: params.history,
    melodies: params.melodies,
  });
  const tmpl = TEMPLATE_REGISTRY[seriesProfile.mechanic] ?? TEMPLATE_REGISTRY['melody-bounce'];
  const arenas = tmpl.allowedAxes.arena.length > 0 ? tmpl.allowedAxes.arena : [seriesProfile.arena];
  const rules = tmpl.allowedAxes.rule.length > 0 ? tmpl.allowedAxes.rule : [seriesProfile.rule];
  const endings = tmpl.allowedAxes.ending.length > 0 ? tmpl.allowedAxes.ending : (['loop', 'reveal'] as const);
  const altMelodies = params.melodies.filter((m) => ['public-domain', 'cc0', 'original'].includes(m.license));

  const combos = [0, 1, 2].map((i) => ({
    mechanic: seriesProfile.mechanic,
    arena: arenas[(arenas.indexOf(seriesProfile.arena) + 1 + i) % arenas.length] ?? seriesProfile.arena,
    rule: rules[(rules.indexOf(seriesProfile.rule) + i) % rules.length] ?? seriesProfile.rule,
    music_piece:
      i === 0 || altMelodies.length <= 1
        ? seriesProfile.musicPiece
        : (altMelodies.find((m) => m.id !== seriesProfile.musicPiece && m.license === 'public-domain')?.id ??
          seriesProfile.musicPiece),
    hook_style: (['escalation', 'prediction', 'countdown'] as const)[i % 3],
    title_pattern: (['number-contrast', 'challenge', 'question'] as const)[i % 3],
    ending: endings[i % endings.length] ?? 'loop',
  }));

  const prevTwist = params.sourceTwist ?? seriesProfile.previousTwist;
  const prompt = `Source breakout video: "${params.sourceTitle}" (${params.sourceMetricsSummary})
Detected series: ${seriesProfile.seriesTitle} (slug=${seriesProfile.seriesSlug}, starting Part ${seriesProfile.nextEpisodeStart})
Fatigued title openers to AVOID: ${JSON.stringify(guidance.fatiguedOpeners)}
Previous episode twist to BEAT (must differ): ${JSON.stringify(prevTwist)}
Task: Produce 3 NEW sequel drafts (Part ${seriesProfile.nextEpisodeStart}, Part ${seriesProfile.nextEpisodeStart + 1}, Part ${seriesProfile.nextEpisodeStart + 2}). Keep the series spirit, escalate intensity step-by-step, and give each sequel a distinct title opener without #hashtags.
Assigned combinations (3): ${JSON.stringify(combos)}
Audio-Visual Escalation Direction:
- Pick high-impact visual engines across the 3 parts via "engine_choice" (chladni, gravity, polyrhythm, torus3d, hop, rain, ring, multiply, pendwave, orbits, plinko, sorting, spiro, epicycle, dpend, lorenz, pi, race), energetic public-domain "song_choice" (mountain, turkish, carol, beethoven5, canon, elise, prelude, ode, nachtmusik), punchy "voice_choice" (marimba, celesta, kalimba, bell, pizzicato, rhodes, pluck), faster "tempo_scale" (1.15-1.50), and vivid contrasting "theme_index" (4, 1, 3, 7, 2, 0). Keep duration_sec crisp 18-25s.
Return JSON array of 3 items with fields: working_title, hook_line, payoff, novelty_notes, twist, duration_sec, title, description, first_comment, arc_preset, arc_climax_at, fx_level, hud_counter, hud_label, engine_choice, song_choice, voice_choice, tempo_scale, theme_index.`;

  const aiResult = await callStructuredAi({
    aiConfig: cfg,
    systemInstruction: cfg.prompts.next_episode,
    prompt,
    expectArray: true,
    responseSchema: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          working_title: { type: Type.STRING },
          hook_line: { type: Type.STRING },
          payoff: { type: Type.STRING },
          novelty_notes: { type: Type.STRING },
          twist: { type: Type.STRING, description: '>=12 chars, must differ from the previous episode' },
          duration_sec: { type: Type.NUMBER },
          title: { type: Type.STRING },
          description: { type: Type.STRING },
          first_comment: { type: Type.STRING },
          arc_preset: {
            type: Type.STRING,
            enum: ['ramp', 'tease-then-build', 'wave', 'countdown', 'drop'],
          },
          arc_climax_at: { type: Type.NUMBER, description: '0.80-0.90' },
          fx_level: { type: Type.INTEGER, enum: [2, 3] },
          hud_counter: {
            type: Type.STRING,
            enum: ['none', 'balls', 'notes', 'bounces', 'bins_filled'],
          },
          hud_label: { type: Type.STRING },
          engine_choice: { type: Type.STRING },
          song_choice: { type: Type.STRING },
          voice_choice: { type: Type.STRING },
          tempo_scale: { type: Type.NUMBER },
          theme_index: { type: Type.INTEGER },
        },
        required: [
          'working_title',
          'hook_line',
          'payoff',
          'novelty_notes',
          'twist',
          'duration_sec',
          'title',
          'description',
          'first_comment',
          'arc_preset',
          'arc_climax_at',
          'fx_level',
        ],
      },
    },
  });

  const parsedItems = parseJsonArray(aiResult.text);
  if (parsedItems.length === 0) {
    throw new Error('AI 未返回有效续集方案，请重试或检查当前生效模型输出格式');
  }

  const recentTitles = [
    ...params.history.map((h) => h.spec.publish.title),
    ...(params.remoteVideos ?? []).filter((v) => !v.is_legacy).map((v) => v.title),
  ];
  const existingKeys = new Set(params.history.map((h) => h.spec.spec_key));

  const specs = combos.map((combo, idx) => {
    const ep = seriesProfile.nextEpisodeStart + idx;
    const rawDraft = buildSpecFromCreativeDraft({
      channel: params.channel,
      profile: params.profile,
      combo,
      item: {
        ...(parsedItems[idx] ?? parsedItems[0] ?? {}),
        _model: aiResult.model,
        series_slug: seriesProfile.seriesSlug,
        series_episode: ep,
        series_title: seriesProfile.seriesTitle,
      },
      idx,
      intensityStep: idx + 1,
      promptVersion: 'next-episode-v2',
    });
    return sanitizeAndFinalizeSpec({
      spec: rawDraft,
      melodies: params.melodies,
      recentTitles,
      existingKeys,
      forbiddenTopics: params.profile.brand.forbidden_topics,
      variantIdx: idx + ep,
    });
  });

  return {
    specs,
    tokensIn: aiResult.tokensIn,
    tokensOut: aiResult.tokensOut,
    costUsd: estimateCost(aiResult.tokensIn, aiResult.tokensOut),
    model: aiResult.model,
    seriesProfile,
  };
}

export interface ChannelExpansionBasis {
  topWinners: Array<{ title: string; mechanic: string; views: number; stayedPct: number; netSubs: number }>;
  avoidedFormats: Array<{ title: string; stayedPct: number; views: number }>;
  fatiguedOpeners: string[];
  recommendedMixLabel: string;
}

export function analyzeChannelExpansionBasis(params: {
  remoteVideos: RemoteVideo[];
  history: SpecRecord[];
}): ChannelExpansionBasis {
  const guidance = buildAnalyticsGuidance(params.remoteVideos, params.history);
  const active = params.remoteVideos.filter((v) => !v.is_legacy && v.views > 0);
  const ranked = [...active].sort(
    (a, b) =>
      b.engaged_views +
      (b.subs_gained - b.subs_lost) * 160 +
      b.stayed_to_watch_pct * 6 -
      (a.engaged_views + (a.subs_gained - a.subs_lost) * 160 + a.stayed_to_watch_pct * 6)
  );
  return {
    topWinners: ranked.slice(0, 3).map((v) => ({
      title: v.title,
      mechanic: v.series_tag || 'melody-bounce',
      views: v.views,
      stayedPct: Number(v.stayed_to_watch_pct.toFixed(1)),
      netSubs: v.subs_gained - v.subs_lost,
    })),
    avoidedFormats: active
      .filter((v) => v.stayed_to_watch_pct > 0 && v.stayed_to_watch_pct < 38)
      .slice(0, 4)
      .map((v) => ({
        title: v.title,
        stayedPct: Number(v.stayed_to_watch_pct.toFixed(1)),
        views: v.views,
      })),
    fatiguedOpeners: guidance.fatiguedOpeners,
    recommendedMixLabel: guidance.scoreboard.weeklyHighlight,
  };
}

export function buildDataDrivenExpansionDrafts(params: {
  channel: Channel;
  profile: ChannelProfile;
  melodies: MelodyEntry[];
  history: SpecRecord[];
  remoteVideos: RemoteVideo[];
  count: number;
}): { specs: VideoSpec[]; basis: ChannelExpansionBasis } {
  const guidance = buildAnalyticsGuidance(params.remoteVideos, params.history);
  const basis = analyzeChannelExpansionBasis({
    remoteVideos: params.remoteVideos,
    history: params.history,
  });
  const compliantMelodies = params.melodies.filter((m) =>
    ['public-domain', 'cc0', 'original'].includes(m.license)
  );
  const melodyPool = compliantMelodies.length > 0 ? compliantMelodies : params.melodies;

  // Penalize mechanics associated with <38% stayed or >32s low-completion videos
  const adjustedWeights = { ...guidance.armWeights };
  for (const rv of params.remoteVideos) {
    if (!rv.is_legacy && rv.stayed_to_watch_pct > 0 && rv.stayed_to_watch_pct < 38) {
      if (TEMPLATE_REGISTRY[rv.series_tag]) {
        adjustedWeights[rv.series_tag] = (adjustedWeights[rv.series_tag] ?? 0) - 2.5;
      }
    }
  }

  const combos = sampleNovelCombos(
    params.count,
    params.profile,
    melodyPool.map((m) => m.id),
    params.history,
    adjustedWeights
  );

  const recentTitles = [
    ...params.history.map((h) => h.spec.publish.title),
    ...params.remoteVideos.filter((v) => !v.is_legacy).map((v) => v.title),
  ];
  const existingKeys = new Set(params.history.map((h) => h.spec.spec_key));
  const arcCycle = ['drop', 'ramp', 'tease-then-build', 'countdown'] as const;

  const hookTemplates = [
    (_m: string, _d: number) => `Name this tune fast`,
    (_m: string, d: number) => `Full sync at ${d}s`,
    (_m: string, d: number) => `Watch till ${Math.round(d * 0.85)}s`,
    (_m: string) => `Can physics play this?`,
  ];
  const titleTemplates = [
    (m: string, a: string, d: number) => `Can Gravity Play ${m} Inside ${a}? (${d}s)`,
    (m: string, a: string, d: number) => `${m} Meets ${a}: Watch the ${d}s Twist`,
    (m: string, a: string) => `Name ${m} Before the Final Bounce (${a})`,
    (m: string, a: string, d: number) => `${d}s Challenge: ${m} Powered by ${a}`,
  ];

  const specs = combos.map((combo, idx) => {
    const mel = melodyPool.find((m) => m.id === combo.music_piece);
    const melName = mel?.title ?? combo.music_piece;
    const dur = combo.mechanic === 'ball-sort' ? 18 : combo.mechanic === 'melody-bounce' ? 21 + (idx % 3) * 2 : 22 + (idx % 3) * 2;
    const titlePick = titleTemplates[idx % titleTemplates.length](melName, combo.arena, dur);
    const hookPick = hookTemplates[idx % hookTemplates.length](melName, dur);
    const rawDraft = buildSpecFromCreativeDraft({
      channel: params.channel,
      profile: params.profile,
      combo,
      item: {
        _model: 'local-bandit-expander',
        working_title: titlePick,
        hook_line: hookPick,
        payoff: `Deterministic ${combo.mechanic} hits every note of ${melName} with an accelerating ${combo.rule} climax.`,
        novelty_notes: `Data-driven expansion using ${combo.arena} arena, ${combo.rule} dynamics, and licensed ${melName} (${mel?.license ?? 'public-domain'}) avoiding low-retention openers.`,
        twist: `At ${Math.round(dur * 0.84)}s the ${combo.rule} cadence shifts into double-time polyphony`,
        duration_sec: dur,
        title: titlePick,
        description: `Code-rendered 9:16 kinetic simulation syncing ${combo.mechanic} impacts directly to ${melName}.\nHow early did you recognize the melody?`,
        first_comment: idx % 2 === 0
          ? `How many seconds did it take to recognize "${melName}"?`
          : `Did the ${Math.round(dur * 0.84)}s speed shift catch you off guard, or did you see it coming?`,
        arc_preset: arcCycle[idx % arcCycle.length],
        arc_climax_at: 0.84,
        fx_level: idx % 2 === 0 ? 3 : 2,
      },
      idx,
      intensityStep: idx,
      promptVersion: 'data-expand-local-v2',
      generatorKind: 'bot',
    });

    return sanitizeAndFinalizeSpec({
      spec: rawDraft,
      melodies: params.melodies,
      recentTitles,
      existingKeys,
      forbiddenTopics: params.profile.brand.forbidden_topics,
      variantIdx: idx,
    });
  });

  return { specs, basis };
}

export async function generateDataDrivenExpansionSpecs(params: {
  channel: Channel;
  profile: ChannelProfile;
  melodies: MelodyEntry[];
  history: SpecRecord[];
  remoteVideos: RemoteVideo[];
  count: number;
  mode: 'local' | 'ai';
  currentMonthSpendUsd: number;
  aiConfig?: AiProviderConfig;
}): Promise<{
  specs: VideoSpec[];
  basis: ChannelExpansionBasis;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  model: string;
}> {
  if (params.mode === 'local') {
    const local = buildDataDrivenExpansionDrafts(params);
    return {
      specs: local.specs,
      basis: local.basis,
      tokensIn: 0,
      tokensOut: 0,
      costUsd: 0,
      model: 'local-bandit-expander',
    };
  }

  assertBudgetAvailable(params.profile, params.currentMonthSpendUsd);
  const cfg = normalizeAiConfig(params.aiConfig ?? DEFAULT_AI_CONFIG);
  const guidance = buildAnalyticsGuidance(params.remoteVideos, params.history);
  const basis = analyzeChannelExpansionBasis({
    remoteVideos: params.remoteVideos,
    history: params.history,
  });
  const compliantMelodies = params.melodies.filter((m) =>
    ['public-domain', 'cc0', 'original'].includes(m.license)
  );
  const melodyPool = compliantMelodies.length > 0 ? compliantMelodies : params.melodies;
  const combos = sampleNovelCombos(
    params.count,
    params.profile,
    melodyPool.map((m) => m.id),
    params.history,
    guidance.armWeights
  );

  const prompt = `Channel: ${params.channel.slug} (${params.profile.niche})
Data-driven expansion basis:
- Proven winners (emulate their instant hook, 18-26s length & recognizable musical payoff): ${JSON.stringify(basis.topWinners)}
- Low-retention formats to AVOID (<38% stayed): ${JSON.stringify(basis.avoidedFormats)}
- Midpoint drop alerts (prevent mid-video drop-off with escalating density/tempo): ${JSON.stringify(guidance.midDropAlerts)}
- Fatigued title openers strictly BANNED: ${JSON.stringify(basis.fatiguedOpeners)}
- 60/30/10 Bandit strategy: ${basis.recommendedMixLabel}
- Compliant public-domain/CC0/original melodies: ${melodyPool.map((m) => `${m.id} (${m.title})`).join(', ')}
- Assigned distinct combinations (${combos.length}): ${JSON.stringify(combos)}
- Audio-Visual Engine Direction (make every video look visually striking & sound energetic):
  * Choose varied high-impact engines in "engine_choice": chladni, gravity, polyrhythm, torus3d, hop, rain, ring, multiply, pendwave, orbits, plinko, sorting, spiro, epicycle, dpend, lorenz, pi, race.
  * Choose high-energy recognizable songs in "song_choice": mountain, turkish, carol, beethoven5, canon, elise, prelude, ode, nachtmusik, saints.
  * Choose expressive voices in "voice_choice": marimba, celesta, kalimba, bell, pizzicato, rhodes, pluck.
  * Choose punchy "tempo_scale" (1.12-1.45) and contrasting "theme_index" (4=Warm Obsidian Gold, 1=Blueprint, 3=Phosphor Scope, 7=Velvet, 2=Bauhaus, 0=Paper). Keep duration_sec crisp 18-25s.

Return a JSON array of ${combos.length} compliant, publish-ready 9:16 Shorts drafts with fields: working_title, hook_line, payoff, novelty_notes, twist, duration_sec, title, description, first_comment, arc_preset, arc_climax_at, fx_level, hud_counter, hud_label, engine_choice, song_choice, voice_choice, tempo_scale, theme_index.`;

  const aiResult = await callStructuredAi({
    aiConfig: cfg,
    systemInstruction: cfg.prompts.specgen_system,
    prompt,
    expectArray: true,
    responseSchema: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          working_title: { type: Type.STRING },
          hook_line: { type: Type.STRING },
          payoff: { type: Type.STRING },
          novelty_notes: { type: Type.STRING },
          twist: { type: Type.STRING },
          duration_sec: { type: Type.NUMBER },
          title: { type: Type.STRING },
          description: { type: Type.STRING },
          first_comment: { type: Type.STRING },
          arc_preset: { type: Type.STRING, enum: ['ramp', 'tease-then-build', 'wave', 'countdown', 'drop'] },
          arc_climax_at: { type: Type.NUMBER },
          fx_level: { type: Type.INTEGER, enum: [2, 3] },
          hud_counter: { type: Type.STRING, enum: ['none', 'balls', 'notes', 'bounces', 'bins_filled'] },
          hud_label: { type: Type.STRING },
          engine_choice: { type: Type.STRING },
          song_choice: { type: Type.STRING },
          voice_choice: { type: Type.STRING },
          tempo_scale: { type: Type.NUMBER },
          theme_index: { type: Type.INTEGER },
        },
        required: [
          'working_title',
          'hook_line',
          'payoff',
          'novelty_notes',
          'twist',
          'duration_sec',
          'title',
          'description',
          'first_comment',
          'arc_preset',
          'arc_climax_at',
          'fx_level',
        ],
      },
    },
  });

  const parsedItems = parseJsonArray(aiResult.text);
  if (parsedItems.length === 0) {
    throw new Error('AI 未返回有效扩散创作方案，请重试或改用「无 AI 数据合规扩散」');
  }

  const recentTitles = [
    ...params.history.map((h) => h.spec.publish.title),
    ...params.remoteVideos.filter((v) => !v.is_legacy).map((v) => v.title),
  ];
  const existingKeys = new Set(params.history.map((h) => h.spec.spec_key));

  const specs = combos.map((combo, idx) => {
    const rawDraft = buildSpecFromCreativeDraft({
      channel: params.channel,
      profile: params.profile,
      combo,
      item: { ...(parsedItems[idx] ?? parsedItems[0] ?? {}), _model: aiResult.model },
      idx,
      intensityStep: idx,
      promptVersion: 'data-expand-ai-v1',
    });
    return sanitizeAndFinalizeSpec({
      spec: rawDraft,
      melodies: params.melodies,
      recentTitles,
      existingKeys,
      forbiddenTopics: params.profile.brand.forbidden_topics,
      variantIdx: idx,
    });
  });

  return {
    specs,
    basis,
    tokensIn: aiResult.tokensIn,
    tokensOut: aiResult.tokensOut,
    costUsd: estimateCost(aiResult.tokensIn, aiResult.tokensOut),
    model: aiResult.model,
  };
}

/**
 * Drafts a comment reply or moderation recommendation per docs 07 §9.2.
 */
export async function draftCommentReplyWithGemini(params: {
  profile: ChannelProfile;
  comment: CommentRecord;
  currentMonthSpendUsd: number;
  aiConfig?: AiProviderConfig;
}): Promise<{
  action: 'reply' | 'hide' | 'ignore';
  text: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  model: string;
}> {
  assertBudgetAvailable(params.profile, params.currentMonthSpendUsd);
  const cfg = normalizeAiConfig(params.aiConfig ?? DEFAULT_AI_CONFIG);

  const prompt = `Channel tone: ${params.profile.brand.tone_rules}. Forbidden topics: ${params.profile.brand.forbidden_topics.join(', ')}.
Instruction: ${cfg.prompts.comment_reply}
Target comment on video "${params.comment.video_title}":
Author: ${params.comment.author}
Comment: "${params.comment.text}"
Return JSON object with { "action": "reply" | "hide" | "ignore", "text": "..." }.`;

  const aiResult = await callStructuredAi({
    aiConfig: cfg,
    systemInstruction: cfg.prompts.comment_reply,
    prompt,
    expectArray: false,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING },
        text: { type: Type.STRING },
      },
      required: ['action', 'text'],
    },
  });

  const parsed = JSON.parse(aiResult.text || '{}') as { action?: string; text?: string };
  const action = parsed.action === 'hide' || parsed.action === 'ignore' ? parsed.action : 'reply';

  return {
    action,
    text: String(parsed.text ?? '').slice(0, 200),
    tokensIn: aiResult.tokensIn,
    tokensOut: aiResult.tokensOut,
    costUsd: estimateCost(aiResult.tokensIn, aiResult.tokensOut),
    model: aiResult.model,
  };
}

/**
 * T2 visual/layout QA check on rendered frames & text safe zones per docs 05 §9.1.
 */
export async function runVisualQaWithGemini(params: {
  profile: ChannelProfile;
  spec: VideoSpec;
  render: RenderRecord;
  currentMonthSpendUsd: number;
  aiConfig?: AiProviderConfig;
}): Promise<{
  result: VisualQAResult;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}> {
  assertBudgetAvailable(params.profile, params.currentMonthSpendUsd);
  const cfg = normalizeAiConfig(params.aiConfig ?? DEFAULT_AI_CONFIG);

  const prompt = `Inspect this Shorts simulation layout & timeline for visual QA:
Resolution: ${params.spec.format.width}x${params.spec.format.height}
Title: "${params.spec.publish.title}"
Hook line: "${params.spec.concept.hook_line}"
Timeline items: ${JSON.stringify(params.spec.timeline)}
Deterministic QA summary: ${JSON.stringify(params.render.qa_checks)}
Palette: ${JSON.stringify(params.spec.scene.style)}
Event count: ${params.render.events.length}

Evaluate if hook text is placed inside Shorts safe zones (top-safe/center/bottom-safe), readable against background, and unlikely to be occluded by Shorts right/bottom UI.
Return JSON object { passed, occlusion_risk, hook_readable, summary, issues }.`;

  const aiResult = await callStructuredAi({
    aiConfig: cfg,
    prompt,
    expectArray: false,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        passed: { type: Type.BOOLEAN },
        occlusion_risk: { type: Type.STRING },
        hook_readable: { type: Type.BOOLEAN },
        summary: { type: Type.STRING },
        issues: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['passed', 'occlusion_risk', 'hook_readable', 'summary', 'issues'],
    },
  });

  const parsed = JSON.parse(aiResult.text || '{}') as {
    passed?: boolean;
    occlusion_risk?: string;
    hook_readable?: boolean;
    summary?: string;
    issues?: string[];
  };
  const risk =
    parsed.occlusion_risk === 'high' || parsed.occlusion_risk === 'low' ? parsed.occlusion_risk : 'none';

  return {
    result: {
      model: aiResult.model,
      passed: Boolean(parsed.passed ?? true),
      occlusion_risk: risk,
      hook_readable: Boolean(parsed.hook_readable ?? true),
      summary: String(parsed.summary || '首帧运动与安全区文字排布清晰无遮挡'),
      issues: Array.isArray(parsed.issues) ? parsed.issues.map(String) : [],
      checked_at: new Date().toISOString(),
    },
    tokensIn: aiResult.tokensIn,
    tokensOut: aiResult.tokensOut,
    costUsd: estimateCost(aiResult.tokensIn, aiResult.tokensOut),
  };
}

/**
 * Generates ideabatch/1 items from reference outlier videos & trend signals (docs 08 Phase 3).
 */
export async function suggestIdeaBatchWithGemini(params: {
  channel: Channel;
  profile: ChannelProfile;
  melodies: MelodyEntry[];
  referenceVideos: ReferenceVideoRecord[];
  trends: TrendSignalRecord[];
  remoteVideos?: RemoteVideo[];
  currentMonthSpendUsd: number;
  aiConfig?: AiProviderConfig;
}): Promise<{
  items: IdeaItem[];
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  model: string;
}> {
  assertBudgetAvailable(params.profile, params.currentMonthSpendUsd);
  const cfg = normalizeAiConfig(params.aiConfig ?? DEFAULT_AI_CONFIG);

  const guidance = buildAnalyticsGuidance(params.remoteVideos, []);
  const melodyIds = params.melodies.slice(0, 12).map((m) => m.id);
  const prompt = `Channel: ${params.channel.slug} (${params.profile.niche})
Available templates: melody-bounce, ball-sort, pendulum-wave, orbit-sync
Available compliant melodies (ONLY pick from these): ${melodyIds.join(', ')}
Channel top winners: ${JSON.stringify(guidance.topWinners)}
Fatigued openers to ban: ${JSON.stringify(guidance.fatiguedOpeners)}
Outlier reference signals (inspiration only, never copy titles): ${JSON.stringify(
    params.referenceVideos.slice(0, 5).map((r) => ({ title: r.title, ratio: r.outlier_ratio, axes: r.extracted_axes }))
  )}
Trend hashtags/topics: ${JSON.stringify(params.trends.filter((t) => !t.reference_only).slice(0, 5).map((t) => t.name))}

Generate 3 original ideabatch items aligned with the channel's proven winning retention/sub formats.
Return JSON array of 3 objects with fields: idea_key, mechanic, arena, rule, music_piece, hook_style, hook_line, title_candidates, payoff, novelty_notes.`;

  const aiResult = await callStructuredAi({
    aiConfig: cfg,
    systemInstruction: cfg.prompts.specgen_system,
    prompt,
    expectArray: true,
    responseSchema: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          idea_key: { type: Type.STRING },
          mechanic: { type: Type.STRING },
          arena: { type: Type.STRING },
          rule: { type: Type.STRING },
          music_piece: { type: Type.STRING },
          hook_style: { type: Type.STRING },
          hook_line: { type: Type.STRING },
          title_candidates: { type: Type.ARRAY, items: { type: Type.STRING } },
          payoff: { type: Type.STRING },
          novelty_notes: { type: Type.STRING },
        },
        required: [
          'idea_key',
          'mechanic',
          'arena',
          'rule',
          'music_piece',
          'hook_style',
          'hook_line',
          'title_candidates',
          'payoff',
          'novelty_notes',
        ],
      },
    },
  });

  const raw = parseJsonArray(aiResult.text);
  const validHookStyles = new Set(['prediction', 'escalation', 'mystery', 'countdown', 'contrast']);
  const validMechanics = new Set(['melody-bounce', 'ball-sort', 'pendulum-wave', 'orbit-sync']);
  const items: IdeaItem[] = raw.map((r, i) => ({
    idea_key: String(r.idea_key || `idea-ai-${Date.now().toString(36)}-${i}`),
    channel_slug: params.channel.slug,
    mechanic: validMechanics.has(String(r.mechanic)) ? String(r.mechanic) : 'melody-bounce',
    arena: String(r.arena || 'hexagon'),
    rule: String(r.rule || 'split-on-bounce'),
    music_piece: melodyIds.includes(String(r.music_piece)) ? String(r.music_piece) : melodyIds[0] ?? 'pd:canon-in-d',
    hook_style: (validHookStyles.has(String(r.hook_style)) ? String(r.hook_style) : 'mystery') as IdeaItem['hook_style'],
    hook_line: String(r.hook_line || 'Can you name this tune?').slice(0, 60),
    title_candidates:
      Array.isArray(r.title_candidates) && r.title_candidates.length > 0
        ? r.title_candidates.map(String)
        : ['New Physics Simulation'],
    payoff: String(r.payoff || 'Escalating physics synced to melody notes.'),
    novelty_notes: String(r.novelty_notes || 'Inspired by recent outlier motion rhythm with original arena.'),
    source: { kind: 'trend_ai', ref: aiResult.model },
  }));

  return {
    items,
    tokensIn: aiResult.tokensIn,
    tokensOut: aiResult.tokensOut,
    costUsd: estimateCost(aiResult.tokensIn, aiResult.tokensOut),
    model: aiResult.model,
  };
}

export interface MetadataRewriteRequestItem {
  id: string;
  engine: string;
  category: string;
  title: string;
  hookLine: string;
  description: string;
  tags: string[];
  params?: unknown;
}

export interface MetadataRewriteResultItem {
  id: string;
  title: string;
  hookLine: string;
  description: string;
  tags: string[];
  audit: MetadataAuditReport;
  source: 'ai' | 'ai+sanitized' | 'local-fallback';
}

/**
 * Low-cost batch AI metadata rewriter:
 * - Packs up to 6 items per request to amortize system prompt tokens
 * - Caps thinking_level to 'low' (or 'off') for cheap short-form copywriting
 * - Post-audits every item with sanitizeMetadataCandidate + auditPublishMetadata
 */
export async function rewriteMetadataBatchWithAi(params: {
  channel: Channel;
  profile: ChannelProfile;
  items: MetadataRewriteRequestItem[];
  recentTitles: string[];
  currentMonthSpendUsd: number;
  aiConfig?: AiProviderConfig;
  promptOverride?: string;
}): Promise<{
  items: MetadataRewriteResultItem[];
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  model: string;
}> {
  assertBudgetAvailable(params.profile, params.currentMonthSpendUsd);
  const baseCfg = normalizeAiConfig(params.aiConfig ?? DEFAULT_AI_CONFIG);
  // Cost optimization: copywriting doesn't need 32k deep reasoning
  const cheapCfg: AiProviderConfig = {
    ...baseCfg,
    thinking_level: baseCfg.thinking_level === 'off' ? 'off' : 'low',
  };

  const sysPrompt =
    typeof params.promptOverride === 'string' && params.promptOverride.trim()
      ? params.promptOverride.trim()
      : baseCfg.prompts.metadata_rewrite;

  const recentSet = [...params.recentTitles];
  const recentOpeners = recentSet
    .slice(0, 15)
    .map((t) => normalizeTitleForDupCheck(t).split(' ').slice(0, 4).join(' '))
    .filter(Boolean);

  const allOut: MetadataRewriteResultItem[] = [];
  let totalIn = 0;
  let totalOut = 0;
  let usedModel = cheapCfg.model;

  // Chunk into batches of 6 to amortize system instructions while keeping output reliable
  for (let start = 0; start < params.items.length; start += 6) {
    const chunk = params.items.slice(start, start + 6);
    const compactInput = chunk.map((it) => ({
      id: it.id,
      engine: it.engine,
      category: it.category,
      current_title: it.title.slice(0, 100),
      current_hook: it.hookLine.slice(0, 60),
      key_summary: it.description.split('\n')[0]?.slice(0, 160) ?? '',
    }));

    const prompt = `Channel: ${params.channel.slug} (${params.profile.niche}, locale: ${params.profile.locale})
Channel forbidden topics (NEVER use): ${JSON.stringify(params.profile.brand.forbidden_topics)}
Recent title openers to avoid (NEVER start with these): ${JSON.stringify(recentOpeners)}
Also ensure all ${chunk.length} items in this batch have distinct opening words and angles from each other.

Items to rewrite (${chunk.length}):
${JSON.stringify(compactInput)}

Return a JSON array of ${chunk.length} objects in the same order with fields: id, title, hook_line, description, tags.`;

    const aiResult = await callStructuredAi({
      aiConfig: cheapCfg,
      systemInstruction: sysPrompt,
      prompt,
      expectArray: true,
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            title: { type: Type.STRING },
            hook_line: { type: Type.STRING },
            description: { type: Type.STRING },
            tags: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ['id', 'title', 'hook_line', 'description', 'tags'],
        },
      },
    });

    totalIn += aiResult.tokensIn;
    totalOut += aiResult.tokensOut;
    usedModel = aiResult.model;

    const parsed = parseJsonArray(aiResult.text);
    const byId = new Map<string, Record<string, unknown>>();
    parsed.forEach((row, idx) => {
      const rowId = typeof row.id === 'string' && row.id ? row.id : chunk[idx]?.id;
      if (rowId) byId.set(rowId, row);
    });

    chunk.forEach((orig, idx) => {
      const draft = byId.get(orig.id) ?? parsed[idx];
      if (!draft || typeof draft.title !== 'string') {
        const fb = diversifyMetadataLocal({
          id: orig.id,
          engine: orig.engine,
          category: orig.category,
          baseTitle: orig.title,
          hookLine: orig.hookLine,
          description: orig.description,
          tags: orig.tags,
          params: orig.params,
          recentTitles: recentSet,
          forbiddenTopics: params.profile.brand.forbidden_topics,
        });
        recentSet.unshift(fb.title);
        allOut.push({
          id: orig.id,
          title: fb.title,
          hookLine: fb.hookLine,
          description: fb.description,
          tags: fb.tags,
          audit: fb.audit,
          source: 'local-fallback',
        });
        return;
      }

      const rawTags = Array.isArray(draft.tags) ? draft.tags.map(String) : orig.tags;
      const sanitized = sanitizeMetadataCandidate({
        title: String(draft.title || orig.title),
        hookLine: String(draft.hook_line || orig.hookLine),
        description: String(draft.description || orig.description),
        tags: rawTags.length > 0 ? rawTags : orig.tags,
        forbiddenTopics: params.profile.brand.forbidden_topics,
      });

      const audit = auditPublishMetadata({
        title: sanitized.title,
        hookLine: sanitized.hookLine,
        description: sanitized.description,
        tags: sanitized.tags,
        recentTitles: recentSet,
        forbiddenTopics: params.profile.brand.forbidden_topics,
      });

      // If AI output still failed a hard rule (e.g., exact duplicate), auto-diversify safely
      if (!audit.passed) {
        const fb = diversifyMetadataLocal({
          id: orig.id,
          engine: orig.engine,
          category: orig.category,
          baseTitle: sanitized.title,
          hookLine: sanitized.hookLine,
          description: sanitized.description,
          tags: sanitized.tags,
          params: orig.params,
          recentTitles: recentSet,
          forbiddenTopics: params.profile.brand.forbidden_topics,
        });
        recentSet.unshift(fb.title);
        allOut.push({
          id: orig.id,
          title: fb.title,
          hookLine: fb.hookLine,
          description: fb.description,
          tags: fb.tags,
          audit: fb.audit,
          source: 'local-fallback',
        });
        return;
      }

      recentSet.unshift(sanitized.title);
      const changed =
        sanitized.title !== String(draft.title).trim() ||
        sanitized.description !== String(draft.description).trim();
      allOut.push({
        id: orig.id,
        title: sanitized.title,
        hookLine: sanitized.hookLine,
        description: sanitized.description,
        tags: sanitized.tags,
        audit,
        source: changed ? 'ai+sanitized' : 'ai',
      });
    });
  }

  return {
    items: allOut,
    tokensIn: totalIn,
    tokensOut: totalOut,
    costUsd: estimateCost(totalIn, totalOut),
    model: usedModel,
  };
}

