import type { CompilationRecipePick } from './diversity.ts';
import type { VideoSpec as WorkbenchSpec, Voice } from './engine/types.ts';
import { THEMES } from './engine/util.ts';
import { WORKBENCH_ENGINE_LABELS } from './bridge.ts';

export type EpisodeContinuityMode = 'unified_dark' | 'unified_light' | 'recipe_mix';

export interface EpisodeChapterItem {
  key: string;
  recipeId: string;
  spec: WorkbenchSpec;
  durationSec: number;
  voiceOverride?: Voice;
}

export interface EpisodePackagingOptions {
  episodeTitle: string;
  episodeSubtitle: string;
  continuityMode: EpisodeContinuityMode;
  unifiedThemeIdx: number;
  includeIntro: boolean;
  includeBumpers: boolean;
  includeOutro: boolean;
  introDurationSec?: number;
  bumperDurationSec?: number;
  outroDurationSec?: number;
}

export type EpisodeSegmentPlan =
  | {
      id: string;
      kind: 'intro';
      label: string;
      durationSec: number;
      themeIdx: number;
    }
  | {
      id: string;
      kind: 'bumper';
      label: string;
      chapterIndex: number;
      totalChapters: number;
      chapterItem: EpisodeChapterItem;
      durationSec: number;
      themeIdx: number;
    }
  | {
      id: string;
      kind: 'chapter';
      label: string;
      chapterIndex: number;
      totalChapters: number;
      chapterItem: EpisodeChapterItem;
      durationSec: number;
      themeIdx: number;
    }
  | {
      id: string;
      kind: 'outro';
      label: string;
      durationSec: number;
      themeIdx: number;
    };

export const EPISODE_DEFAULT_THEME_IDX: Record<string, number> = {
  'pendulum-hypnosis': 4, // Warm Obsidian (dark cinema gold)
  'classical-arcade': 7,  // Concert Velvet (deep violet concert hall)
  'kinetic-chain': 1,     // MIT Blueprint (engineering navy)
  'satisfying-mix': 3,    // Phosphor Scope / crisp dark contrast
};

export function resolveChapterThemeIdx(
  chapterSpec: WorkbenchSpec,
  continuityMode: EpisodeContinuityMode,
  unifiedThemeIdx: number
): number {
  const safeUnified = ((Math.trunc(unifiedThemeIdx) % THEMES.length) + THEMES.length) % THEMES.length;
  if (continuityMode === 'unified_dark') {
    const th = THEMES[safeUnified];
    if (!th.isLight) return safeUnified;
    // Fallback to Warm Obsidian if unified index happened to be light
    return 4;
  }
  if (continuityMode === 'unified_light') {
    const th = THEMES[safeUnified];
    if (th.isLight) return safeUnified;
    return 0; // Drafting Paper
  }
  return ((Math.trunc(chapterSpec.theme) % THEMES.length) + THEMES.length) % THEMES.length;
}

export function applyEpisodeOverridesToSpec(
  item: EpisodeChapterItem,
  continuityMode: EpisodeContinuityMode,
  unifiedThemeIdx: number
): WorkbenchSpec {
  const theme = resolveChapterThemeIdx(item.spec, continuityMode, unifiedThemeIdx);
  const rawParams =
    item.spec.params && typeof item.spec.params === 'object'
      ? { ...(item.spec.params as Record<string, unknown>) }
      : {};
  if (item.voiceOverride) {
    rawParams.voice = item.voiceOverride;
  }
  return {
    ...item.spec,
    theme,
    params: rawParams,
  };
}

export function toEpisodeChapterItems(picks: CompilationRecipePick[]): EpisodeChapterItem[] {
  return picks.map((p, idx) => ({
    key: `${p.recipeId}:${idx}:${p.spec.seed}`,
    recipeId: p.recipeId,
    spec: p.spec,
    durationSec: p.durationSec,
  }));
}

export function formatEpisodeTimecode(sec: number): string {
  const whole = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function buildEpisodePlan(
  chapters: EpisodeChapterItem[],
  opts: EpisodePackagingOptions
): {
  segments: EpisodeSegmentPlan[];
  estimatedTotalSec: number;
  fadeSec: number;
  episodeThemeIdx: number;
  chapterMarkers: Array<{ index: number; timecode: string; title: string; durationSec: number }>;
} {
  const episodeThemeIdx =
    opts.continuityMode === 'unified_light'
      ? THEMES[((Math.trunc(opts.unifiedThemeIdx) % THEMES.length) + THEMES.length) % THEMES.length].isLight
        ? ((Math.trunc(opts.unifiedThemeIdx) % THEMES.length) + THEMES.length) % THEMES.length
        : 0
      : resolveChapterThemeIdx(
          chapters[0]?.spec ?? ({ theme: opts.unifiedThemeIdx } as WorkbenchSpec),
          opts.continuityMode === 'recipe_mix' ? 'unified_dark' : opts.continuityMode,
          opts.unifiedThemeIdx
        );

  const introDur = opts.introDurationSec ?? 3.6;
  const bumperDur = opts.bumperDurationSec ?? 2.3;
  const outroDur = opts.outroDurationSec ?? 4.0;
  const totalChapters = chapters.length;
  const segments: EpisodeSegmentPlan[] = [];

  if (opts.includeIntro && totalChapters > 0) {
    segments.push({
      id: 'intro',
      kind: 'intro',
      label: '片头序幕与目录导览',
      durationSec: introDur,
      themeIdx: episodeThemeIdx,
    });
  }

  chapters.forEach((ch, idx) => {
    const resolvedSpec = applyEpisodeOverridesToSpec(ch, opts.continuityMode, opts.unifiedThemeIdx);
    const chItem: EpisodeChapterItem = { ...ch, spec: resolvedSpec };
    // Add bumper before chapter 2..N (or before every chapter when intro is off)
    if (opts.includeBumpers && (idx > 0 || !opts.includeIntro)) {
      segments.push({
        id: `bumper:${ch.key}`,
        kind: 'bumper',
        label: `第 ${idx + 1} 章转场导视`,
        chapterIndex: idx + 1,
        totalChapters,
        chapterItem: chItem,
        durationSec: bumperDur,
        themeIdx: resolvedSpec.theme,
      });
    }
    segments.push({
      id: `chapter:${ch.key}`,
      kind: 'chapter',
      label: ch.spec.title,
      chapterIndex: idx + 1,
      totalChapters,
      chapterItem: chItem,
      durationSec: ch.durationSec,
      themeIdx: resolvedSpec.theme,
    });
  });

  if (opts.includeOutro && totalChapters > 0) {
    segments.push({
      id: 'outro',
      kind: 'outro',
      label: '片尾导流与订阅卡',
      durationSec: outroDur,
      themeIdx: episodeThemeIdx,
    });
  }

  const minSegDur = segments.length > 0 ? Math.min(...segments.map((s) => s.durationSec)) : 0;
  const fadeSec = segments.length >= 2 && minSegDur >= 1.6 ? 0.45 : 0;

  let cursor = 0;
  const chapterMarkers: Array<{ index: number; timecode: string; title: string; durationSec: number }> = [];
  const seenChapters = new Set<number>();

  segments.forEach((seg, sIdx) => {
    if (seg.kind === 'bumper' && !seenChapters.has(seg.chapterIndex)) {
      seenChapters.add(seg.chapterIndex);
      chapterMarkers.push({
        index: seg.chapterIndex,
        timecode: formatEpisodeTimecode(cursor),
        title: seg.chapterItem.spec.title,
        durationSec: seg.chapterItem.durationSec,
      });
    } else if (seg.kind === 'chapter' && !seenChapters.has(seg.chapterIndex)) {
      seenChapters.add(seg.chapterIndex);
      chapterMarkers.push({
        index: seg.chapterIndex,
        timecode: formatEpisodeTimecode(cursor),
        title: seg.chapterItem.spec.title,
        durationSec: seg.durationSec,
      });
    }
    cursor += sIdx < segments.length - 1 ? Math.max(0.5, seg.durationSec - fadeSec) : seg.durationSec;
  });

  return {
    segments,
    estimatedTotalSec: Math.round(cursor),
    fadeSec,
    episodeThemeIdx,
    chapterMarkers,
  };
}

export function engineDisplayLabel(engine: string): string {
  return WORKBENCH_ENGINE_LABELS[engine] ?? engine;
}
