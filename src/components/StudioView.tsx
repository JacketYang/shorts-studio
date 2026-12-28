import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Film,
  MonitorPlay,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Shuffle,
  SlidersHorizontal,
  Trash2,
  UploadCloud,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import type { VideoSpec, WorkbenchRecipeMeta } from '../domain/types';
import type { StudioState } from '../types/ui';
import { workbenchMetaToWorkbenchSpec, WORKBENCH_ENGINE_LABELS } from '../workbench/bridge';
import { buildCatalog } from '../workbench/catalog/catalog';
import {
  EPISODE_DEFAULT_THEME_IDX,
  buildEpisodePlan,
  formatEpisodeTimecode,
  toEpisodeChapterItems,
  type EpisodeChapterItem,
  type EpisodeContinuityMode,
} from '../workbench/compilation-plan';
import {
  COMPILATION_THEME_PRESETS,
  computeEngineBoostsFromRemote,
  pickCompilationRecipeBatch,
  type CompilationThemeId,
} from '../workbench/diversity';
import {
  buildChapterBumperScene,
  buildEpisodeIntroScene,
  buildEpisodeOutroScene,
} from '../workbench/engine/episode-cards';
import { clampTempoScale, VOICE_OPTIONS } from '../workbench/engine/presets';
import { drawStill, startPreview } from '../workbench/engine/preview';
import { renderVideo } from '../workbench/engine/render';
import { LANDSCAPE_LAYOUT, PORTRAIT_LAYOUT, type Voice } from '../workbench/engine/types';
import { THEMES } from '../workbench/engine/util';
import { buildScene, themeOf } from '../workbench/scenes';
import {
  postBinaryWithRetry,
  postCompilationWithPolling,
  postUploadWithPolling,
  readJsonResponse,
  sanitizeUiErrorMessage,
} from '../lib/api-fetch';
import { buildRenderedMediaItems, formatMediaBytes } from '../lib/rendered-media';
import { LongformStudioPanel } from './LongformStudioPanel';
import {
  arenaLabel,
  describeSpecPublishStage,
  formatUtc8DateTime,
  matchesSearchTokens,
  mechanicLabel,
  shortCode,
} from '../lib/studio-display';
import { CreativeAudioTuner } from './CreativeAudioTuner';
import { PaginationBar, paginateSlice } from './PaginationBar';
import { RenderedMediaGallery } from './RenderedMediaGallery';
import { SimulationPlayer } from './SimulationPlayer';

interface StudioViewProps {
  state: StudioState;
  initialIntent?: string;
  onIntentConsumed?: () => void;
  onRefresh: () => Promise<void>;
  onNavigate: (tab: string, intent?: string) => void;
}

interface NativeCreativeDraft {
  title: string;
  hookLine: string;
  melodyId: string;
  tempoBpm: number;
  motionSpeedScale: number;
  instrument: string;
  transpose: number;
  reverb: number;
  paletteFamily: 'neon' | 'pastel' | 'mono' | 'warm' | 'cool';
  seed: number;
}

const NATIVE_PALETTE_PREVIEW: Record<
  'neon' | 'pastel' | 'mono' | 'warm' | 'cool',
  { colors: string[]; bg: [string, string] }
> = {
  neon: { colors: ['#00F5D4', '#F15BB5', '#FEE440', '#9B5DE5'], bg: ['#05060F', '#101437'] },
  pastel: { colors: ['#FFADAD', '#FFD6A5', '#CAFFBF', '#9BF6FF'], bg: ['#1E1B2E', '#2A2438'] },
  mono: { colors: ['#F8FAFC', '#CBD5E1', '#94A3B8', '#64748B'], bg: ['#09090B', '#18181B'] },
  warm: { colors: ['#F97316', '#FBBF24', '#EF4444', '#FB7185'], bg: ['#1C0F0A', '#2D160C'] },
  cool: { colors: ['#38BDF8', '#22D3EE', '#818CF8', '#34D399'], bg: ['#061423', '#0B253A'] },
};

function makeNativeDraftFromSpec(spec: VideoSpec): NativeCreativeDraft {
  const mRef = spec.audio.music?.melody_ref;
  return {
    title: spec.publish.title,
    hookLine: spec.concept.hook_line,
    melodyId: mRef?.source === 'library' ? mRef.id : 'pd:canon-in-d',
    tempoBpm: spec.audio.music?.tempo_bpm ?? 108,
    motionSpeedScale: 1,
    instrument: spec.audio.music?.instrument ?? 'marimba',
    transpose: spec.audio.music?.transpose ?? 0,
    reverb: spec.audio.music?.reverb ?? 0.12,
    paletteFamily: spec.scene.style.palette.family,
    seed: spec.scene.seed,
  };
}

export const StudioView: React.FC<StudioViewProps> = ({
  state,
  initialIntent,
  onIntentConsumed,
  onRefresh,
  onNavigate,
}) => {
  const catalogRecipes = useMemo(() => buildCatalog(), []);
  const analyticsBoostSignature = useMemo(
    () => JSON.stringify(computeEngineBoostsFromRemote(state.remote_videos)),
    [state.remote_videos]
  );
  const analyticsBoost = useMemo(
    () => JSON.parse(analyticsBoostSignature) as Record<string, number>,
    [analyticsBoostSignature]
  );

  const [selectedRenderId, setSelectedRenderId] = useState<string>(state.renders[0]?.id ?? '');
  const [compRenderIds, setCompRenderIds] = useState<string[]>(() =>
    state.renders.filter((r) => !r.workbench_meta || r.media_ready).slice(0, 2).map((r) => r.id)
  );
  const [compTitle, setCompTitle] = useState('Relaxing Physics & Music Compilation (No Ads)');
  const [compAspect, setCompAspect] = useState<'16:9' | '9:16'>('16:9');
  const [compMsg, setCompMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedCompId, setCopiedCompId] = useState<string | null>(null);
  const [publishingCompId, setPublishingCompId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);

  // Batch render queue for unrendered workbench renders
  const [batchRendering, setBatchRendering] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    idx: number;
    total: number;
    title: string;
    stage: string;
    p: number;
  } | null>(null);
  const batchCancelRef = useRef({ cancelled: false });

  // Native 16:9 compilation state
  const [nativeCompTheme, setNativeCompTheme] = useState<CompilationThemeId>('pendulum-hypnosis');
  const [nativeCompCount, setNativeCompCount] = useState<6 | 8 | 10>(8);
  const [nativeCompRes, setNativeCompRes] = useState<'720' | '1080'>('1080');
  const [nativeCompTitle, setNativeCompTitle] = useState(
    COMPILATION_THEME_PRESETS[0].defaultTitle
  );
  const [nativeTitleCustom, setNativeTitleCustom] = useState(false);
  const [nativeExcludeOffset, setNativeExcludeOffset] = useState(0);
  const [episodeContinuity, setEpisodeContinuity] = useState<EpisodeContinuityMode>('unified_dark');
  const [episodeThemeIdx, setEpisodeThemeIdx] = useState<number>(EPISODE_DEFAULT_THEME_IDX['pendulum-hypnosis']);
  const [includeIntro, setIncludeIntro] = useState(false);
  const [includeBumpers, setIncludeBumpers] = useState(false);
  const [includeOutro, setIncludeOutro] = useState(true);
  const [episodeChapters, setEpisodeChapters] = useState<EpisodeChapterItem[]>([]);
  const [previewSegId, setPreviewSegId] = useState<string>('');
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewSound, setPreviewSound] = useState(true);
  const [previewTime, setPreviewTime] = useState(1.8);
  const nativePreviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [nativeRendering, setNativeRendering] = useState(false);
  const [nativeProgress, setNativeProgress] = useState<{
    idx: number;
    total: number;
    title: string;
    stage: string;
    p: number;
  } | null>(null);
  const [nativeChapterStates, setNativeChapterStates] = useState<
    Array<{
      id: string;
      title: string;
      kind: 'intro' | 'bumper' | 'chapter' | 'outro';
      status: 'pending' | 'rendering' | 'uploading' | 'done' | 'error';
      pct: number;
    }>
  >([]);
  const [nativeElapsedSec, setNativeElapsedSec] = useState(0);
  const [lastBuiltCompilationId, setLastBuiltCompilationId] = useState<string | null>(null);
  const [serverStitchStatus, setServerStitchStatus] = useState<{
    taskId: string;
    phase: string;
    elapsedSec: number;
  } | null>(null);
  const nativeCancelRef = useRef({ cancelled: false });

  const batchSectionRef = useRef<HTMLDivElement | null>(null);
  const compSectionRef = useRef<HTMLDivElement | null>(null);
  const autoCreateSpecRef = useRef<string | null>(null);
  const pendingSelectRenderIdRef = useRef<string | null>(null);

  const [studioTab, setStudioTab] = useState<'queue' | 'compilations' | 'media'>('queue');
  const [queueFilter, setQueueFilter] = useState<'all' | 'unrendered' | 'ready'>('all');
  const [queueSearch, setQueueSearch] = useState('');
  const [queuePage, setQueuePage] = useState(1);
  const [modeBPage, setModeBPage] = useState(1);
  const [compListPage, setCompListPage] = useState(1);
  const QUEUE_PAGE_SIZE = 8;
  const MODE_B_PAGE_SIZE = 8;
  const COMP_PAGE_SIZE = 5;

  const [tunerOpen, setTunerOpen] = useState(true);
  const [draftWbMeta, setDraftWbMeta] = useState<WorkbenchRecipeMeta | null>(null);
  const [draftWbTitle, setDraftWbTitle] = useState('');
  const [nativeDraft, setNativeDraft] = useState<NativeCreativeDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [savingCreative, setSavingCreative] = useState(false);
  const [savingAndRendering, setSavingAndRendering] = useState(false);
  const [renderSaveProgress, setRenderSaveProgress] = useState<{ stage: string; p: number } | null>(null);
  const [creativeNotice, setCreativeNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string; title: string } | null>(null);
  const [renderActionMsg, setRenderActionMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const renderedMediaCount = useMemo(
    () =>
      buildRenderedMediaItems({
        specs: state.specs,
        renders: state.renders,
        compilations: state.compilations,
        videos: state.videos,
        remoteVideos: state.remote_videos,
      }).length,
    [state.specs, state.renders, state.compilations, state.videos, state.remote_videos]
  );

  useEffect(() => {
    if (!nativeRendering) return;
    const startedAt = Date.now();
    setNativeElapsedSec(0);
    const timer = setInterval(() => {
      setNativeElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [nativeRendering]);

  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  useEffect(() => {
    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const targetKey = `build:${state.channel.id}`;

    const pollTask = async (taskId: string) => {
      if (cancelled) return;
      try {
        const res = await fetch(`/api/compilations/tasks/${encodeURIComponent(taskId)}`);
        const parsed = await readJsonResponse<{
          id?: string;
          status?: 'running' | 'completed' | 'failed';
          phase?: string;
          elapsed_ms?: number;
          result?: {
            compilation?: { id: string; title: string; chapters?: unknown[]; duration_sec: number };
          };
          error?: string;
        }>(res, '查询后台合集任务失败');
        if (cancelled) return;
        if (!parsed.ok) {
          setServerStitchStatus(null);
          return;
        }
        const t = parsed.data;
        if (t.status === 'running') {
          setServerStitchStatus({
            taskId,
            phase: t.phase || 'ffmpeg 正在后台拼接 16:9 成片…',
            elapsedSec: Math.floor((t.elapsed_ms ?? 0) / 1000),
          });
          pollTimer = setTimeout(() => void pollTask(taskId), 1500);
        } else if (t.status === 'completed') {
          setServerStitchStatus(null);
          const comp = t.result?.compilation;
          if (comp) {
            setLastBuiltCompilationId(comp.id);
            setCompMsg({
              ok: true,
              text: `后台 16:9 合集「${comp.title}」(${comp.duration_sec}s) 已合成完毕！可点击试播或下载 MP4。`,
            });
            await onRefreshRef.current();
          }
        } else if (t.status === 'failed') {
          setServerStitchStatus(null);
          setCompMsg({ ok: false, text: sanitizeUiErrorMessage(t.error, '后台 16:9 合集合成失败') });
        }
      } catch {
        if (!cancelled) {
          pollTimer = setTimeout(() => void pollTask(taskId), 2000);
        }
      }
    };

    const probe = async () => {
      try {
        const res = await fetch(`/api/compilations/tasks/by-target/${encodeURIComponent(targetKey)}`);
        if (!res.ok || cancelled) return;
        const task = (await res.json()) as {
          id?: string;
          status?: 'running' | 'completed' | 'failed';
          phase?: string;
          elapsed_ms?: number;
          ended_at?: string;
          result?: { compilation?: { id: string; title: string; duration_sec: number } };
          error?: string;
        };
        if (cancelled) return;
        if (task.status === 'running' && task.id) {
          setServerStitchStatus({
            taskId: task.id,
            phase: task.phase || '检测到后台仍有 16:9 合集正在拼接…',
            elapsedSec: Math.floor((task.elapsed_ms ?? 0) / 1000),
          });
          pollTimer = setTimeout(() => void pollTask(task.id!), 1200);
        } else if (
          task.status === 'completed' &&
          task.ended_at &&
          Date.now() - Date.parse(task.ended_at) < 10 * 60_000 &&
          task.result?.compilation
        ) {
          setLastBuiltCompilationId(task.result.compilation.id);
        }
      } catch {
        // Ignore probe failures on mount
      }
    };

    void probe();
    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [state.channel.id]);

  const unrenderedWbRenders = useMemo(() => {
    const list = state.renders.filter((r) => Boolean(r.workbench_meta && !r.media_ready));
    return list.sort((a, b) => {
      const sa = state.specs.find((s) => s.id === a.spec_id);
      const sb = state.specs.find((s) => s.id === b.spec_id);
      const aRev = sa?.status === 'in_review' ? 0 : 1;
      const bRev = sb?.status === 'in_review' ? 0 : 1;
      if (aRev !== bRev) return aRev - bRev;
      const aSort = a.workbench_meta?.engine === 'sorting' || a.workbench_meta?.engine === 'plinko' ? 1 : 0;
      const bSort = b.workbench_meta?.engine === 'sorting' || b.workbench_meta?.engine === 'plinko' ? 1 : 0;
      return aSort - bSort;
    });
  }, [state.renders, state.specs]);

  const filteredRenders = useMemo(() => {
    const base =
      queueFilter === 'unrendered'
        ? state.renders.filter((r) => Boolean(r.workbench_meta && !r.media_ready))
        : queueFilter === 'ready'
          ? state.renders.filter((r) => !r.workbench_meta || r.media_ready)
          : state.renders;
    if (!queueSearch.trim()) return base;
    return base.filter((r) => {
      const sp = state.specs.find((s) => s.id === r.spec_id);
      const vid = state.videos.find((v) => v.render_id === r.id || v.spec_id === r.spec_id);
      return matchesSearchTokens(
        queueSearch,
        [
          sp?.spec.publish.title,
          sp?.spec.spec_key,
          sp?.workbench_id,
          r.workbench_meta?.engine,
          sp?.spec.axes.mechanic,
          vid?.yt_video_id,
        ],
        [
          { prefix: '渲染', id: r.id },
          { prefix: '规格', id: r.spec_id },
          { prefix: '排期', id: vid?.id },
        ]
      );
    });
  }, [state.renders, state.specs, state.videos, queueFilter, queueSearch]);

  const pagedRenders = useMemo(
    () => paginateSlice(filteredRenders, queuePage, QUEUE_PAGE_SIZE),
    [filteredRenders, queuePage]
  );

  const pagedModeBRenders = useMemo(
    () => paginateSlice(state.renders, modeBPage, MODE_B_PAGE_SIZE),
    [state.renders, modeBPage]
  );

  const pagedCompilations = useMemo(
    () => paginateSlice(state.compilations, compListPage, COMP_PAGE_SIZE),
    [state.compilations, compListPage]
  );

  const nativeCompBatch = useMemo(() => {
    const excludeBaseIds = new Set<string>();
    if (nativeExcludeOffset > 0) {
      catalogRecipes.slice(0, nativeExcludeOffset * 3).forEach((r) => excludeBaseIds.add(r.id));
    }
    return pickCompilationRecipeBatch(catalogRecipes, nativeCompCount, {
      excludeBaseIds,
      analyticsBoost,
      themeId: nativeCompTheme,
    });
  }, [catalogRecipes, nativeCompCount, nativeExcludeOffset, analyticsBoost, nativeCompTheme]);

  const activeThemePreset = useMemo(
    () => COMPILATION_THEME_PRESETS.find((t) => t.id === nativeCompTheme) ?? COMPILATION_THEME_PRESETS[0],
    [nativeCompTheme]
  );

  // Sync editable chapter sequence when theme preset / count / shuffle offset changes
  useEffect(() => {
    setEpisodeChapters(toEpisodeChapterItems(nativeCompBatch.picks));
    setPreviewSegId('intro');
  }, [nativeCompBatch]);

  const episodePlan = useMemo(
    () =>
      buildEpisodePlan(episodeChapters, {
        episodeTitle: nativeCompTitle || activeThemePreset.defaultTitle,
        episodeSubtitle: activeThemePreset.subtitleEn,
        continuityMode: episodeContinuity,
        unifiedThemeIdx: episodeThemeIdx,
        includeIntro,
        includeBumpers,
        includeOutro,
      }),
    [
      episodeChapters,
      nativeCompTitle,
      activeThemePreset.defaultTitle,
      activeThemePreset.subtitleEn,
      episodeContinuity,
      episodeThemeIdx,
      includeIntro,
      includeBumpers,
      includeOutro,
    ]
  );

  const activePreviewSegIdx = useMemo(() => {
    const idx = episodePlan.segments.findIndex((s) => s.id === previewSegId);
    if (idx >= 0) return idx;
    const firstChap = episodePlan.segments.findIndex((s) => s.kind === 'chapter');
    return firstChap >= 0 ? firstChap : 0;
  }, [episodePlan.segments, previewSegId]);

  const activePreviewSeg = episodePlan.segments[activePreviewSegIdx] ?? null;

  useEffect(() => {
    setPreviewPlaying(false);
    if (activePreviewSeg) {
      setPreviewTime(Math.min(Math.max(0.4, activePreviewSeg.durationSec * 0.35), activePreviewSeg.durationSec - 0.2));
    }
  }, [activePreviewSeg?.id]);

  const activePreviewBuilt = useMemo(() => {
    if (!activePreviewSeg) return null;
    try {
      const th = THEMES[activePreviewSeg.themeIdx % THEMES.length];
      const totalDurationLabel = formatEpisodeTimecode(episodePlan.estimatedTotalSec);
      if (activePreviewSeg.kind === 'intro') {
        const scene = buildEpisodeIntroScene({
          title: nativeCompTitle || activeThemePreset.defaultTitle,
          subtitle: activeThemePreset.subtitleEn,
          theme: th,
          totalDurationLabel,
          chapters: episodeChapters.map((c, idx) => ({
            index: idx + 1,
            title: c.spec.title,
            engineLabel: WORKBENCH_ENGINE_LABELS[c.spec.engine] ?? c.spec.engine,
            durationSec: c.durationSec,
          })),
        });
        return {
          scene,
          theme: th,
          hook: '',
          badge: undefined,
          label: `片头序幕 · ${activePreviewSeg.durationSec.toFixed(1)}s`,
          meta: `${th.labelZh} · 目录导览`,
        };
      }
      if (activePreviewSeg.kind === 'bumper') {
        const chItem = activePreviewSeg.chapterItem;
        const scene = buildChapterBumperScene({
          chapterIndex: activePreviewSeg.chapterIndex,
          totalChapters: activePreviewSeg.totalChapters,
          title: chItem.spec.title,
          hook: chItem.spec.hook,
          engineLabel: WORKBENCH_ENGINE_LABELS[chItem.spec.engine] ?? chItem.spec.engine,
          theme: th,
        });
        return {
          scene,
          theme: th,
          hook: '',
          badge: undefined,
          label: `第 ${activePreviewSeg.chapterIndex} 章转场导视`,
          meta: `${th.labelZh} · ${chItem.spec.engine}`,
        };
      }
      if (activePreviewSeg.kind === 'outro') {
        const scene = buildEpisodeOutroScene({
          title: nativeCompTitle || activeThemePreset.defaultTitle,
          chaptersCount: episodeChapters.length,
          totalDurationLabel,
          theme: th,
        });
        return {
          scene,
          theme: th,
          hook: '',
          badge: undefined,
          label: `片尾 YouTube 导流安全区卡`,
          meta: `${th.labelZh} · 结束卡`,
        };
      }
      const chItem = activePreviewSeg.chapterItem;
      const scene = buildScene(chItem.spec, LANDSCAPE_LAYOUT);
      const badge = {
        index: activePreviewSeg.chapterIndex,
        total: activePreviewSeg.totalChapters,
      };
      return {
        scene,
        theme: th,
        hook: chItem.spec.hook,
        badge,
        label: `第 ${activePreviewSeg.chapterIndex} 章 · ${chItem.spec.title}`,
        meta: `${chItem.spec.engine} · ${th.labelZh}`,
      };
    } catch {
      return null;
    }
  }, [
    activePreviewSeg,
    episodePlan.estimatedTotalSec,
    nativeCompTitle,
    activeThemePreset.defaultTitle,
    activeThemePreset.summaryZh,
    episodeChapters,
  ]);

  useEffect(() => {
    if (studioTab !== 'compilations') return;
    const canvas = nativePreviewCanvasRef.current;
    if (!canvas || !activePreviewBuilt) return;
    const { scene, theme, hook, badge } = activePreviewBuilt;
    if (previewPlaying) {
      const handle = startPreview(canvas, scene, theme, hook, previewSound, LANDSCAPE_LAYOUT, badge);
      return () => handle.stop();
    }
    const t = Math.min(previewTime, Math.max(0.1, scene.duration - 0.15));
    drawStill(canvas, scene, theme, hook, t, LANDSCAPE_LAYOUT, badge);
  }, [studioTab, activePreviewBuilt, previewPlaying, previewSound, previewTime]);

  useEffect(() => {
    const pendingId = pendingSelectRenderIdRef.current;
    if (!pendingId) return;
    const idx = state.renders.findIndex((r) => r.id === pendingId);
    if (idx >= 0) {
      pendingSelectRenderIdRef.current = null;
      setStudioTab('queue');
      setQueueFilter('all');
      setQueueSearch('');
      setTunerOpen(true);
      setSelectedRenderId(state.renders[idx].id);
      setQueuePage(Math.floor(idx / QUEUE_PAGE_SIZE) + 1);
      setTimeout(() => batchSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
    }
  }, [state.renders]);

  useEffect(() => {
    if (!initialIntent) return;
    if (initialIntent === 'batch_render') {
      setStudioTab('queue');
      setQueueFilter('all');
      setQueueSearch('');
      if (unrenderedWbRenders[0]) {
        setSelectedRenderId(unrenderedWbRenders[0].id);
        const idx = state.renders.findIndex((r) => r.id === unrenderedWbRenders[0].id);
        if (idx >= 0) setQueuePage(Math.floor(idx / QUEUE_PAGE_SIZE) + 1);
      }
      setTimeout(() => batchSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
      onIntentConsumed?.();
    } else if (initialIntent === 'native_16x9_comp') {
      setStudioTab('compilations');
      setTimeout(() => compSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
      onIntentConsumed?.();
    } else if (initialIntent === 'media' || initialIntent === 'rendered') {
      setStudioTab('media');
      onIntentConsumed?.();
    } else if (initialIntent.startsWith('render:')) {
      const targetRenderId = initialIntent.slice(7);
      let idx = state.renders.findIndex((r) => r.id === targetRenderId);
      setStudioTab('queue');
      setQueueFilter('all');
      setQueueSearch('');
      setTunerOpen(true);
      if (idx < 0) {
        const linkedVideo = state.videos.find((v) => v.render_id === targetRenderId);
        if (linkedVideo) {
          idx = state.renders.findIndex((r) => r.spec_id === linkedVideo.spec_id);
        }
      }
      if (idx >= 0) {
        setSelectedRenderId(state.renders[idx].id);
        setQueuePage(Math.floor(idx / QUEUE_PAGE_SIZE) + 1);
        setRenderActionMsg(null);
      } else {
        setRenderActionMsg({
          ok: false,
          text: '未在当前频道的渲染队列找到对应视频（可能已被清理或属于其他环境/频道），请在「创意库」或「今日待办」重新发起渲染。',
        });
      }
      setTimeout(() => batchSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
      onIntentConsumed?.();
    } else if (initialIntent.startsWith('spec:')) {
      const targetSpecId = initialIntent.slice(5);
      const idx = state.renders.findIndex((r) => r.spec_id === targetSpecId);
      setStudioTab('queue');
      setQueueFilter('all');
      setQueueSearch('');
      setTunerOpen(true);
      if (idx >= 0) {
        setSelectedRenderId(state.renders[idx].id);
        setQueuePage(Math.floor(idx / QUEUE_PAGE_SIZE) + 1);
        setRenderActionMsg(null);
        setTimeout(() => batchSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
        onIntentConsumed?.();
      } else {
        const targetSpec = state.specs.find((s) => s.id === targetSpecId);
        onIntentConsumed?.();
        if (!targetSpec) {
          setRenderActionMsg({
            ok: false,
            text: '未在当前频道找到该创作规格（可能已被删除或属于其他环境/频道）。',
          });
        } else if (autoCreateSpecRef.current !== targetSpecId) {
          autoCreateSpecRef.current = targetSpecId;
          setRenderActionMsg({
            ok: true,
            text: `正在为「${targetSpec.spec.publish.title}」自动创建渲染任务并定位…`,
          });
          void (async () => {
            try {
              const res = await fetch(`/api/specs/${encodeURIComponent(targetSpecId)}/render`, {
                method: 'POST',
              });
              const parsed = await readJsonResponse<{ render?: { id?: string } }>(
                res,
                '自动创建渲染任务失败'
              );
              if (!parsed.ok) {
                setRenderActionMsg({
                  ok: false,
                  text: parsed.data.error ?? '自动创建渲染任务失败',
                });
                return;
              }
              const createdId = parsed.data.render?.id;
              if (createdId) pendingSelectRenderIdRef.current = createdId;
              await onRefreshRef.current();
              if (createdId) setSelectedRenderId(createdId);
              setRenderActionMsg({
                ok: true,
                text: `已为「${targetSpec.spec.publish.title}」创建渲染任务并定位，可继续预览或导出成片。`,
              });
            } catch (err) {
              setRenderActionMsg({
                ok: false,
                text: err instanceof Error ? err.message : '自动创建渲染任务失败',
              });
            } finally {
              autoCreateSpecRef.current = null;
            }
          })();
        }
      }
    }
  }, [initialIntent, onIntentConsumed, unrenderedWbRenders, state.renders, state.specs, state.videos]);

  const selectedRender =
    state.renders.find((r) => r.id === selectedRenderId) ?? state.renders[0] ?? null;
  const selectedSpec = selectedRender
    ? state.specs.find((s) => s.id === selectedRender.spec_id) ?? null
    : null;

  // Sync draft when selection or saved spec timestamp changes
  useEffect(() => {
    setDirty(false);
    if (!selectedRender || !selectedSpec) {
      setDraftWbMeta(null);
      setDraftWbTitle('');
      setNativeDraft(null);
      return;
    }
    if (selectedRender.workbench_meta) {
      const m = selectedRender.workbench_meta;
      setDraftWbMeta({
        ...m,
        params:
          m.params && typeof m.params === 'object'
            ? structuredClone(m.params)
            : {},
      });
      setDraftWbTitle(selectedSpec.spec.publish.title);
      setNativeDraft(null);
    } else {
      setDraftWbMeta(null);
      setDraftWbTitle('');
      setNativeDraft(makeNativeDraftFromSpec(selectedSpec.spec));
    }
  }, [selectedRender?.id, selectedSpec?.id, selectedSpec?.updated_at]);

  useEffect(() => {
    setCreativeNotice(null);
  }, [selectedSpec?.id]);

  const draftWbSceneInfo = useMemo(() => {
    if (!draftWbMeta || !selectedSpec) {
      return { duration: draftWbMeta?.duration_sec ?? 25, audioEndSec: undefined as number | undefined };
    }
    try {
      const wbSpec = workbenchMetaToWorkbenchSpec(
        draftWbMeta,
        draftWbTitle || selectedSpec.spec.publish.title,
        selectedSpec.spec.publish.description,
        selectedSpec.spec.publish.tags
      );
      const scene = buildScene(wbSpec);
      let maxEnd = 0;
      for (const ev of scene.audio) {
        const tail =
          ev.voice === 'bell' ? 1.85 :
          ev.voice === 'celesta' ? 1.6 :
          ev.voice === 'rhodes' ? 1.45 :
          ev.voice === 'kalimba' ? 1.15 :
          ev.voice === 'marimba' ? 0.95 :
          ev.voice === 'pluck' ? 0.9 :
          ev.voice === 'tennis' ? 0.34 :
          ev.voice === 'billiard' ? 0.28 :
          ev.voice === 'pingpong' ? 0.22 :
          ev.voice === 'pad' ? (ev.d ?? 3.2) :
          0.5;
        maxEnd = Math.max(maxEnd, ev.t + tail);
      }
      return { duration: scene.duration, audioEndSec: maxEnd };
    } catch {
      return { duration: draftWbMeta.duration_sec, audioEndSec: undefined as number | undefined };
    }
  }, [draftWbMeta, draftWbTitle, selectedSpec]);
  const draftWbDuration = draftWbSceneInfo.duration;

  const liveSpecForPlayer = useMemo<VideoSpec | null>(() => {
    if (!selectedSpec) return null;
    if (selectedRender?.workbench_meta && draftWbMeta) {
      return {
        ...selectedSpec.spec,
        scene: {
          ...selectedSpec.spec.scene,
          seed: draftWbMeta.seed,
        },
        concept: {
          ...selectedSpec.spec.concept,
          hook_line: draftWbMeta.hook,
          working_title: draftWbTitle || selectedSpec.spec.publish.title,
        },
        publish: {
          ...selectedSpec.spec.publish,
          title: draftWbTitle || selectedSpec.spec.publish.title,
        },
      };
    }
    if (!selectedRender?.workbench_meta && nativeDraft) {
      const base = selectedSpec.spec;
      const cloned: VideoSpec = structuredClone(base);
      cloned.publish.title = nativeDraft.title || base.publish.title;
      cloned.concept.working_title = cloned.publish.title;
      cloned.concept.hook_line = nativeDraft.hookLine || base.concept.hook_line;
      cloned.scene.seed = nativeDraft.seed;
      const pal = NATIVE_PALETTE_PREVIEW[nativeDraft.paletteFamily];
      if (pal) {
        cloned.scene.style.palette = { family: nativeDraft.paletteFamily, colors: [...pal.colors] };
        cloned.scene.style.background = { type: 'gradient', colors: [...pal.bg] };
      }
      if (cloned.audio.music) {
        cloned.audio.music.melody_ref = { source: 'library', id: nativeDraft.melodyId };
        cloned.audio.music.tempo_bpm = nativeDraft.tempoBpm;
        cloned.audio.music.instrument = nativeDraft.instrument;
        cloned.audio.music.transpose = nativeDraft.transpose;
        cloned.audio.music.reverb = nativeDraft.reverb;
      }
      const s = clampTempoScale(nativeDraft.motionSpeedScale);
      if (Math.abs(s - 1) > 0.001) {
        const scParams = cloned.scene.params as Record<string, Record<string, unknown>>;
        if (cloned.scene.template === 'melody-bounce' && scParams.balls && typeof scParams.balls.speed === 'number') {
          scParams.balls.speed = Number(Math.max(0.25, Math.min(1.5, scParams.balls.speed * s)).toFixed(3));
        } else if (cloned.scene.template === 'orbit-sync' && scParams.orbits && typeof scParams.orbits.base_omega === 'number') {
          scParams.orbits.base_omega = Number(Math.max(0.3, Math.min(4.0, scParams.orbits.base_omega * s)).toFixed(3));
        } else if (cloned.scene.template === 'pendulum-wave' && scParams.rule && typeof scParams.rule.cycle_sec === 'number') {
          scParams.rule.cycle_sec = Number(Math.max(8, Math.min(60, scParams.rule.cycle_sec / s)).toFixed(2));
        } else if (cloned.scene.template === 'rings-escape' && scParams.rings && typeof scParams.rings.rotation_deg_per_s === 'number') {
          scParams.rings.rotation_deg_per_s = Number(
            Math.max(-120, Math.min(120, scParams.rings.rotation_deg_per_s * s)).toFixed(2)
          );
        }
      }
      return cloned;
    }
    return selectedSpec.spec;
  }, [selectedSpec, selectedRender?.workbench_meta, draftWbMeta, draftWbTitle, nativeDraft]);

  const melodyResolved = useMemo(() => {
    const targetSpec = liveSpecForPlayer ?? selectedSpec?.spec;
    if (targetSpec?.audio.music?.melody_ref.source === 'library') {
      const mId = targetSpec.audio.music.melody_ref.id;
      return state.melodies.find((m) => m.id === mId);
    }
    return undefined;
  }, [liveSpecForPlayer, selectedSpec, state.melodies]);

  const handleResetDraft = () => {
    if (!selectedRender || !selectedSpec) return;
    if (selectedRender.workbench_meta) {
      const m = selectedRender.workbench_meta;
      setDraftWbMeta({
        ...m,
        params: m.params && typeof m.params === 'object' ? structuredClone(m.params) : {},
      });
      setDraftWbTitle(selectedSpec.spec.publish.title);
    } else {
      setNativeDraft(makeNativeDraftFromSpec(selectedSpec.spec));
    }
    setDirty(false);
    setCreativeNotice(null);
  };

  const buildCreativeSavePayload = () => {
    if (!selectedRender || !selectedSpec) return {};
    if (selectedRender.workbench_meta && draftWbMeta) {
      return {
        title: draftWbTitle.trim() || selectedSpec.spec.publish.title,
        hookLine: draftWbMeta.hook,
        seed: draftWbMeta.seed,
        theme: draftWbMeta.theme,
        durationSec: Math.round(draftWbDuration),
        paramsPatch:
          draftWbMeta.params && typeof draftWbMeta.params === 'object'
            ? (draftWbMeta.params as Record<string, unknown>)
            : {},
      };
    }
    if (nativeDraft) {
      return {
        title: nativeDraft.title.trim() || selectedSpec.spec.publish.title,
        hookLine: nativeDraft.hookLine,
        seed: nativeDraft.seed,
        paletteFamily: nativeDraft.paletteFamily,
        motionSpeedScale: nativeDraft.motionSpeedScale,
        audioPatch: {
          melodyId: nativeDraft.melodyId,
          tempoBpm: nativeDraft.tempoBpm,
          transpose: nativeDraft.transpose,
          instrument: nativeDraft.instrument,
          reverb: nativeDraft.reverb,
        },
      };
    }
    return {};
  };

  const handleSaveCreative = async () => {
    if (!selectedRender || !selectedSpec) return;
    setSavingCreative(true);
    setCreativeNotice(null);
    try {
      const payload = buildCreativeSavePayload();
      const res = await fetch(`/api/specs/${selectedSpec.id}/creative`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setCreativeNotice({ ok: false, text: data.error ?? '保存音画调校失败' });
        return;
      }
      if (data.render?.id) {
        setSelectedRenderId(data.render.id);
      }
      setDirty(false);
      await onRefresh();
      const noveltyScore = data.render?.novelty?.score;
      const reopenedTip = data.spec?.status === 'in_review' ? '并已重新加入审核队列' : '';
      setCreativeNotice({
        ok: true,
        text: selectedRender.workbench_meta
          ? `已保存音画与节奏调校${reopenedTip}（差异度 ${noveltyScore ?? '--'}/100）。请点击下方「渲染 1080p 成片并存入生产线存储」或点「保存并重渲覆盖成片」。`
          : `已保存音画参数并重算确定性仿真${reopenedTip}（Novelty ${noveltyScore ?? '--'}/100）。`,
      });
    } catch (err) {
      setCreativeNotice({ ok: false, text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSavingCreative(false);
    }
  };

  const handleSaveAndRenderMedia = async () => {
    if (!selectedRender || !selectedSpec || !selectedRender.workbench_meta || !draftWbMeta) return;
    setSavingAndRendering(true);
    setCreativeNotice(null);
    setRenderSaveProgress({ stage: '正在保存新参数…', p: 0 });
    try {
      const payload = buildCreativeSavePayload();
      const res = await fetch(`/api/specs/${selectedSpec.id}/creative`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setCreativeNotice({ ok: false, text: data.error ?? '保存音画调校失败' });
        return;
      }
      const targetRenderId: string = data.render?.id || selectedRender.id;
      setSelectedRenderId(targetRenderId);

      const wbSpec = workbenchMetaToWorkbenchSpec(
        draftWbMeta,
        draftWbTitle.trim() || selectedSpec.spec.publish.title,
        selectedSpec.spec.publish.description,
        selectedSpec.spec.publish.tags
      );
      const scene = buildScene(wbSpec, PORTRAIT_LAYOUT);
      const theme = themeOf(wbSpec);
      const token = { cancelled: false };
      const out = await renderVideo(scene, theme, wbSpec.hook, {
        width: 1080,
        height: 1920,
        fps: 30,
        bitrate: 7e6,
        token,
        onProgress: (p, stage) => setRenderSaveProgress({ stage, p }),
      });

      setRenderSaveProgress({ stage: '覆盖写入最新 MP4 成片…', p: 0.99 });
      const upParsed = await postBinaryWithRetry<{ bytes?: number }>(
        `/api/renders/${encodeURIComponent(targetRenderId)}/upload-media?ext=${out.ext}`,
        out.blob,
        out.ext === 'webm' ? 'video/webm' : 'video/mp4',
        '写入最新成片失败'
      );
      if (!upParsed.ok) {
        setCreativeNotice({ ok: false, text: upParsed.data.error ?? '保存成功但写入成片失败' });
        await onRefresh();
        return;
      }
      setDirty(false);
      await onRefresh();
      const mb = ((upParsed.data.bytes ?? out.blob.size) / 1048576).toFixed(1);
      setCreativeNotice({
        ok: true,
        text: `已保存新参数并完成 1080p 重渲覆盖成片（${out.ext.toUpperCase()} · ${mb} MB），且已同步恢复进审核队列！`,
      });
    } catch (err) {
      setCreativeNotice({ ok: false, text: err instanceof Error ? err.message : '保存并重渲失败' });
    } finally {
      setSavingAndRendering(false);
      setRenderSaveProgress(null);
    }
  };

  const handleReopenRejectedSpec = async () => {
    if (!selectedSpec) return;
    setBusy(true);
    setCreativeNotice(null);
    try {
      const res = await fetch(`/api/specs/${encodeURIComponent(selectedSpec.id)}/reopen`, { method: 'POST' });
      const parsed = await readJsonResponse<{ spec?: { status?: string } }>(res, '恢复重审失败');
      if (!parsed.ok) {
        setCreativeNotice({ ok: false, text: parsed.data.error ?? '恢复重审失败' });
        return;
      }
      await onRefresh();
      setCreativeNotice({ ok: true, text: '已将该规格重新加入审核队列，可直接修改或前往审核放行。' });
    } catch (err) {
      setCreativeNotice({ ok: false, text: err instanceof Error ? err.message : '恢复重审请求失败' });
    } finally {
      setBusy(false);
    }
  };

  const handleRetryRender = async (renderId: string) => {
    setBusy(true);
    setRenderActionMsg(null);
    try {
      const res = await fetch(`/api/renders/${renderId}/retry`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setRenderActionMsg({ ok: false, text: data.error ?? '重新渲染失败' });
        return;
      }
      await onRefresh();
      if (data.render?.id) setSelectedRenderId(data.render.id);
      setRenderActionMsg({ ok: true, text: `已重新生成确定性仿真 (${shortCode('渲染', data.render?.id ?? renderId)})` });
    } catch (err) {
      setRenderActionMsg({ ok: false, text: err instanceof Error ? err.message : '重新渲染失败' });
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteRender = async () => {
    if (!deleteConfirm) return;
    const { id: renderId } = deleteConfirm;
    setBusy(true);
    setRenderActionMsg(null);
    try {
      const res = await fetch(`/api/renders/${renderId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        setRenderActionMsg({ ok: false, text: data.error ?? '删除渲染失败' });
      } else {
        const mb = ((data.freedBytes ?? 0) / 1048576).toFixed(1);
        setRenderActionMsg({
          ok: true,
          text: `已删除渲染记录 ${shortCode('渲染', renderId)}，清理 ${data.deletedFiles ?? 0} 个文件（释放 ${mb} MB）`,
        });
        if (selectedRenderId === renderId) setSelectedRenderId('');
        await onRefresh();
      }
      setDeleteConfirm(null);
    } catch (err) {
      setRenderActionMsg({ ok: false, text: err instanceof Error ? err.message : '删除渲染失败' });
      setDeleteConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  const handleRunVisualQa = async (renderId: string) => {
    setBusy(true);
    setQaError(null);
    try {
      const res = await fetch(`/api/renders/${renderId}/visual-qa`, { method: 'POST' });
      const parsed = await readJsonResponse(res, '视觉抽检失败');
      if (!parsed.ok) {
        setQaError(parsed.data.error ?? '视觉抽检失败');
      } else {
        await onRefresh();
      }
    } catch (err) {
      setQaError(err instanceof Error ? err.message : '视觉抽检请求失败');
    } finally {
      setBusy(false);
    }
  };

  const toggleCompRender = (id: string) => {
    setCompRenderIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleBuildCompilation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (compRenderIds.length < 2) return;
    setBusy(true);
    setCompMsg({ ok: true, text: '正在启动后台 16:9/竖屏合集拼接任务，请勿重复点击…' });
    setLastBuiltCompilationId(null);
    try {
      const parsed = await postCompilationWithPolling<{
        compilation?: { id: string; title: string; aspect?: string; duration_sec: number };
      }>(
        '/api/compilations/build',
        {
          channelId: state.channel.id,
          renderIds: compRenderIds,
          title: compTitle,
          aspect: compAspect,
        },
        {
          channelId: state.channel.id,
          fallbackError: '生成合集失败',
          onProgress: (prog) => {
            const sec = Math.floor(prog.elapsed_ms / 1000);
            setCompMsg({ ok: true, text: `${prog.phase}（已耗时 ${sec}s）` });
          },
        }
      );
      if (!parsed.ok || !parsed.data.compilation) {
        setCompMsg({ ok: false, text: sanitizeUiErrorMessage(parsed.data.error, '生成合集失败') });
      } else {
        const cmp = parsed.data.compilation;
        setLastBuiltCompilationId(cmp.id);
        setCompMsg({
          ok: true,
          text: `合集「${cmp.title}」已生成 (${cmp.aspect ?? compAspect} · ${cmp.duration_sec}s)，可立即试播、下载 MP4 或上传至 YouTube。`,
        });
        await onRefresh();
      }
    } catch (err) {
      setCompMsg({ ok: false, text: sanitizeUiErrorMessage(err, '生成合集请求失败') });
    } finally {
      setBusy(false);
    }
  };

  const handleBatchRenderUnrendered = async () => {
    const queue = unrenderedWbRenders.filter(
      (r) => r.workbench_meta && r.workbench_meta.engine !== 'sorting' && r.workbench_meta.engine !== 'plinko'
    );
    const targets = queue.length > 0 ? queue : unrenderedWbRenders;
    if (targets.length === 0) return;
    batchCancelRef.current = { cancelled: false };
    setBatchRendering(true);
    setRenderActionMsg(null);
    let doneCount = 0;
    try {
      for (let i = 0; i < targets.length; i++) {
        if (batchCancelRef.current.cancelled) break;
        const rnd = targets[i];
        const sp = state.specs.find((s) => s.id === rnd.spec_id);
        if (!sp || !rnd.workbench_meta) continue;
        const wbSpec = workbenchMetaToWorkbenchSpec(
          rnd.workbench_meta,
          sp.spec.publish.title,
          sp.spec.publish.description,
          sp.spec.publish.tags
        );
        const scene = buildScene(wbSpec, PORTRAIT_LAYOUT);
        const theme = themeOf(wbSpec);
        setBatchProgress({
          idx: i + 1,
          total: targets.length,
          title: sp.spec.publish.title,
          stage: '编码 1080p MP4',
          p: 0,
        });
        const out = await renderVideo(scene, theme, wbSpec.hook, {
          width: 1080,
          height: 1920,
          fps: 30,
          bitrate: 7e6,
          token: batchCancelRef.current,
          onProgress: (p, stage) =>
            setBatchProgress({ idx: i + 1, total: targets.length, title: sp.spec.publish.title, stage, p }),
        });
        const upParsed = await postBinaryWithRetry(
          `/api/renders/${rnd.id}/upload-media?ext=${out.ext}`,
          out.blob,
          out.ext === 'webm' ? 'video/webm' : 'video/mp4',
          `上传 ${sp.spec.publish.title} 失败`
        );
        if (!upParsed.ok) {
          throw new Error(upParsed.data.error ?? `上传 ${sp.spec.publish.title} 失败`);
        }
        doneCount++;
      }
      await onRefresh();
      setRenderActionMsg({
        ok: true,
        text: batchCancelRef.current.cancelled
          ? `已取消批量渲染，已完成保存 ${doneCount} 条成片。`
          : `已完成全部 ${doneCount} 条工坊待审视频渲染并存入生产线存储，现在可前往「已渲染成片」试播或审核放行。`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '批量渲染失败';
      if (msg !== 'cancelled') {
        setRenderActionMsg({ ok: false, text: msg });
      }
    } finally {
      setBatchRendering(false);
      setBatchProgress(null);
    }
  };

  const moveEpisodeChapter = (idx: number, dir: -1 | 1) => {
    setEpisodeChapters((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const removeEpisodeChapter = (idx: number) => {
    setEpisodeChapters((prev) => (prev.length <= 2 ? prev : prev.filter((_, i) => i !== idx)));
  };

  const rerollEpisodeChapterSeed = (idx: number) => {
    setEpisodeChapters((prev) =>
      prev.map((ch, i) =>
        i === idx
          ? {
              ...ch,
              spec: {
                ...ch.spec,
                seed: Math.floor(1000 + Math.random() * 899999),
              },
            }
          : ch
      )
    );
  };

  const setEpisodeChapterVoice = (idx: number, voice: Voice) => {
    setEpisodeChapters((prev) =>
      prev.map((ch, i) => (i === idx ? { ...ch, voiceOverride: voice } : ch))
    );
  };

  const addCandidateChapterToEpisode = (recipeId: string) => {
    const rec = catalogRecipes.find((r) => r.id === recipeId);
    if (!rec) return;
    const spec = rec.spec(Math.floor(Math.random() * 6));
    const dur = Math.round(buildScene(spec).duration);
    setEpisodeChapters((prev) => [
      ...prev,
      {
        key: `${rec.id}:${Date.now().toString(36)}:${spec.seed}`,
        recipeId: rec.id,
        spec,
        durationSec: dur,
      },
    ]);
  };

  const handleBuildNative16x9Compilation = async () => {
    const segments = episodePlan.segments;
    if (episodeChapters.length < 2 || segments.length < 2) return;
    nativeCancelRef.current = { cancelled: false };
    setNativeRendering(true);
    setCompMsg(null);
    setLastBuiltCompilationId(null);
    setNativeChapterStates(
      segments.map((seg) => ({
        id: seg.id,
        title: seg.label,
        kind: seg.kind,
        status: 'pending',
        pct: 0,
      }))
    );
    const width = nativeCompRes === '1080' ? 1920 : 1280;
    const height = nativeCompRes === '1080' ? 1080 : 720;
    const bitrate = nativeCompRes === '1080' ? 7e6 : 3.5e6;
    const uploadedSegments: Array<{
      fileName: string;
      title: string;
      spec_id: string;
      duration_sec: number;
      kind: 'intro' | 'bumper' | 'chapter' | 'outro';
      chapter_index?: number;
    }> = [];
    let currentIdx = 0;
    const totalDurationLabel = formatEpisodeTimecode(episodePlan.estimatedTotalSec);

    try {
      for (let i = 0; i < segments.length; i++) {
        currentIdx = i;
        if (nativeCancelRef.current.cancelled) break;
        const seg = segments[i];
        const th = THEMES[seg.themeIdx % THEMES.length];

        let scene;
        let hook = '';
        let chapterBadge: { index: number; total: number } | undefined;
        let segTitle = seg.label;
        let specId = seg.id;

        if (seg.kind === 'intro') {
          scene = buildEpisodeIntroScene({
            title: nativeCompTitle || activeThemePreset.defaultTitle,
            subtitle: activeThemePreset.subtitleEn,
            theme: th,
            totalDurationLabel,
            chapters: episodeChapters.map((c, idx) => ({
              index: idx + 1,
              title: c.spec.title,
              engineLabel: WORKBENCH_ENGINE_LABELS[c.spec.engine] ?? c.spec.engine,
              durationSec: c.durationSec,
            })),
          });
          segTitle = 'Episode Opening & Roadmap';
          specId = 'episode-intro';
        } else if (seg.kind === 'bumper') {
          const chItem = seg.chapterItem;
          scene = buildChapterBumperScene({
            chapterIndex: seg.chapterIndex,
            totalChapters: seg.totalChapters,
            title: chItem.spec.title,
            hook: chItem.spec.hook,
            engineLabel: WORKBENCH_ENGINE_LABELS[chItem.spec.engine] ?? chItem.spec.engine,
            theme: th,
          });
          segTitle = chItem.spec.title;
          specId = chItem.recipeId;
        } else if (seg.kind === 'outro') {
          scene = buildEpisodeOutroScene({
            title: nativeCompTitle || activeThemePreset.defaultTitle,
            chaptersCount: episodeChapters.length,
            totalDurationLabel,
            theme: th,
          });
          segTitle = 'Outro & Next Episode';
          specId = 'episode-outro';
        } else {
          const chItem = seg.chapterItem;
          scene = buildScene(chItem.spec, LANDSCAPE_LAYOUT);
          hook = chItem.spec.hook;
          chapterBadge = { index: seg.chapterIndex, total: seg.totalChapters };
          segTitle = chItem.spec.title;
          specId = chItem.recipeId;
        }

        setNativeChapterStates((prev) =>
          prev.map((row, idx) => (idx === i ? { ...row, status: 'rendering', pct: 0 } : row))
        );
        setNativeProgress({
          idx: i + 1,
          total: segments.length,
          title: seg.label,
          stage: `正在编码 16:9 片段 ${i + 1}/${segments.length}`,
          p: 0,
        });

        const out = await renderVideo(scene, th, hook, {
          width,
          height,
          fps: 30,
          bitrate,
          chapter: chapterBadge,
          token: nativeCancelRef.current,
          onProgress: (p, stage) => {
            setNativeProgress({ idx: i + 1, total: segments.length, title: seg.label, stage, p });
            setNativeChapterStates((prev) =>
              prev.map((row, idx) => (idx === i ? { ...row, status: 'rendering', pct: Math.round(p * 100) } : row))
            );
          },
        });

        setNativeChapterStates((prev) =>
          prev.map((row, idx) => (idx === i ? { ...row, status: 'uploading', pct: 99 } : row))
        );
        setNativeProgress({
          idx: i + 1,
          total: segments.length,
          title: seg.label,
          stage: `正在上传切片 (${(out.blob.size / 1048576).toFixed(1)} MB)…`,
          p: 0.99,
        });

        const segTotalMb = (out.blob.size / 1048576).toFixed(1);
        const upParsed = await postBinaryWithRetry<{ fileName: string; durationSec?: number | null; hasVideo?: boolean }>(
          `/api/compilations/chapters?ext=${out.ext}`,
          out.blob,
          out.ext === 'webm' ? 'video/webm' : 'video/mp4',
          `上传片段 ${seg.label} 失败`,
          {
            onProgress: (up) => {
              if (up.totalChunks <= 1) return;
              const doneMb = (up.uploadedBytes / 1048576).toFixed(1);
              setNativeProgress({
                idx: i + 1,
                total: segments.length,
                title: seg.label,
                stage: `正在上传分片 ${up.chunkIndex}/${up.totalChunks} (${doneMb} / ${segTotalMb} MB)…`,
                p: 0.99,
              });
            },
          }
        );
        if (!upParsed.ok || !upParsed.data.fileName) {
          throw new Error(upParsed.data.error ?? `上传片段 ${seg.label} 失败`);
        }
        if (upParsed.data.hasVideo === false) {
          throw new Error(`片段 ${seg.label} 缺少有效视频画面，请刷新后重试。`);
        }

        uploadedSegments.push({
          fileName: upParsed.data.fileName,
          title: segTitle,
          spec_id: specId,
          duration_sec:
            typeof upParsed.data.durationSec === 'number' && upParsed.data.durationSec > 0
              ? upParsed.data.durationSec
              : seg.durationSec,
          kind: seg.kind,
          chapter_index: 'chapterIndex' in seg ? seg.chapterIndex : undefined,
        });
        setNativeChapterStates((prev) =>
          prev.map((row, idx) => (idx === i ? { ...row, status: 'done', pct: 100 } : row))
        );
      }

      if (nativeCancelRef.current.cancelled || uploadedSegments.length < 2) {
        setCompMsg({ ok: false, text: '16:9 原生横版节目合成已取消。' });
        return;
      }

      setNativeProgress({
        idx: segments.length,
        total: segments.length,
        title: nativeCompTitle,
        stage: '已提交后台 ffmpeg 异步拼接队列（含序幕/转场/尾声平滑叠化）…',
        p: 0.99,
      });

      const buildParsed = await postCompilationWithPolling<{
        compilation?: { id: string; title: string; chapters: unknown[]; duration_sec: number };
      }>(
        '/api/compilations/build-from-chapters',
        {
          channelId: state.channel.id,
          title: nativeCompTitle,
          resolution: nativeCompRes,
          chapters: uploadedSegments,
        },
        {
          channelId: state.channel.id,
          fallbackError: '拼接 16:9 长片失败',
          onProgress: (prog) => {
            const sec = Math.floor(prog.elapsed_ms / 1000);
            setNativeProgress({
              idx: segments.length,
              total: segments.length,
              title: nativeCompTitle,
              stage: `${prog.phase}（已等待 ${sec}s）`,
              p: 0.99,
            });
          },
        }
      );

      if (!buildParsed.ok || !buildParsed.data.compilation) {
        throw new Error(buildParsed.data.error ?? '拼接 16:9 长片失败');
      }
      const builtComp = buildParsed.data.compilation;
      setLastBuiltCompilationId(builtComp.id);
      setCompMsg({
        ok: true,
        text: `16:9 完整节目「${builtComp.title}」(${episodeChapters.length} 章 · ${builtComp.duration_sec}s) 已合成完毕！含片头目录、章节转场与片尾导流卡，可试播或传 YouTube。`,
      });
      await onRefresh();
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '原生 16:9 节目合成失败';
      if (rawMsg !== 'cancelled') {
        setNativeChapterStates((prev) =>
          prev.map((row, idx) => (idx === currentIdx && row.status !== 'done' ? { ...row, status: 'error' } : row))
        );
        setCompMsg({ ok: false, text: sanitizeUiErrorMessage(err, '原生 16:9 节目合成失败') });
      }
    } finally {
      setNativeRendering(false);
      setNativeProgress(null);
    }
  };

  const handlePublishCompilationYoutube = async (compId: string) => {
    const existing = state.compilations.find((c) => c.id === compId);
    if (existing?.yt_video_id) {
      setCompMsg({
        ok: true,
        text: `该合集已上传至 YouTube (ID: ${existing.yt_video_id})，已自动锁定防重，不会重复上传。`,
      });
      return;
    }
    setPublishingCompId(compId);
    setCompMsg({ ok: true, text: '正在启动后台上传合集至 YouTube，请勿重复点击…' });
    try {
      const parsed = await postUploadWithPolling<{
        compilation?: { yt_video_id?: string; privacy?: string; thumbnail_uploaded?: boolean };
        quotaCharged?: number;
        alreadyExisted?: boolean;
        thumbnailUploaded?: boolean;
        thumbnailWarning?: string;
      }>(
        `/api/compilations/${compId}/publish-youtube`,
        { action: 'publish_now' },
        {
          targetKey: `comp:${compId}`,
          fallbackError: '上传 YouTube 失败',
          onProgress: (prog) => {
            const sec = Math.floor(prog.elapsed_ms / 1000);
            setCompMsg({ ok: true, text: `${prog.phase}（已耗时 ${sec}s）` });
          },
        }
      );
      if (!parsed.ok) {
        setCompMsg({ ok: false, text: parsed.data.error ?? '上传 YouTube 失败' });
      } else {
        const thumbNote = parsed.data.thumbnailUploaded
          ? '，自定义 1280×720 封面已同步上传'
          : parsed.data.thumbnailWarning
            ? `（${parsed.data.thumbnailWarning}）`
            : '';
        setCompMsg({
          ok: true,
          text: parsed.data.alreadyExisted
            ? `防重拦截：该长视频已存在于 YouTube (ID: ${parsed.data.compilation?.yt_video_id})，未重复上传与扣费。`
            : `长视频已上传至 YouTube (ID: ${parsed.data.compilation?.yt_video_id} · 状态 ${parsed.data.compilation?.privacy})，消耗配额 ${parsed.data.quotaCharged ?? 0} 单位${thumbNote}，已同步至「排期与配额」与首页「今日待办」。`,
        });
        await onRefresh();
      }
    } catch (err) {
      setCompMsg({ ok: false, text: err instanceof Error ? err.message : '上传请求失败' });
    } finally {
      setPublishingCompId(null);
    }
  };

  const handleCopyChapters = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCompId(id);
      setTimeout(() => setCopiedCompId(null), 1500);
    } catch {
      // ignore in headless
    }
  };

  return (
    <div className="space-y-5">
      {/* Studio Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap max-w-full items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setStudioTab('queue')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              studioTab === 'queue' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            确定性渲染与音画调校 ({state.renders.length})
          </button>
          <button
            type="button"
            onClick={() => setStudioTab('compilations')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              studioTab === 'compilations' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            16:9 长视频合集工坊 ({state.compilations.length})
          </button>
          <button
            type="button"
            data-testid="studio-tab-media"
            onClick={() => setStudioTab('media')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              studioTab === 'media' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            已渲染成片 ({renderedMediaCount})
          </button>
        </div>

        <div className="font-mono text-xs text-slate-500 tabular-nums">
          待出片 {unrenderedWbRenders.length} 条 · 已合成合集 {state.compilations.length} 条 · 成片库 {renderedMediaCount} 条
        </div>
      </div>

      {studioTab === 'queue' && (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Render Queue */}
        <div ref={batchSectionRef} className="space-y-4 lg:col-span-5">
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">确定性渲染队列 ({filteredRenders.length})</h2>
              {unrenderedWbRenders.length > 0 && (
                batchRendering ? (
                  <button
                    type="button"
                    onClick={() => {
                      batchCancelRef.current.cancelled = true;
                    }}
                    className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100 whitespace-nowrap shrink-0"
                  >
                    取消批量渲染
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="batch-render-unrendered-btn"
                    disabled={busy || nativeRendering}
                    onClick={() => void handleBatchRenderUnrendered()}
                    className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3 w-3" />
                    一键渲染待出片成片 ({unrenderedWbRenders.length}条)
                  </button>
                )
              )}
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-1 rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[11px]">
              {[
                { id: 'all', label: `全部 (${state.renders.length})` },
                { id: 'unrendered', label: `待渲染 (${unrenderedWbRenders.length})` },
                { id: 'ready', label: `成片已存 (${state.renders.length - unrenderedWbRenders.length})` },
              ].map((flt) => (
                <button
                  key={flt.id}
                  type="button"
                  onClick={() => {
                    setQueueFilter(flt.id as typeof queueFilter);
                    setQueuePage(1);
                  }}
                  className={`rounded px-2.5 py-1 font-medium transition-colors whitespace-nowrap shrink-0 ${
                    queueFilter === flt.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {flt.label}
                </button>
              ))}
            </div>
            <input
              type="search"
              value={queueSearch}
              onChange={(e) => {
                setQueueSearch(e.target.value);
                setQueuePage(1);
              }}
              placeholder="搜索标题、渲染·2BB0 / 规格·053E 或编号…"
              aria-label="搜索渲染队列"
              className="mt-2 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
            <p className="mt-2 text-xs text-slate-500">
              相同 Spec + 种子 + 模板版本输出完全一致的仿真哈希与音画事件；右侧支持随时微调节奏/曲目/音色。
            </p>
            {batchProgress && (
              <div className="mt-2.5 rounded border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900 space-y-1">
                <div className="flex items-center justify-between font-mono">
                  <span className="truncate font-semibold">
                    [{batchProgress.idx}/{batchProgress.total}] {batchProgress.title}
                  </span>
                  <span>{Math.round(batchProgress.p * 100)}%</span>
                </div>
                <div className="text-[11px] text-sky-700">{batchProgress.stage}</div>
              </div>
            )}
            {renderActionMsg && (
              <div
                className={`mt-3 rounded border px-3 py-2 text-xs font-medium ${
                  renderActionMsg.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
                }`}
              >
                {renderActionMsg.text}
              </div>
            )}
            <div className="mt-3 divide-y divide-slate-100">
              {pagedRenders.items.map((rnd) => {
                const spec = state.specs.find((s) => s.id === rnd.spec_id);
                const isSelected = selectedRender?.id === rnd.id;
                const stage = spec ? describeSpecPublishStage(spec, state.videos, state.remote_videos) : null;
                return (
                  <div
                    key={rnd.id}
                    className={`flex items-center justify-between gap-3 py-3 px-2 rounded-md transition-colors ${
                      isSelected ? 'bg-slate-100' : 'hover:bg-slate-50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedRenderId(rnd.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                        <span
                          title={rnd.id}
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700"
                        >
                          {shortCode('渲染', rnd.id)}
                        </span>
                        {spec && (
                          <span
                            title={spec.id}
                            className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-600"
                          >
                            {shortCode('规格', spec.id)}
                          </span>
                        )}
                        {stage && (
                          <span
                            title={stage.detail}
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${stage.toneClass}`}
                          >
                            {stage.label}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-sm font-medium text-slate-900">
                        {spec?.spec.publish.title ?? rnd.spec_id}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                        {rnd.workbench_meta ? `工坊:${rnd.workbench_meta.engine}` : rnd.worker} · 差异度 {rnd.novelty.score}/100
                        {rnd.ended_at ? ` · ${formatUtc8DateTime(rnd.ended_at)}` : ''}
                        {rnd.workbench_meta && (
                          <span className={rnd.media_ready ? ' text-emerald-700' : ' text-amber-700'}>
                            {' · '}
                            {rnd.media_ready
                              ? `成片已存 (${((rnd.media_bytes ?? 0) / 1048576).toFixed(1)}M)`
                              : '待渲染成片'}
                          </span>
                        )}
                      </div>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        title={
                          rnd.novelty.violations.length > 0
                            ? rnd.novelty.violations.map((v) => `[${v.rule}] ${v.message}`).join('\n')
                            : rnd.novelty.verdict !== 'pass'
                              ? `差异度评分偏低 (${rnd.novelty.score}/100)：视觉距离 ${rnd.novelty.similarity.visual_phash_distance}，旋律相似 ${Math.round(rnd.novelty.similarity.melody_similarity * 100)}%，标题相似 ${Math.round(rnd.novelty.similarity.text_jaccard * 100)}%`
                              : undefined
                        }
                        className={`text-xs font-medium ${
                          rnd.novelty.verdict === 'block' || !rnd.qa_passed
                            ? 'text-rose-700'
                            : rnd.novelty.verdict === 'warn'
                              ? 'text-amber-700 cursor-help'
                              : 'text-emerald-700'
                        }`}
                      >
                        {rnd.novelty.verdict === 'block'
                          ? '已阻断'
                          : !rnd.qa_passed
                            ? 'QA 未过'
                            : rnd.novelty.verdict === 'warn'
                              ? '告警通过'
                              : '全部通过'}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRetryRender(rnd.id)}
                        aria-label={`重新渲染 ${rnd.id}`}
                        className="rounded border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          setDeleteConfirm({
                            id: rnd.id,
                            title: spec?.spec.publish.title ?? rnd.spec_id,
                          })
                        }
                        aria-label={`删除渲染 ${rnd.id}`}
                        title="删除渲染记录与磁盘文件"
                        className="rounded border border-rose-200 bg-white p-1.5 text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
              {filteredRenders.length === 0 && (
                <div className="py-8 text-center text-xs text-slate-500">
                  {state.renders.length === 0
                    ? '暂无渲染记录，请先在创意库选择一条 Spec 点击「渲染」。'
                    : '当前筛选下无渲染记录，可切换到「全部」查看。'}
                </div>
              )}
            </div>
            <PaginationBar
              page={pagedRenders.page}
              pageSize={QUEUE_PAGE_SIZE}
              totalItems={pagedRenders.totalItems}
              onPageChange={setQueuePage}
              compact
            />
          </div>

          {/* QA & Novelty Diagnostics */}
          {selectedRender && (
            <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">自动 QA 与差异度评分</h3>
                <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                  Novelty {selectedRender.novelty.score}/100
                </span>
              </div>

              <div className="space-y-1.5">
                {selectedRender.qa_checks.map((chk) => (
                  <div key={chk.name} className="flex items-center justify-between text-xs py-1 border-b border-slate-100 last:border-0">
                    <div className="flex items-center gap-1.5 text-slate-700">
                      {chk.passed ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                      )}
                      <span>{chk.name}</span>
                    </div>
                    <span className="font-mono text-slate-500 tabular-nums">{chk.actual}</span>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-2 border-t border-slate-200 pt-3 text-[11px]">
                <div className="rounded bg-slate-50 px-2.5 py-1.5">
                  <div className="text-slate-500">视觉距离</div>
                  <div
                    className={`font-mono font-semibold tabular-nums ${
                      selectedRender.novelty.similarity.visual_phash_distance < 20
                        ? 'text-amber-700'
                        : 'text-slate-900'
                    }`}
                  >
                    {selectedRender.novelty.similarity.visual_phash_distance}
                    {selectedRender.novelty.similarity.visual_phash_distance < 20 ? ' (偏近)' : ''}
                  </div>
                </div>
                <div className="rounded bg-slate-50 px-2.5 py-1.5">
                  <div className="text-slate-500">旋律相似</div>
                  <div
                    className={`font-mono font-semibold tabular-nums ${
                      selectedRender.novelty.similarity.melody_similarity >= 0.9
                        ? 'text-amber-700'
                        : 'text-slate-900'
                    }`}
                  >
                    {Math.round(selectedRender.novelty.similarity.melody_similarity * 100)}%
                  </div>
                </div>
                <div className="rounded bg-slate-50 px-2.5 py-1.5">
                  <div className="text-slate-500">标题相似</div>
                  <div
                    className={`font-mono font-semibold tabular-nums ${
                      selectedRender.novelty.similarity.text_jaccard >= 0.5
                        ? 'text-amber-700'
                        : 'text-slate-900'
                    }`}
                  >
                    {Math.round(selectedRender.novelty.similarity.text_jaccard * 100)}%
                  </div>
                </div>
              </div>

              {selectedRender.novelty.violations.length > 0 ? (
                <div className="space-y-1.5 border-t border-slate-200 pt-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    差异度守卫命中规则 ({selectedRender.novelty.verdict})
                  </div>
                  {selectedRender.novelty.violations.map((v, idx) => (
                    <div key={idx} className="text-xs text-slate-600">
                      <span className="font-mono font-medium text-slate-800">[{v.rule}]</span> {v.message}
                    </div>
                  ))}
                </div>
              ) : selectedRender.novelty.verdict !== 'pass' ? (
                <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  未触发硬性违规，但与近期已排期/已发布视频过于相似（评分低于 75 分）
                  {selectedRender.novelty.similarity.visual_phash_distance < 20 ? '：建议更换机制/舞台/规则。' : '：建议更换曲目或标题。'}
                </div>
              ) : null}

              <div className="space-y-2 border-t border-slate-200 pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">T2 视觉 AI 安全区抽检</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleRunVisualQa(selectedRender.id)}
                    className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50"
                  >
                    运行视觉抽检
                  </button>
                </div>
                {qaError && <div className="text-xs text-rose-700">{qaError}</div>}
                {selectedRender.visual_qa && (
                  <div className="rounded bg-slate-50 p-2.5 text-xs text-slate-700 space-y-1">
                    <div className="font-mono font-medium text-slate-900">
                      {selectedRender.visual_qa.passed ? '通过' : '发现风险'} · 遮挡风险: {selectedRender.visual_qa.occlusion_risk}
                    </div>
                    <div>{selectedRender.visual_qa.summary}</div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right: 9:16 Deterministic Preview + Live Creative Tuner + MP4 Download */}
        <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7">
          {selectedRender && selectedSpec && liveSpecForPlayer ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5 mb-1">
                    <span
                      title={selectedRender.id}
                      className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700"
                    >
                      {shortCode('渲染', selectedRender.id)}
                    </span>
                    <span
                      title={selectedSpec.id}
                      className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-600"
                    >
                      {shortCode('规格', selectedSpec.id)}
                    </span>
                    {(() => {
                      const stage = describeSpecPublishStage(selectedSpec, state.videos, state.remote_videos);
                      return (
                        <span
                          title={stage.detail}
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${stage.toneClass}`}
                        >
                          {stage.label}
                        </span>
                      );
                    })()}
                  </div>
                  <h2 className="text-base font-semibold text-slate-900">{liveSpecForPlayer.publish.title}</h2>
                  <div className="mt-1 font-mono text-xs text-slate-500">
                    {mechanicLabel(selectedSpec.spec.axes.mechanic)} · {arenaLabel(selectedSpec.spec.axes.arena)} · 种子 {liveSpecForPlayer.scene.seed} ·
                    校验 {selectedRender.file_sha256.slice(0, 12)}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTunerOpen((v) => !v)}
                    aria-expanded={tunerOpen}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                      tunerOpen
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    {tunerOpen ? '收起音画调校' : '调速/换曲/换音色'}
                  </button>
                  <a
                    href={`/api/renders/${selectedRender.id}/mp4?v=${encodeURIComponent(
                      selectedRender.media_uploaded_at ?? selectedSpec.updated_at ?? ''
                    )}`}
                    className={`inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 ${
                      selectedRender.workbench_meta && !selectedRender.media_ready ? 'opacity-60' : ''
                    }`}
                    title={
                      selectedRender.workbench_meta && !selectedRender.media_ready
                        ? '请先点击播放器下方的「渲染 1080p 成片并存入生产线存储」'
                        : '下载已存入生产线存储的 MP4'
                    }
                  >
                    <Download className="h-3.5 w-3.5" />
                    {selectedRender.workbench_meta && !selectedRender.media_ready ? '待渲染成片' : '导出 1080p MP4'}
                  </a>
                  <button
                    type="button"
                    onClick={() => onNavigate('review', `spec:${selectedSpec.id}`)}
                    className="rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    前往审核队列
                  </button>
                </div>
              </div>

              {/* Rejected / QA Failed Recovery Banner */}
              {(selectedSpec.status === 'rejected' || selectedSpec.status === 'qa_failed') && (
                <div
                  data-testid="rejected-spec-recovery-banner"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
                >
                  <span className="min-w-0 flex-1">
                    该规格当前状态为「{selectedSpec.status === 'rejected' ? '已驳回' : 'QA 未通过'}」，因此在审核队列不可见。修改下方参数保存或直接恢复即可重新进入审核，并支持一键重渲覆盖旧成片。
                  </span>
                  <button
                    type="button"
                    disabled={busy || savingCreative || savingAndRendering}
                    onClick={() => void handleReopenRejectedSpec()}
                    className="rounded border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    恢复进入审核队列
                  </button>
                </div>
              )}

              {/* Inline Live Creative & Music Tuner */}
              {tunerOpen && (
                <div className="space-y-2.5">
                  {selectedRender.workbench_meta && draftWbMeta ? (
                    <CreativeAudioTuner
                      mode="workbench"
                      engine={draftWbMeta.engine}
                      params={
                        draftWbMeta.params && typeof draftWbMeta.params === 'object'
                          ? (draftWbMeta.params as Record<string, unknown>)
                          : {}
                      }
                      theme={draftWbMeta.theme}
                      seed={draftWbMeta.seed}
                      durationSec={draftWbDuration}
                      audioEndSec={draftWbSceneInfo.audioEndSec}
                      hookLine={draftWbMeta.hook}
                      title={draftWbTitle}
                      onChangeParams={(patch) => {
                        setDraftWbMeta((prev) =>
                          prev
                            ? {
                                ...prev,
                                params: {
                                  ...(prev.params && typeof prev.params === 'object'
                                    ? (prev.params as Record<string, unknown>)
                                    : {}),
                                  ...patch,
                                },
                              }
                            : prev
                        );
                        setDirty(true);
                        setCreativeNotice(null);
                      }}
                      onChangeTheme={(nextTheme) => {
                        setDraftWbMeta((prev) => (prev ? { ...prev, theme: nextTheme } : prev));
                        setDirty(true);
                        setCreativeNotice(null);
                      }}
                      onChangeSeed={(nextSeed) => {
                        setDraftWbMeta((prev) => (prev ? { ...prev, seed: nextSeed } : prev));
                        setDirty(true);
                        setCreativeNotice(null);
                      }}
                      onChangeHookLine={(val) => {
                        setDraftWbMeta((prev) => (prev ? { ...prev, hook: val } : prev));
                        setDirty(true);
                        setCreativeNotice(null);
                      }}
                      onChangeTitle={(val) => {
                        setDraftWbTitle(val);
                        setDirty(true);
                        setCreativeNotice(null);
                      }}
                    />
                  ) : nativeDraft ? (
                    <CreativeAudioTuner
                      mode="native"
                      melodies={state.melodies}
                      melodyId={nativeDraft.melodyId}
                      tempoBpm={nativeDraft.tempoBpm}
                      motionSpeedScale={nativeDraft.motionSpeedScale}
                      instrument={nativeDraft.instrument}
                      transpose={nativeDraft.transpose}
                      reverb={nativeDraft.reverb}
                      paletteFamily={nativeDraft.paletteFamily}
                      seed={nativeDraft.seed}
                      hookLine={nativeDraft.hookLine}
                      title={nativeDraft.title}
                      durationSec={selectedSpec.spec.format.duration_sec}
                      onChangeNative={(patch) => {
                        setNativeDraft((prev) => (prev ? { ...prev, ...patch } : prev));
                        setDirty(true);
                        setCreativeNotice(null);
                      }}
                    />
                  ) : null}

                  {(dirty || creativeNotice || renderSaveProgress || (selectedRender.workbench_meta && !selectedRender.media_ready)) && (
                    <div
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
                        dirty
                          ? 'border-amber-200 bg-amber-50 text-amber-900'
                          : renderSaveProgress
                            ? 'border-sky-200 bg-sky-50 text-sky-900'
                            : creativeNotice?.ok
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : creativeNotice
                                ? 'border-rose-200 bg-rose-50 text-rose-800'
                                : 'border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        {renderSaveProgress
                          ? `${renderSaveProgress.stage} (${Math.round(renderSaveProgress.p * 100)}%)`
                          : dirty
                            ? selectedRender.workbench_meta && selectedRender.media_ready
                              ? '正在试听未保存改动：点右侧「保存并重渲覆盖成片」可直接更新参数并重渲 MP4。'
                              : '正在实时试听未保存改动：可直接点下方「播放预览」试听，或保存后直接重渲成片。'
                            : creativeNotice?.text ?? '已保存新参数，请点击右侧按钮重新渲染 1080p 成片。'}
                      </span>

                      {(dirty || (selectedRender.workbench_meta && !selectedRender.media_ready)) && !renderSaveProgress && (
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {dirty && (
                            <>
                              <button
                                type="button"
                                disabled={savingCreative || savingAndRendering}
                                onClick={handleResetDraft}
                                className="inline-flex items-center gap-1 rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                              >
                                <RotateCcw className="h-3 w-3" />
                                还原
                              </button>
                              <button
                                type="button"
                                disabled={savingCreative || savingAndRendering}
                                onClick={() => void handleSaveCreative()}
                                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                              >
                                <Save className="h-3 w-3" />
                                {savingCreative ? '保存中…' : '仅保存参数'}
                              </button>
                            </>
                          )}
                          {selectedRender.workbench_meta && (
                            <button
                              type="button"
                              disabled={savingCreative || savingAndRendering}
                              onClick={() => void handleSaveAndRenderMedia()}
                              className="inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1 font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                            >
                              <Film className="h-3 w-3" />
                              {selectedRender.media_ready ? '保存并重渲覆盖成片' : '保存并立即渲染成片'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <SimulationPlayer
                spec={liveSpecForPlayer}
                melody={melodyResolved}
                renderId={selectedRender?.id ?? null}
                renderCompleted={selectedRender?.status === 'completed'}
                workbenchMeta={selectedRender?.workbench_meta ? draftWbMeta : null}
                mediaReady={Boolean(selectedRender?.media_ready) && !dirty}
                mediaUploadedAt={selectedRender?.media_uploaded_at ?? selectedRender?.ended_at ?? null}
                storageHint={
                  state.storage_config.driver === 'local'
                    ? `${state.storage_config.local_dir}/renders`
                    : `${state.storage_config.driver} 远端存储`
                }
                onMediaUploaded={onRefresh}
              />
            </div>
          ) : (
            <div className="py-24 text-center text-sm text-slate-500">请选择左侧一条渲染任务以预览物理音频仿真。</div>
          )}
        </div>
      </div>
      )}

      {/* Phase 4 Long-Form YPP Compilation Builder (Mode A: Native 16:9 + Mode B: Existing Renders) */}
      {studioTab === 'compilations' && (
      <div ref={compSectionRef} className="rounded-lg border border-slate-200 bg-white p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <MonitorPlay className="h-4 w-4 text-slate-700" />
              16:9 原生横版长视频工坊（单主题连续进化 + 自定义封面）
            </div>
            <p className="mt-1 text-xs text-slate-500">
              专为高完播与高点击率重做：单镜头连续递进 4 个阶段，自动生成 1280×720 封面 JPG 并在上传 YouTube 时一并提交。
            </p>
          </div>
        </div>

        <LongformStudioPanel
          channelId={state.channel.id}
          disabled={batchRendering || busy}
          onRenderingChange={setNativeRendering}
          onBuilt={async (info) => {
            setLastBuiltCompilationId(info.id);
            setCompMsg({
              ok: true,
              text: `16:9 连续长片「${info.title}」(${info.durationSec}s${info.hasThumbnail ? ' · 含 1280×720 自定义封面' : ''}) 已就绪！可试播、下载或直接上传至 YouTube。`,
            });
            await onRefresh();
          }}
          onError={(msg) => setCompMsg({ ok: false, text: msg })}
        />

        {serverStitchStatus && !nativeRendering && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
            <div className="flex items-center gap-2">
              <Clock className="h-3.5 w-3.5 text-sky-700 shrink-0" />
              <span>
                检测到后台仍有 16:9 长视频任务正在执行：{serverStitchStatus.phase}
              </span>
            </div>
            <span className="font-mono text-[11px] font-semibold tabular-nums">
              已耗时 {serverStitchStatus.elapsedSec}s
            </span>
          </div>
        )}

        {/* Legacy Multi-Clip Stitchers tucked cleanly inside collapsible disclosure */}
        <details className="rounded-lg border border-slate-200 bg-slate-50/40">
          <summary className="cursor-pointer select-none px-4 py-2.5 text-xs font-medium text-slate-600 hover:text-slate-900">
            旧版工具：多片段拼接（不推荐作为主力长视频，仅作备用）
          </summary>
          <div className="space-y-4 border-t border-slate-200 p-4">
        {/* Mode A: Native 16:9 Widescreen Episode Production Studio */}
        <div
          data-testid="native-16x9-compilation-builder"
          className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-semibold text-white">
                模式 A · 完整节目制作
              </span>
              <span className="text-xs font-semibold text-slate-900">
                16:9 长片整期编排（统一视觉基调 + 片头目录卡 + 章节导视转场 + 片尾 YouTube 导流卡）
              </span>
            </div>
            <span className="font-mono text-xs text-slate-600 tabular-nums">
              {episodeChapters.length} 章 ({episodePlan.segments.length} 片段) · 预计 {formatEpisodeTimecode(episodePlan.estimatedTotalSec)} ({episodePlan.estimatedTotalSec}s)
            </span>
          </div>

          <div className="rounded-md border border-slate-200 bg-white p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800">1. 选择节目主题与叙事连贯模式</span>
              <span className="text-[11px] text-slate-500">
                告别短片硬拼 · 从开场目录到片尾订阅一体成片
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {COMPILATION_THEME_PRESETS.map((preset) => {
                const active = preset.id === nativeCompTheme;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={nativeRendering || batchRendering}
                    onClick={() => {
                      setNativeCompTheme(preset.id);
                      setEpisodeThemeIdx(EPISODE_DEFAULT_THEME_IDX[preset.id] ?? 4);
                      if (!nativeTitleCustom) {
                        setNativeCompTitle(preset.defaultTitle);
                      }
                    }}
                    className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {preset.labelZh}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-slate-600 leading-relaxed">{activeThemePreset.summaryZh}</p>

            {/* Packaging Continuity & Structure Controls */}
            <div className="grid grid-cols-1 gap-2.5 border-t border-slate-100 pt-2.5 sm:grid-cols-12">
              <div className="sm:col-span-5 space-y-1">
                <span className="block text-[11px] font-medium text-slate-700">画面视觉连贯性（消除黑白跳切感）</span>
                <div className="flex flex-wrap gap-1">
                  {[
                    { id: 'unified_dark', label: '统一影院暗色 (推荐)' },
                    { id: 'unified_light', label: '统一纸感浅色' },
                    { id: 'recipe_mix', label: '保留各题原配色' },
                  ].map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      disabled={nativeRendering}
                      onClick={() => setEpisodeContinuity(mode.id as EpisodeContinuityMode)}
                      className={`rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                        episodeContinuity === mode.id
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>

              {episodeContinuity !== 'recipe_mix' && (
                <div className="sm:col-span-3 space-y-1">
                  <label htmlFor="episode-theme-select" className="block text-[11px] font-medium text-slate-700">
                    整期主色调画风
                  </label>
                  <select
                    id="episode-theme-select"
                    value={episodePlan.episodeThemeIdx}
                    disabled={nativeRendering}
                    onChange={(e) => {
                      const nextIdx = Number(e.target.value);
                      setEpisodeThemeIdx(nextIdx);
                      setEpisodeContinuity(THEMES[nextIdx]?.isLight ? 'unified_light' : 'unified_dark');
                    }}
                    className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900"
                  >
                    {THEMES.map((th, idx) => (
                      <option key={th.name} value={idx}>
                        {th.labelZh} ({th.isLight ? '浅色' : '深色'})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className={`${episodeContinuity !== 'recipe_mix' ? 'sm:col-span-4' : 'sm:col-span-7'} space-y-1`}>
                <span className="block text-[11px] font-medium text-slate-700">长片包装结构</span>
                <div className="flex flex-wrap gap-2 pt-0.5 text-[11px] text-slate-700">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={includeIntro}
                      disabled={nativeRendering}
                      onChange={(e) => setIncludeIntro(e.target.checked)}
                      className="h-3.5 w-3.5 accent-slate-900"
                    />
                    <span>片头序幕目录 (3.6s)</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={includeBumpers}
                      disabled={nativeRendering}
                      onChange={(e) => setIncludeBumpers(e.target.checked)}
                      className="h-3.5 w-3.5 accent-slate-900"
                    />
                    <span>章节导视转场 (2.3s)</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={includeOutro}
                      disabled={nativeRendering}
                      onChange={(e) => setIncludeOutro(e.target.checked)}
                      className="h-3.5 w-3.5 accent-slate-900"
                    />
                    <span>片尾 YT 导流卡 (4s)</span>
                  </label>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <label className="sm:col-span-6 block text-xs">
              <span className="font-medium text-slate-700">16:9 长视频标题</span>
              <input
                type="text"
                value={nativeCompTitle}
                onChange={(e) => {
                  setNativeCompTitle(e.target.value);
                  setNativeTitleCustom(true);
                }}
                className="mt-1 w-full rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              />
            </label>
            <label className="sm:col-span-3 block text-xs">
              <span className="font-medium text-slate-700">初始章节数量</span>
              <select
                aria-label="合集章节数量"
                value={nativeCompCount}
                onChange={(e) => setNativeCompCount(Number(e.target.value) as 6 | 8 | 10)}
                className="mt-1 w-full rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                <option value={6}>6 章 (~2.8 分钟)</option>
                <option value={8}>8 章 (~3.8 分钟)</option>
                <option value={10}>10 章 (~4.7 分钟)</option>
              </select>
            </label>
            <label className="sm:col-span-3 block text-xs">
              <span className="font-medium text-slate-700">横屏分辨率</span>
              <select
                aria-label="横屏合集分辨率"
                value={nativeCompRes}
                onChange={(e) => setNativeCompRes(e.target.value as '720' | '1080')}
                className="mt-1 w-full rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                <option value="1080">1920×1080 (1080p 旗舰全高清)</option>
                <option value="720">1280×720 (720p 快速合成)</option>
              </select>
            </label>
          </div>

          {/* Interactive 16:9 Episode Preview Monitor + Sequence Timeline */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Left 7 cols: 16:9 Live Preview Monitor */}
            <div className="lg:col-span-7">
              {activePreviewBuilt && (
                <div
                  data-testid="native-16x9-preview-monitor"
                  className="rounded-lg border border-slate-200 bg-white p-3 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1 flex items-center gap-2">
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white shrink-0">
                        16:9 监视器
                      </span>
                      <span className="min-w-0 truncate text-xs font-semibold text-slate-900">
                        {activePreviewBuilt.label}
                      </span>
                      <span className="hidden xl:inline shrink-0 font-mono text-[11px] text-slate-500">
                        ({activePreviewBuilt.meta})
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        aria-label="上一片段"
                        onClick={() => {
                          const next =
                            episodePlan.segments[
                              (activePreviewSegIdx - 1 + episodePlan.segments.length) % episodePlan.segments.length
                            ];
                          if (next) setPreviewSegId(next.id);
                        }}
                        className="rounded border border-slate-200 bg-white p-1 text-slate-700 hover:bg-slate-50"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        data-testid="native-16x9-preview-play-btn"
                        onClick={() => setPreviewPlaying((v) => !v)}
                        className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800"
                      >
                        {previewPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                        {previewPlaying ? '暂停' : '试播片段'}
                      </button>
                      <button
                        type="button"
                        aria-label={previewSound ? '静音' : '开启声音'}
                        onClick={() => setPreviewSound((s) => !s)}
                        className="rounded border border-slate-200 bg-white p-1 text-slate-700 hover:bg-slate-50"
                      >
                        {previewSound ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        aria-label="下一片段"
                        onClick={() => {
                          const next = episodePlan.segments[(activePreviewSegIdx + 1) % episodePlan.segments.length];
                          if (next) setPreviewSegId(next.id);
                        }}
                        className="rounded border border-slate-200 bg-white p-1 text-slate-700 hover:bg-slate-50"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="overflow-hidden rounded-md border border-slate-200 bg-slate-950">
                    <canvas
                      ref={nativePreviewCanvasRef}
                      data-testid="native-16x9-preview-canvas"
                      width={960}
                      height={540}
                      className="aspect-video w-full block"
                    />
                  </div>

                  <div className="flex items-center gap-3 text-[11px] text-slate-600">
                    <span className="font-mono tabular-nums shrink-0">
                      {previewPlaying
                        ? '实时播放中'
                        : `${Math.min(previewTime, activePreviewBuilt.scene.duration).toFixed(1)}s / ${activePreviewBuilt.scene.duration.toFixed(1)}s`}
                    </span>
                    <input
                      type="range"
                      aria-label="拖动片段预览进度"
                      min={0.1}
                      max={Math.max(0.8, Number((activePreviewBuilt.scene.duration - 0.1).toFixed(1)))}
                      step={0.1}
                      value={Math.min(previewTime, Math.max(0.2, activePreviewBuilt.scene.duration - 0.1))}
                      onChange={(e) => {
                        setPreviewPlaying(false);
                        setPreviewTime(Number(e.target.value));
                      }}
                      className="h-1.5 flex-1 accent-slate-900 cursor-pointer"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Right 5 cols: Editable Episode Sequence & Chapter Curation */}
            <div className="lg:col-span-5 flex flex-col rounded-lg border border-slate-200 bg-white p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900">
                  节目编排时间线 ({episodeChapters.length} 章)
                </span>
                <select
                  aria-label="追加章节到节目单"
                  value=""
                  disabled={nativeRendering}
                  onChange={(e) => {
                    if (e.target.value) addCandidateChapterToEpisode(e.target.value);
                  }}
                  className="max-w-[165px] rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700"
                >
                  <option value="">+ 追加章节…</option>
                  {catalogRecipes.slice(0, 36).map((rec) => {
                    const s = rec.spec(0);
                    return (
                      <option key={rec.id} value={rec.id}>
                        [{s.engine}] {s.title.slice(0, 28)}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="max-h-[385px] overflow-y-auto space-y-1.5 pr-1">
                {includeIntro && (
                  <button
                    type="button"
                    onClick={() => setPreviewSegId('intro')}
                    className={`flex w-full items-center justify-between rounded border px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                      activePreviewSeg?.id === 'intro'
                        ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900'
                        : 'border-slate-200 bg-slate-50/50 hover:bg-slate-50'
                    }`}
                  >
                    <span className="font-mono text-[10px] font-semibold text-sky-700">00:00 · 序幕</span>
                    <span className="truncate flex-1 mx-2 font-medium text-slate-800">片头主题卡与全章索引目录</span>
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums">3.6s</span>
                  </button>
                )}

                {episodeChapters.map((ch, idx) => {
                  const marker = episodePlan.chapterMarkers.find((m) => m.index === idx + 1);
                  const bumperId = `bumper:${ch.key}`;
                  const chapId = `chapter:${ch.key}`;
                  const isPreviewChap = activePreviewSeg?.id === chapId;
                  const isPreviewBump = activePreviewSeg?.id === bumperId;
                  const segState = nativeRendering
                    ? nativeChapterStates.find((s) => s.id === chapId)
                    : undefined;
                  const activeVoice =
                    ch.voiceOverride ??
                    (typeof (ch.spec.params as { voice?: string })?.voice === 'string'
                      ? (ch.spec.params as { voice: string }).voice
                      : 'marimba');

                  return (
                    <div
                      key={ch.key}
                      className={`rounded border p-2 text-[11px] space-y-1.5 transition-colors ${
                        isPreviewChap || isPreviewBump
                          ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => setPreviewSegId(chapId)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-500 tabular-nums">
                            <span className="font-semibold text-slate-900">
                              {marker?.timecode ?? '--:--'}
                            </span>
                            <span>· #{idx + 1}</span>
                            <span>· {ch.spec.engine}</span>
                            <span>· {ch.durationSec}s</span>
                          </div>
                          <div className="truncate font-medium text-slate-800" title={ch.spec.title}>
                            {ch.spec.title}
                          </div>
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          {includeBumpers && (idx > 0 || !includeIntro) && (
                            <button
                              type="button"
                              onClick={() => setPreviewSegId(bumperId)}
                              title="预览此章转场导视卡"
                              className={`rounded border px-1.5 py-0.5 text-[10px] ${
                                isPreviewBump
                                  ? 'border-slate-900 bg-slate-900 text-white'
                                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              导视
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label="上移章节"
                            disabled={idx === 0 || nativeRendering}
                            onClick={() => moveEpisodeChapter(idx, -1)}
                            className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-35"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label="下移章节"
                            disabled={idx === episodeChapters.length - 1 || nativeRendering}
                            onClick={() => moveEpisodeChapter(idx, 1)}
                            className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-35"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label="移除章节"
                            disabled={episodeChapters.length <= 2 || nativeRendering}
                            onClick={() => removeEpisodeChapter(idx)}
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-35"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-1.5 pt-0.5">
                        <select
                          aria-label={`第 ${idx + 1} 章音色`}
                          value={activeVoice}
                          disabled={nativeRendering}
                          onChange={(e) => setEpisodeChapterVoice(idx, e.target.value as Voice)}
                          className="min-w-0 flex-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-700"
                        >
                          {VOICE_OPTIONS.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.labelZh}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={nativeRendering}
                          onClick={() => rerollEpisodeChapterSeed(idx)}
                          title="重掷此章随机物理种子"
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-600 hover:bg-slate-100"
                        >
                          <Shuffle className="h-2.5 w-2.5" />
                          #{ch.spec.seed % 10000}
                        </button>
                        {segState && (
                          <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] text-sky-700">
                            {segState.status === 'done'
                              ? '已完成'
                              : segState.status === 'uploading'
                                ? '上传中'
                                : segState.status === 'rendering'
                                  ? `${segState.pct}%`
                                  : segState.status === 'error'
                                    ? '失败'
                                    : '排队'}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}

                {includeOutro && (
                  <button
                    type="button"
                    onClick={() => setPreviewSegId('outro')}
                    className={`flex w-full items-center justify-between rounded border px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                      activePreviewSeg?.id === 'outro'
                        ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900'
                        : 'border-slate-200 bg-slate-50/50 hover:bg-slate-50'
                    }`}
                  >
                    <span className="font-mono text-[10px] font-semibold text-emerald-700">片尾卡</span>
                    <span className="truncate flex-1 mx-2 font-medium text-slate-800">YouTube 结束画面双框导流与订阅卡</span>
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums">4.0s</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {nativeProgress && (
            <div className="rounded border border-sky-200 bg-sky-50 px-3 py-2.5 text-xs text-sky-900 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
                <span className="truncate font-semibold">
                  片段 [{nativeProgress.idx}/{nativeProgress.total}] {nativeProgress.title}
                </span>
                <span className="tabular-nums shrink-0">
                  {Math.round(nativeProgress.p * 100)}% · 已耗时 {nativeElapsedSec}s
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-sky-200">
                <div
                  className="h-full bg-slate-900 transition-all"
                  style={{
                    width: `${Math.round(((nativeProgress.idx - 1 + nativeProgress.p) / Math.max(1, nativeProgress.total)) * 100)}%`,
                  }}
                />
              </div>
              <div className="text-[11px] text-sky-700">{nativeProgress.stage}</div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              disabled={nativeRendering || batchRendering}
              onClick={() => setNativeExcludeOffset((n) => (n + 1) % 6)}
              className="inline-flex items-center gap-1.5 rounded border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              换一组高留存章节
            </button>

            <div className="flex items-center gap-2">
              {nativeRendering && (
                <button
                  type="button"
                  onClick={() => {
                    nativeCancelRef.current.cancelled = true;
                  }}
                  className="rounded border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
                >
                  取消合成
                </button>
              )}
              <button
                type="button"
                data-testid="build-native-16x9-comp-btn"
                disabled={nativeRendering || batchRendering || busy || episodeChapters.length < 2}
                onClick={() => void handleBuildNative16x9Compilation()}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Film className="h-3.5 w-3.5" />
                {nativeRendering
                  ? '正在渲染并拼接 16:9 完整节目…'
                  : `一键渲染并合成 ${episodeChapters.length} 章 16:9 完整长片`}
              </button>
            </div>
          </div>
        </div>

        {/* Mode B: Stitch existing renders */}
        <form onSubmit={handleBuildCompilation} className="grid grid-cols-1 gap-4 border-t border-slate-200 pt-4 lg:grid-cols-12">
          <div className="lg:col-span-7 space-y-2">
            <div className="text-xs font-medium text-slate-700">
              模式 B · 从已有成片拼接 ({compRenderIds.length} 已选)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {pagedModeBRenders.items.map((rnd) => {
                const sp = state.specs.find((s) => s.id === rnd.spec_id);
                const checked = compRenderIds.includes(rnd.id);
                const needsWbRender = Boolean(rnd.workbench_meta && !rnd.media_ready);
                return (
                  <label
                    key={rnd.id}
                    className={`flex items-center gap-2 rounded border p-2 text-xs ${
                      needsWbRender ? 'cursor-not-allowed opacity-60 border-slate-200 bg-slate-50' : 'cursor-pointer'
                    } ${checked ? 'border-slate-900 bg-slate-50' : 'border-slate-200'}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={needsWbRender}
                      onChange={() => toggleCompRender(rnd.id)}
                      className="h-3.5 w-3.5 rounded border-slate-300"
                    />
                    <span className="truncate font-medium text-slate-800">{sp?.spec.publish.title ?? rnd.spec_id}</span>
                    <span className="ml-auto font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                      {needsWbRender ? '待出片' : `${sp?.spec.format.duration_sec ?? 24}s`}
                    </span>
                  </label>
                );
              })}
            </div>
            <PaginationBar
              page={pagedModeBRenders.page}
              pageSize={MODE_B_PAGE_SIZE}
              totalItems={pagedModeBRenders.totalItems}
              onPageChange={setModeBPage}
              compact
            />
          </div>

          <div className="lg:col-span-5 flex flex-col justify-between gap-3">
            <div className="space-y-2">
              <div>
                <label htmlFor="comp-title" className="block text-xs font-medium text-slate-700">
                  合集标题
                </label>
                <input
                  id="comp-title"
                  type="text"
                  required
                  value={compTitle}
                  onChange={(e) => setCompTitle(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label htmlFor="comp-aspect" className="block text-xs font-medium text-slate-700">
                  输出画幅
                </label>
                <select
                  id="comp-aspect"
                  value={compAspect}
                  onChange={(e) => setCompAspect(e.target.value as '16:9' | '9:16')}
                  className="mt-1 w-full rounded border border-slate-200 px-3 py-1.5 text-xs"
                >
                  <option value="16:9">16:9 横版长片（模糊背景居中自适应 + 叠化转场，满足 Gate A）</option>
                  <option value="9:16">9:16 竖屏合集</option>
                </select>
              </div>
            </div>
            <button
              type="submit"
              disabled={busy || nativeRendering || compRenderIds.length < 2}
              className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busy ? '正在合成长视频...' : `拼接 ${compRenderIds.length} 条成片为 ${compAspect} 合集`}
            </button>
          </div>
        </form>
          </div>
        </details>

        {compMsg && (
          <div
            data-testid="compilation-status-banner"
            className={`flex flex-wrap items-start justify-between gap-2 rounded border px-3 py-2 text-xs font-medium ${
              compMsg.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            <div className="min-w-0 flex-1 max-h-32 overflow-y-auto break-words whitespace-pre-line">
              {compMsg.text}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {compMsg.ok && lastBuiltCompilationId && (
                <>
                  <button
                    type="button"
                    onClick={() => setStudioTab('media')}
                    className="rounded border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                  >
                    去「已渲染成片」试播 ↗
                  </button>
                  <a
                    href={`/api/compilations/${lastBuiltCompilationId}/mp4`}
                    className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800 whitespace-nowrap"
                  >
                    <Download className="h-3 w-3" />
                    下载 MP4
                  </a>
                </>
              )}
              <button
                type="button"
                aria-label="关闭合成提示"
                onClick={() => setCompMsg(null)}
                className="rounded p-0.5 text-current opacity-70 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {state.compilations.length > 0 && (
          <div className="border-t border-slate-200 pt-3 space-y-2">
            <div className="divide-y divide-slate-100">
              {pagedCompilations.items.map((cmp) => {
                const isCompLocked = Boolean(cmp.yt_video_id);
                const isCompPublishing = publishingCompId === cmp.id;
                const fileReady = cmp.file_ready !== false;
                return (
                <div key={cmp.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                  {cmp.has_thumbnail && (
                    <img
                      src={`/api/compilations/${encodeURIComponent(cmp.id)}/thumbnail?v=${encodeURIComponent(cmp.created_at)}`}
                      alt={`${cmp.title} cover`}
                      className="h-14 w-24 shrink-0 rounded border border-slate-200 object-cover bg-slate-950"
                      loading="lazy"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        title={cmp.id}
                        className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700"
                      >
                        {shortCode('合集', cmp.id)}
                      </span>
                      <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800">
                        {cmp.aspect ?? '16:9'}
                      </span>
                      <span className="font-medium text-slate-900">
                        {cmp.title} ({cmp.chapters.length} 阶段 · {cmp.duration_sec}s)
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                          fileReady
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : 'border-amber-200 bg-amber-50 text-amber-700'
                        }`}
                      >
                        {fileReady ? `MP4 ${formatMediaBytes(cmp.file_bytes)}` : '文件待重合成'}
                      </span>
                      {cmp.has_thumbnail && (
                        <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                          {cmp.thumbnail_uploaded ? '封面已传 YT' : '封面已就绪'}
                        </span>
                      )}
                      {cmp.yt_video_id && (
                        <a
                          href={`https://studio.youtube.com/video/${cmp.yt_video_id}/edit`}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-800 hover:underline"
                        >
                          YT 已传 ({cmp.privacy ?? 'public'}) · {cmp.yt_video_id}
                        </a>
                      )}
                      <span className="font-mono text-[11px] text-slate-400">
                        {formatUtc8DateTime(cmp.created_at)}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-500 truncate">
                      {cmp.chapters.map((c) => `${c.timecode} ${c.title}`).join(' | ')}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setStudioTab('media')}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Play className="h-3 w-3" />
                      成片库试播
                    </button>
                    {cmp.has_thumbnail && (
                      <a
                        href={`/api/compilations/${cmp.id}/thumbnail`}
                        download={`${cmp.id}-thumbnail.jpg`}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Download className="h-3 w-3" />
                        封面 JPG
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCopyChapters(cmp.id, cmp.description_text)}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Copy className="h-3 w-3" />
                      {copiedCompId === cmp.id ? '已复制章节' : '复制章节描述'}
                    </button>
                    <a
                      href={`/api/compilations/${cmp.id}/mp4`}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      下载 MP4
                    </a>
                    {isCompLocked ? (
                      <span className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 whitespace-nowrap">
                        已传 YT · 防重锁定
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={publishingCompId !== null || !state.channel.oauth_connected || !fileReady}
                        onClick={() => void handlePublishCompilationYoutube(cmp.id)}
                        title={
                          !state.channel.oauth_connected
                            ? '请先在「频道与设置」完成 YouTube OAuth 授权'
                            : !fileReady
                              ? '合集 MP4 文件未就绪'
                              : '后台异步上传 16:9 长视频合集至当前授权频道（自动防止重复上传）'
                        }
                        className="inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        <UploadCloud className="h-3.5 w-3.5" />
                        {isCompPublishing ? '后台上传中…' : '上传至 YouTube'}
                      </button>
                    )}
                  </div>
                </div>
                );
              })}
            </div>
            <PaginationBar
              page={pagedCompilations.page}
              pageSize={COMP_PAGE_SIZE}
              totalItems={pagedCompilations.totalItems}
              onPageChange={setCompListPage}
            />
          </div>
        )}
      </div>
      )}

      {studioTab === 'media' && (
        <RenderedMediaGallery
          state={state}
          onNavigate={onNavigate}
          onPublishCompilation={handlePublishCompilationYoutube}
          publishingCompId={publishingCompId}
          pageSize={6}
        />
      )}

      {deleteConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="studio-delete-dialog-title"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div>
              <h3 id="studio-delete-dialog-title" className="text-sm font-semibold text-slate-900">
                确认删除渲染记录？
              </h3>
              <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                将删除「<span className="font-medium text-slate-900">{deleteConfirm.title}</span>」对应的渲染记录（
                <span className="font-mono">{shortCode('渲染', deleteConfirm.id)}</span>
                ）及磁盘上的 MP4 与缓存文件；创意库里的 Spec 本身保留。
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setDeleteConfirm(null)}
                className="rounded border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void confirmDeleteRender()}
                className="rounded bg-rose-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {busy ? '删除中…' : '确认删除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
