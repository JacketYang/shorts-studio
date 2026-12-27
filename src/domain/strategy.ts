import { median } from './analytics.ts';
import type {
  CommentRecord,
  CompilationRecord,
  RemoteVideo,
  RenderRecord,
  SpecRecord,
  VideoRecord,
} from './types.ts';

export type StrategySeriesId =
  | 'pendulum'
  | 'sorting'
  | 'melody'
  | 'physics'
  | 'math'
  | 'rps'
  | 'other'
  | 'legacy-cn';

export type DurationBucketId = '<18s' | '18-22s' | '22-30s' | '30-45s' | '45s+';

export interface SeriesDiagnosticRow {
  series: StrategySeriesId;
  labelZh: string;
  count: number;
  totalViews: number;
  medianViews: number;
  medianStayed: number;
  subsPer1k: number;
  breakoutCount: number;
}

export interface DurationDiagnosticRow {
  bucket: DurationBucketId;
  labelZh: string;
  isSweetSpot: boolean;
  count: number;
  totalViews: number;
  medianViews: number;
  medianStayed: number;
  subsPer1k: number;
}

export interface ChannelDiagnostics {
  activeCount: number;
  totalViews: number;
  totalSubs: number;
  subsPer1k: number;
  medianViews: number;
  medianStayed: number;
  recent14Count: number;
  recent14MedianStayed: number;
  bySeries: SeriesDiagnosticRow[];
  byDuration: DurationDiagnosticRow[];
}

export interface GateMetricStatus {
  key: 'stayed' | 'subsPer1k' | 'longVideos' | 'longAvgMin' | 'watchHours';
  labelZh: string;
  actual: number;
  target: number;
  unit: string;
  passed: boolean;
  progressPct: number;
}

export interface GateEvaluation {
  id: 'A' | 'B' | 'C';
  title: string;
  windowLabel: string;
  passedCount: number;
  totalMetrics: number;
  passed: boolean;
  metrics: GateMetricStatus[];
}

export interface LongFormInputStats {
  longVideosCount?: number;
  longAvgWatchMin?: number;
  publicWatchHours?: number;
}

export interface YppProjectionInput {
  currentSubs: number;
  currentShorts90dViews: number;
  weeklyShortsCount: number;
  avgViewsPerShort: number;
  subsPer1kViews: number;
  currentLongWatchHours: number;
  weeklyLongVideosCount: number;
  avgLongWatchHoursPerVideo: number;
}

export interface YppProjectionResult {
  weeklyShortsViews: number;
  steady90dShortsViews: number;
  weeklyLongHours: number;
  steady365dLongHours: number;
  weeklySubsGain: number;
  subsPer1kEffective: number;
  earlyTier: {
    subsTarget: number;
    shorts90dTarget: number;
    watchHoursTarget: number;
    weeksToSubs: number | null;
    shortsRatioPct: number;
    hoursRatioPct: number;
  };
  fullTier2027: {
    subsTarget: number;
    shorts90dTarget: number;
    watchHoursTarget: number;
    weeksToSubs: number | null;
    weeksToWatchHours: number | null;
    weeksToShorts20m: number | null;
    shortsRatioPct: number;
    hoursRatioPct: number;
    recommendedTrack: 'long_watch_hours' | 'shorts_views' | 'dual';
  };
}

const SERIES_LABELS: Record<StrategySeriesId, string> = {
  pendulum: '钟摆波 (Pendulum)',
  sorting: '排序算法对决 (Sorting)',
  melody: '旋律弹跳/卡农 (Melody)',
  physics: '物理碰撞/轨道 (Physics)',
  math: '数学分形/乘法圆 (Math)',
  rps: '演化竞技场 (RPS Arena)',
  other: '其他实验',
  'legacy-cn': '历史无关视频',
};

const DURATION_BUCKET_META: Array<{ id: DurationBucketId; labelZh: string; isSweetSpot: boolean }> = [
  { id: '<18s', labelZh: '< 18s (偏短)', isSweetSpot: false },
  { id: '18-22s', labelZh: '18–22s (紧凑)', isSweetSpot: false },
  { id: '22-30s', labelZh: '22–30s (黄金区)', isSweetSpot: true },
  { id: '30-45s', labelZh: '30–45s (偏长)', isSweetSpot: false },
  { id: '45s+', labelZh: '45s+ (长耗损)', isSweetSpot: false },
];

export function classifyVideoSeries(title: string, isLegacy = false): StrategySeriesId {
  if (isLegacy) return 'legacy-cn';
  const t = (title || '').toLowerCase();
  if (/pendulum|synced lines|swings?/.test(t)) return 'pendulum';
  if (/rock|paper|scissors|rps|predator|species/.test(t)) return 'rps';
  if (/sort|bubble|quicksort|quick sort|insertion|selection|shell sort|merge|radix|algorithm/.test(t)) {
    return 'sorting';
  }
  if (/canon|pachelbel|bach|elise|turkish|piano|melody|chord|bouncing ball|balls? play|xylophone|fr[eè]re|polyphonic/.test(t)) {
    return 'melody';
  }
  if (/times table|cardioid|spiro|rose curve|fourier|epicycle|prime|sieve|lorenz|chaos|phyllotaxis|lissajous/.test(t)) {
    return 'math';
  }
  if (/orbit|ring|pi |galperin|gravity|collision|bounce|escape|newton|marble|polygon|fractal/.test(t)) {
    return 'physics';
  }
  return 'other';
}

export function durationBucket(durationSec: number): DurationBucketId {
  if (!Number.isFinite(durationSec) || durationSec < 18) return '<18s';
  if (durationSec < 22) return '18-22s';
  if (durationSec <= 30) return '22-30s';
  if (durationSec <= 45) return '30-45s';
  return '45s+';
}

function calcSubsPer1k(videos: RemoteVideo[]): number {
  const views = videos.reduce((s, v) => s + Math.max(0, v.views), 0);
  if (views <= 0) return 0;
  const netSubs = videos.reduce((s, v) => s + (v.subs_gained - v.subs_lost), 0);
  return Number(((netSubs / views) * 1000).toFixed(2));
}

export function computeChannelDiagnostics(
  remoteVideos: RemoteVideo[],
  nowMs = Date.now()
): ChannelDiagnostics {
  const active = remoteVideos.filter((v) => !v.is_legacy && v.views > 0);
  const totalViews = active.reduce((s, v) => s + v.views, 0);
  const totalSubs = active.reduce((s, v) => s + (v.subs_gained - v.subs_lost), 0);
  const subsPer1k = totalViews > 0 ? Number(((totalSubs / totalViews) * 1000).toFixed(2)) : 0;

  const stayedVals = active.map((v) => v.stayed_to_watch_pct).filter((x) => x > 0);
  const medianStayed = Number(median(stayedVals).toFixed(1));
  const medianViews = Math.round(median(active.map((v) => v.views)));

  const cutoff14 = nowMs - 14 * 86_400_000;
  const recent14 = active.filter((v) => {
    const ts = new Date(v.published_at).getTime();
    return Number.isFinite(ts) && ts >= cutoff14;
  });
  const recent14MedianStayed = Number(
    median(recent14.map((v) => v.stayed_to_watch_pct).filter((x) => x > 0)).toFixed(1)
  );

  const seriesMap = new Map<StrategySeriesId, RemoteVideo[]>();
  for (const v of active) {
    const sid = classifyVideoSeries(v.title, v.is_legacy);
    const list = seriesMap.get(sid) ?? [];
    list.push(v);
    seriesMap.set(sid, list);
  }
  const bySeries: SeriesDiagnosticRow[] = [...seriesMap.entries()]
    .map(([series, vids]) => {
      const sViews = vids.reduce((s, v) => s + v.views, 0);
      const sStayed = vids.map((v) => v.stayed_to_watch_pct).filter((x) => x > 0);
      return {
        series,
        labelZh: SERIES_LABELS[series] ?? series,
        count: vids.length,
        totalViews: sViews,
        medianViews: Math.round(median(vids.map((v) => v.views))),
        medianStayed: Number(median(sStayed).toFixed(1)),
        subsPer1k: calcSubsPer1k(vids),
        breakoutCount: vids.filter((v) => v.performance_tier === 'breakout').length,
      };
    })
    .sort((a, b) => b.medianStayed - a.medianStayed || b.totalViews - a.totalViews);

  const bucketMap = new Map<DurationBucketId, RemoteVideo[]>();
  for (const v of active) {
    const b = durationBucket(v.duration_sec);
    const list = bucketMap.get(b) ?? [];
    list.push(v);
    bucketMap.set(b, list);
  }
  const byDuration: DurationDiagnosticRow[] = DURATION_BUCKET_META.map((meta) => {
    const vids = bucketMap.get(meta.id) ?? [];
    const sViews = vids.reduce((s, v) => s + v.views, 0);
    const sStayed = vids.map((v) => v.stayed_to_watch_pct).filter((x) => x > 0);
    return {
      bucket: meta.id,
      labelZh: meta.labelZh,
      isSweetSpot: meta.isSweetSpot,
      count: vids.length,
      totalViews: sViews,
      medianViews: Math.round(median(vids.map((v) => v.views))),
      medianStayed: Number(median(sStayed).toFixed(1)),
      subsPer1k: calcSubsPer1k(vids),
    };
  });

  return {
    activeCount: active.length,
    totalViews,
    totalSubs,
    subsPer1k,
    medianViews,
    medianStayed,
    recent14Count: recent14.length,
    recent14MedianStayed,
    bySeries,
    byDuration,
  };
}

const GATE_DEFS: Array<{
  id: 'A' | 'B' | 'C';
  title: string;
  windowLabel: string;
  stayed: number;
  subsPer1k: number;
  longVideos: number;
  longAvgMin: number;
  watchHours: number;
}> = [
  {
    id: 'A',
    title: 'Gate A · 止血验证',
    windowLabel: '第 4 周',
    stayed: 52,
    subsPer1k: 1.0,
    longVideos: 3,
    longAvgMin: 2.5,
    watchHours: 15,
  },
  {
    id: 'B',
    title: 'Gate B · 稳定爬坡',
    windowLabel: '第 8 周',
    stayed: 55,
    subsPer1k: 1.5,
    longVideos: 8,
    longAvgMin: 3.5,
    watchHours: 60,
  },
  {
    id: 'C',
    title: 'Gate C · 冲线规模化',
    windowLabel: '第 12 周',
    stayed: 58,
    subsPer1k: 2.0,
    longVideos: 12,
    longAvgMin: 4.5,
    watchHours: 120,
  },
];

export function evaluateGates(
  remoteVideos: RemoteVideo[],
  longStats: LongFormInputStats = {}
): GateEvaluation[] {
  const active = remoteVideos.filter((v) => !v.is_legacy && v.views > 0);
  const recent30 = [...active]
    .sort((a, b) => new Date(b.published_at).getTime() - new Date(a.published_at).getTime())
    .slice(0, 30);
  const stayedActual = Number(
    median(recent30.map((v) => v.stayed_to_watch_pct).filter((x) => x > 0)).toFixed(1)
  );
  const subsActual = calcSubsPer1k(active);

  const detectedLong = active.filter((v) => v.duration_sec > 65);
  const longCountActual = longStats.longVideosCount ?? detectedLong.length;
  const longAvgMinActual =
    longStats.longAvgWatchMin ??
    (detectedLong.length > 0
      ? Number(
          (
            detectedLong.reduce((s, v) => s + v.avg_view_sec, 0) /
            detectedLong.length /
            60
          ).toFixed(2)
        )
      : 0);
  const watchHoursActual =
    longStats.publicWatchHours ??
    Number(
      active
        .filter((v) => v.duration_sec > 65)
        .reduce((s, v) => s + (v.watch_hours || 0), 0)
        .toFixed(1)
    );

  const metricPct = (actual: number, target: number) =>
    target > 0 ? Math.min(100, Math.round((actual / target) * 100)) : 100;

  return GATE_DEFS.map((g) => {
    const metrics: GateMetricStatus[] = [
      {
        key: 'stayed',
        labelZh: '继续观看率',
        actual: stayedActual,
        target: g.stayed,
        unit: '%',
        passed: stayedActual >= g.stayed,
        progressPct: metricPct(stayedActual, g.stayed),
      },
      {
        key: 'subsPer1k',
        labelZh: '每千播净订',
        actual: subsActual,
        target: g.subsPer1k,
        unit: '',
        passed: subsActual >= g.subsPer1k,
        progressPct: metricPct(subsActual, g.subsPer1k),
      },
      {
        key: 'longVideos',
        labelZh: '长视频数量',
        actual: longCountActual,
        target: g.longVideos,
        unit: '条',
        passed: longCountActual >= g.longVideos,
        progressPct: metricPct(longCountActual, g.longVideos),
      },
      {
        key: 'longAvgMin',
        labelZh: '长视频均时长',
        actual: longAvgMinActual,
        target: g.longAvgMin,
        unit: 'm',
        passed: longAvgMinActual >= g.longAvgMin,
        progressPct: metricPct(longAvgMinActual, g.longAvgMin),
      },
      {
        key: 'watchHours',
        labelZh: '公共观看时长',
        actual: watchHoursActual,
        target: g.watchHours,
        unit: 'h',
        passed: watchHoursActual >= g.watchHours,
        progressPct: metricPct(watchHoursActual, g.watchHours),
      },
    ];
    const passedCount = metrics.filter((m) => m.passed).length;
    return {
      id: g.id,
      title: g.title,
      windowLabel: g.windowLabel,
      passedCount,
      totalMetrics: metrics.length,
      passed: passedCount === metrics.length,
      metrics,
    };
  });
}

export function computeYppProjection(input: YppProjectionInput): YppProjectionResult {
  const weeklyShortsViews = Math.max(0, input.weeklyShortsCount) * Math.max(0, input.avgViewsPerShort);
  const steady90dShortsViews = Math.round((weeklyShortsViews / 7) * 90);
  const weeklyLongHours = Math.max(0, input.weeklyLongVideosCount) * Math.max(0, input.avgLongWatchHoursPerVideo);
  const steady365dLongHours = Math.round(weeklyLongHours * 52);

  const subsRate = Math.max(0, input.subsPer1kViews);
  const weeklySubsGain = (weeklyShortsViews / 1000) * subsRate + weeklyLongHours * 0.25;

  const EARLY_SUBS = 500;
  const EARLY_SHORTS = 3_000_000;
  const EARLY_HOURS = 3_000;

  const FULL_SUBS = 1_000;
  const FULL_SHORTS = 20_000_000;
  const FULL_HOURS = 8_000;

  const calcWeeks = (current: number, target: number, weeklyRate: number): number | null => {
    if (current >= target) return 0;
    if (weeklyRate <= 0) return null;
    return Math.ceil((target - current) / weeklyRate);
  };

  const weeksToSubs1k = calcWeeks(input.currentSubs, FULL_SUBS, weeklySubsGain);
  const weeksTo8kHours = calcWeeks(input.currentLongWatchHours, FULL_HOURS, weeklyLongHours);

  // Shorts 90d window is rolling 12.86 weeks: if steady90d >= target, estimate ramp (~13 weeks)
  const effectiveShorts90d = Math.max(input.currentShorts90dViews, steady90dShortsViews);
  const weeksToShorts20m =
    input.currentShorts90dViews >= FULL_SHORTS
      ? 0
      : steady90dShortsViews >= FULL_SHORTS
        ? Math.min(13, Math.ceil(FULL_SHORTS / Math.max(1, weeklyShortsViews)))
        : null;

  let recommendedTrack: 'long_watch_hours' | 'shorts_views' | 'dual' = 'long_watch_hours';
  if (weeksToShorts20m !== null && (weeksTo8kHours === null || weeksToShorts20m < weeksTo8kHours)) {
    recommendedTrack = 'shorts_views';
  } else if (weeksToShorts20m !== null && weeksTo8kHours !== null && Math.abs(weeksToShorts20m - weeksTo8kHours) <= 4) {
    recommendedTrack = 'dual';
  }

  return {
    weeklyShortsViews: Math.round(weeklyShortsViews),
    steady90dShortsViews,
    weeklyLongHours: Number(weeklyLongHours.toFixed(1)),
    steady365dLongHours,
    weeklySubsGain: Number(weeklySubsGain.toFixed(1)),
    subsPer1kEffective: subsRate,
    earlyTier: {
      subsTarget: EARLY_SUBS,
      shorts90dTarget: EARLY_SHORTS,
      watchHoursTarget: EARLY_HOURS,
      weeksToSubs: calcWeeks(input.currentSubs, EARLY_SUBS, weeklySubsGain),
      shortsRatioPct: Math.min(100, Number(((effectiveShorts90d / EARLY_SHORTS) * 100).toFixed(1))),
      hoursRatioPct: Math.min(
        100,
        Number(((Math.max(input.currentLongWatchHours, steady365dLongHours) / EARLY_HOURS) * 100).toFixed(1))
      ),
    },
    fullTier2027: {
      subsTarget: FULL_SUBS,
      shorts90dTarget: FULL_SHORTS,
      watchHoursTarget: FULL_HOURS,
      weeksToSubs: weeksToSubs1k,
      weeksToWatchHours: weeksTo8kHours,
      weeksToShorts20m,
      shortsRatioPct: Math.min(100, Number(((effectiveShorts90d / FULL_SHORTS) * 100).toFixed(1))),
      hoursRatioPct: Math.min(
        100,
        Number(((Math.max(input.currentLongWatchHours, steady365dLongHours) / FULL_HOURS) * 100).toFixed(1))
      ),
      recommendedTrack,
    },
  };
}

export interface GateAActionItem {
  id: 'cut_drags' | 'render_flagships' | 'build_long_comp' | 'replenish_gate_a' | 'engage_comments';
  priority: 1 | 2 | 3 | 4 | 5;
  severity: 'critical' | 'high' | 'medium';
  titleZh: string;
  metricBadge: string;
  reasonZh: string;
  targetTab: 'workbench' | 'studio' | 'review' | 'comments' | 'videos';
  targetIntent?: string;
  ctaLabelZh: string;
}

export interface PendingRenderOverviewItem {
  specId: string;
  specKey: string;
  workbenchId: string | null;
  renderId: string | null;
  title: string;
  durationSec: number;
  engine: string;
  status: string;
  isFlagship: boolean;
  missingReason: 'no_render' | 'media_not_ready';
}

export interface GateAActionPlan {
  gateA: GateEvaluation;
  diagnostics: ChannelDiagnostics;
  dragSeries: SeriesDiagnosticRow[];
  winnerSeries: SeriesDiagnosticRow[];
  sweetSpot: DurationDiagnosticRow | null;
  shortBucket: DurationDiagnosticRow | null;
  unrenderedFlagships: PendingRenderOverviewItem[];
  pendingRenderItems: PendingRenderOverviewItem[];
  compilationsBuiltCount: number;
  unpostedFirstComments: number;
  inboxCommentsCount: number;
  actions: GateAActionItem[];
}

export function buildGateAActionPlan(params: {
  remoteVideos: RemoteVideo[];
  specs: SpecRecord[];
  renders: RenderRecord[];
  videos: VideoRecord[];
  compilations: CompilationRecord[];
  comments: CommentRecord[];
  longStats?: LongFormInputStats;
  nowMs?: number;
}): GateAActionPlan {
  const diagnostics = computeChannelDiagnostics(params.remoteVideos, params.nowMs);
  const gates = evaluateGates(params.remoteVideos, params.longStats);
  const gateA = gates[0];

  const dragSeries = diagnostics.bySeries.filter(
    (s) => s.series !== 'legacy-cn' && s.count >= 3 && (s.medianStayed < 45 || s.subsPer1k < 0.4)
  );
  const winnerSeries = diagnostics.bySeries.filter(
    (s) => s.series !== 'legacy-cn' && s.count >= 2 && (s.medianStayed >= 48 || s.subsPer1k >= 0.7)
  );

  const sweetSpot = diagnostics.byDuration.find((d) => d.bucket === '22-30s') ?? null;
  const shortBucket = diagnostics.byDuration.find((d) => d.bucket === '<18s') ?? null;

  const renderBySpec = new Map<string, RenderRecord>();
  for (const r of params.renders) {
    if (!renderBySpec.has(r.spec_id)) {
      renderBySpec.set(r.spec_id, r);
    }
  }

  const pendingRenderItems: PendingRenderOverviewItem[] = params.specs
    .filter((s) => !['published', 'measured', 'rejected', 'qa_failed'].includes(s.status))
    .map((s): PendingRenderOverviewItem | null => {
      const r = renderBySpec.get(s.id);
      if (r?.novelty?.verdict === 'block') {
        return null;
      }
      const isNoRender = s.status === 'spec_ready' || s.status === 'idea' || !r;
      const isWorkbenchMediaMissing = Boolean(r && r.workbench_meta && !r.media_ready);
      if (!isNoRender && !isWorkbenchMediaMissing) {
        return null;
      }
      const engine = r?.workbench_meta?.engine ?? s.spec.axes.mechanic ?? '';
      const isSortDrag = engine === 'sorting' || engine === 'plinko' || engine === 'ball-sort';
      const isFlagship =
        (s.status === 'in_review' || s.status === 'spec_ready') &&
        !isSortDrag &&
        s.spec.format.duration_sec >= 20 &&
        s.spec.format.duration_sec <= 36;
      return {
        specId: s.id,
        specKey: s.spec.spec_key,
        workbenchId: s.workbench_id ?? null,
        renderId: r?.id ?? null,
        title: s.spec.publish.title,
        durationSec: s.spec.format.duration_sec,
        engine,
        status: s.status,
        isFlagship,
        missingReason: r ? 'media_not_ready' : 'no_render',
      };
    })
    .filter((item): item is PendingRenderOverviewItem => Boolean(item))
    .sort((a, b) => {
      if (a.isFlagship !== b.isFlagship) return a.isFlagship ? -1 : 1;
      const aPass = renderBySpec.get(a.specId)?.novelty?.verdict === 'warn' ? 1 : 0;
      const bPass = renderBySpec.get(b.specId)?.novelty?.verdict === 'warn' ? 1 : 0;
      if (aPass !== bPass) return aPass - bPass;
      const aRev = a.status === 'in_review' ? 0 : 1;
      const bRev = b.status === 'in_review' ? 0 : 1;
      if (aRev !== bRev) return aRev - bRev;
      return Math.abs(a.durationSec - 27) - Math.abs(b.durationSec - 27);
    });

  const unrenderedFlagships = pendingRenderItems.filter((item) => item.isFlagship);

  const compilationsBuiltCount = params.compilations.length;
  const unpostedFirstComments = params.videos.filter(
    (v) => v.state === 'published' && Boolean(v.first_comment?.trim()) && !v.first_comment_posted
  ).length;
  const inboxCommentsCount = params.comments.filter((c) => c.status === 'inbox').length;

  const stayedMetric = gateA.metrics.find((m) => m.key === 'stayed');
  const subsMetric = gateA.metrics.find((m) => m.key === 'subsPer1k');
  const longMetric = gateA.metrics.find((m) => m.key === 'longVideos');
  const hoursMetric = gateA.metrics.find((m) => m.key === 'watchHours');

  const actions: GateAActionItem[] = [];

  if (unrenderedFlagships.length > 0) {
    actions.push({
      id: 'render_flagships',
      priority: 1,
      severity: 'critical',
      titleZh: `立刻渲染并送审 ${unrenderedFlagships.length} 条旗舰高留存 Shorts`,
      metricBadge: `${unrenderedFlagships.length} 条待出片 (22–32s)`,
      reasonZh: `队列里已有 ${unrenderedFlagships.slice(0, 2).map((x) => `「${x.title.slice(0, 22)}…」`).join('、')} 等高潜配方，但 MP4 尚未出片，无法上传推进。`,
      targetTab: 'studio',
      targetIntent: 'batch_render',
      ctaLabelZh: '一键批量渲染待审成片',
    });
  }

  if (!longMetric?.passed || !hoursMetric?.passed || compilationsBuiltCount < 3) {
    const gapVids = Math.max(0, (longMetric?.target ?? 3) - (longMetric?.actual ?? 0));
    actions.push({
      id: 'build_long_comp',
      priority: 2,
      severity: 'critical',
      titleZh: '制作 16:9 单主题连续长视频（含自定义封面）',
      metricBadge: `长片 ${compilationsBuiltCount} 条 · 缺 ${gapVids} 条 / ${Math.max(0, Number(((hoursMetric?.target ?? 15) - (hoursMetric?.actual ?? 0)).toFixed(1)))}h`,
      reasonZh: '当前 Gate A 的长视频数、均时长、公开时长 3 项指标需要高质量横版长片支撑；已重做为单镜头 4 阶递进进化 + 1280×720 自定义封面，不再硬拼短片。',
      targetTab: 'studio',
      targetIntent: 'native_16x9_comp',
      ctaLabelZh: '前往 16:9 长视频工坊',
    });
  }

  if (!stayedMetric?.passed || dragSeries.length > 0) {
    const topDrag = dragSeries[0];
    const topWin = winnerSeries[0];
    actions.push({
      id: 'replenish_gate_a',
      priority: 3,
      severity: 'critical',
      titleZh: '按止血配比严选 7 条 22–30s 高留存接档 Shorts',
      metricBadge: `近30条留存 ${stayedMetric?.actual ?? diagnostics.medianStayed}% / ≥52%`,
      reasonZh: `${topDrag ? `${topDrag.labelZh}（${topDrag.count}条·${topDrag.medianStayed}%）` : '偏短实验'}拉低大盘，而 ${topWin ? `${topWin.labelZh}（${topWin.medianStayed}%）` : '物理/旋律'}与 22–30s（${sweetSpot?.medianStayed ?? 47.9}%）显著跑赢。一键剔除排序/短 Plinko 锁定高留存周更。`,
      targetTab: 'workbench',
      targetIntent: 'gate_a_pick',
      ctaLabelZh: '严选本周 7 条止血配比',
    });
  }

  if (!subsMetric?.passed || inboxCommentsCount > 0 || unpostedFirstComments > 0) {
    actions.push({
      id: 'engage_comments',
      priority: 4,
      severity: 'high',
      titleZh: '拉升千播净增订阅（置顶首评 + 评论互动 + Shorts 挂长片）',
      metricBadge: `当前 ${subsMetric?.actual ?? diagnostics.subsPer1k}/千播 · 目标 ≥1.0`,
      reasonZh: `钟摆波千播订达 1.21 而排序仅 0.27；同步并回复观众评论（待处理 ${inboxCommentsCount} 条），并在高播 Shorts 的 Related Video 挂载 16:9 合集可翻倍转化。`,
      targetTab: 'comments',
      ctaLabelZh: inboxCommentsCount > 0 ? `处理 ${inboxCommentsCount} 条待回评论` : '同步并回复频道评论',
    });
  }

  return {
    gateA,
    diagnostics,
    dragSeries,
    winnerSeries,
    sweetSpot,
    shortBucket,
    unrenderedFlagships,
    pendingRenderItems,
    compilationsBuiltCount,
    unpostedFirstComments,
    inboxCommentsCount,
    actions: actions.sort((a, b) => a.priority - b.priority),
  };
}


