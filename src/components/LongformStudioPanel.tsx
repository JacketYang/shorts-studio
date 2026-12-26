import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Film,
  Image as ImageIcon,
  Pause,
  Play,
  Sparkles,
} from 'lucide-react';
import {
  LONGFORM_FORMATS,
  type LongformDurationSec,
  type LongformFormatId,
  buildContinuousActScene,
  buildContinuousFullScene,
  buildLongformDescription,
  buildLongformPlan,
  buildLongformTags,
  formatLongformTimecode,
  renderLongformThumbnail,
} from '../workbench/longform-episodes';
import { renderVideo } from '../workbench/engine/render';
import { drawFrame } from '../workbench/engine/frame';
import { LANDSCAPE_LAYOUT, type Voice } from '../workbench/engine/types';
import { THEMES } from '../workbench/engine/util';
import {
  postBinaryWithRetry,
  postCompilationWithPolling,
  sanitizeUiErrorMessage,
} from '../lib/api-fetch';

interface LongformStudioPanelProps {
  channelId: string;
  disabled?: boolean;
  onBuilt: (info: { id: string; title: string; durationSec: number; hasThumbnail: boolean }) => Promise<void> | void;
  onError: (msg: string) => void;
  onRenderingChange?: (rendering: boolean) => void;
}

const VOICE_OPTIONS: Array<{ id: Voice; labelZh: string }> = [
  { id: 'kalimba', labelZh: '拇指琴 (Kalimba)' },
  { id: 'celesta', labelZh: '钢片琴 (Celesta)' },
  { id: 'marimba', labelZh: '马林巴 (Marimba)' },
  { id: 'rhodes', labelZh: '电钢琴 (Rhodes)' },
  { id: 'bell', labelZh: '水晶钟 (Bell)' },
  { id: 'pluck', labelZh: '拨弦 (Pluck)' },
];

export const LongformStudioPanel: React.FC<LongformStudioPanelProps> = ({
  channelId,
  disabled = false,
  onBuilt,
  onError,
  onRenderingChange,
}) => {
  const [formatId, setFormatId] = useState<LongformFormatId>('pendulum-evolution');
  const [durationSec, setDurationSec] = useState<LongformDurationSec>(180);
  const [resolution, setResolution] = useState<'1080' | '720'>('1080');
  const [themeIdx, setThemeIdx] = useState<number>(LONGFORM_FORMATS[0].defaultThemeIdx);
  const [voice, setVoice] = useState<Voice>(LONGFORM_FORMATS[0].recommendedVoice as Voice);
  const [title, setTitle] = useState<string>(LONGFORM_FORMATS[0].defaultTitle);
  const [thumbHook, setThumbHook] = useState<string>(LONGFORM_FORMATS[0].thumbHook);
  const [thumbFreezeSec, setThumbFreezeSec] = useState<number>(Math.round(180 * 0.84));

  const [previewTime, setPreviewTime] = useState<number>(12);
  const [playing, setPlaying] = useState<boolean>(false);

  const [rendering, setRendering] = useState<boolean>(false);
  const [progress, setProgress] = useState<{
    actIdx: number;
    totalActs: number;
    label: string;
    stage: string;
    pct: number;
    elapsedSec: number;
  } | null>(null);
  const cancelRef = useRef<{ cancelled: boolean }>({ cancelled: false });

  const monitorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const thumbCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const plan = useMemo(
    () =>
      buildLongformPlan({
        formatId,
        totalDurationSec: durationSec,
        themeIdx,
        voice,
        title,
        thumbHook,
      }),
    [formatId, durationSec, themeIdx, voice, title, thumbHook]
  );

  const theme = THEMES[((themeIdx % THEMES.length) + THEMES.length) % THEMES.length];

  const fullScene = useMemo(() => buildContinuousFullScene(plan, theme), [plan, theme]);

  // Keep freeze frame valid when duration changes
  useEffect(() => {
    setThumbFreezeSec((prev) => Math.min(Math.max(2, prev), durationSec - 2));
    setPreviewTime((prev) => Math.min(Math.max(0.5, prev), durationSec - 0.5));
  }, [durationSec]);

  // Draw live 16:9 monitor frame
  useEffect(() => {
    const canvas = monitorCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(canvas.width / LANDSCAPE_LAYOUT.w, 0, 0, canvas.height / LANDSCAPE_LAYOUT.h, 0, 0);
    drawFrame(ctx, fullScene, theme, '', previewTime, LANDSCAPE_LAYOUT);
    ctx.restore();
  }, [fullScene, theme, previewTime]);

  // Real-time preview playback loop (capped cleanly to 24Hz to stay smooth on CPU)
  useEffect(() => {
    if (!playing || rendering) return;
    let raf = 0;
    let lastTs = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      setPreviewTime((prev) => {
        const next = prev + dt;
        return next >= durationSec - 0.1 ? 0 : next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, rendering, durationSec]);

  // Draw live 1280x720 custom thumbnail preview
  useEffect(() => {
    const canvas = thumbCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    renderLongformThumbnail(ctx, plan, theme, {
      freezeTimeSec: thumbFreezeSec,
      hookText: thumbHook,
      subText: plan.meta.thumbSub,
    });
  }, [plan, theme, thumbFreezeSec, thumbHook]);

  const handleSelectFormat = (nextId: LongformFormatId) => {
    const meta = LONGFORM_FORMATS.find((f) => f.id === nextId);
    if (!meta) return;
    setPlaying(false);
    setFormatId(nextId);
    setThemeIdx(meta.defaultThemeIdx);
    setVoice(meta.recommendedVoice as Voice);
    setTitle(meta.defaultTitle);
    setThumbHook(meta.thumbHook);
    setThumbFreezeSec(Math.round(durationSec * 0.84));
    setPreviewTime(Math.round(durationSec * 0.08));
  };

  const handleDownloadThumbnail = () => {
    const canvas = thumbCanvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${formatId}-thumbnail-1280x720.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleRenderLongform = async () => {
    if (rendering || disabled) return;
    setPlaying(false);
    cancelRef.current = { cancelled: false };
    setRendering(true);
    onRenderingChange?.(true);
    const startedAt = Date.now();
    const elapsed = () => Math.floor((Date.now() - startedAt) / 1000);

    try {
      // Capture crisp 1280x720 JPG thumbnail BEFORE rendering starts
      let thumbnailDataUrl: string | undefined;
      if (thumbCanvasRef.current) {
        try {
          thumbnailDataUrl = thumbCanvasRef.current.toDataURL('image/jpeg', 0.9);
        } catch {
          thumbnailDataUrl = undefined;
        }
      }

      const width = resolution === '1080' ? 1920 : 1280;
      const height = resolution === '1080' ? 1080 : 720;
      const bitrate = resolution === '1080' ? 6e6 : 3e6;

      const uploadedActs: Array<{
        fileName: string;
        title: string;
        spec_id: string;
        duration_sec: number;
        kind: 'chapter';
        chapter_index: number;
      }> = [];

      for (let i = 0; i < plan.acts.length; i++) {
        if (cancelRef.current.cancelled) {
          throw new Error('cancelled');
        }
        const act = plan.acts[i];
        const actScene = buildContinuousActScene(plan, i, theme, { includeAudio: true });
        setProgress({
          actIdx: i + 1,
          totalActs: plan.acts.length,
          label: act.label,
          stage: `正在编码连续阶段 ${i + 1}/${plan.acts.length}…`,
          pct: 0,
          elapsedSec: elapsed(),
        });

        const out = await renderVideo(actScene, theme, '', {
          width,
          height,
          fps: 30,
          bitrate,
          token: cancelRef.current,
          onProgress: (p, stage) => {
            setProgress({
              actIdx: i + 1,
              totalActs: plan.acts.length,
              label: act.label,
              stage,
              pct: Math.round(p * 100),
              elapsedSec: elapsed(),
            });
          },
        });

        const totalMb = (out.blob.size / 1048576).toFixed(1);
        setProgress({
          actIdx: i + 1,
          totalActs: plan.acts.length,
          label: act.label,
          stage: `正在分片上传阶段切片 (${totalMb} MB)…`,
          pct: 99,
          elapsedSec: elapsed(),
        });

        const upParsed = await postBinaryWithRetry<{
          fileName: string;
          durationSec?: number | null;
          hasVideo?: boolean;
        }>(
          `/api/compilations/chapters?ext=${out.ext}`,
          out.blob,
          out.ext === 'webm' ? 'video/webm' : 'video/mp4',
          `上传阶段 ${i + 1} 失败`,
          {
            shouldCancel: () => cancelRef.current.cancelled,
            onProgress: (up) => {
              const doneMb = (up.uploadedBytes / 1048576).toFixed(1);
              setProgress({
                actIdx: i + 1,
                totalActs: plan.acts.length,
                label: act.label,
                stage:
                  up.totalChunks > 1
                    ? `正在上传分片 ${up.chunkIndex}/${up.totalChunks} (${doneMb} / ${totalMb} MB)…`
                    : `正在上传阶段切片 (${totalMb} MB)…`,
                pct: 99,
                elapsedSec: elapsed(),
              });
            },
          }
        );
        if (!upParsed.ok || !upParsed.data.fileName) {
          throw new Error(upParsed.data.error ?? `上传阶段 ${i + 1} 失败`);
        }
        if (upParsed.data.hasVideo === false) {
          throw new Error(`阶段 ${i + 1} 缺少有效视频画面，请刷新后重试。`);
        }

        uploadedActs.push({
          fileName: upParsed.data.fileName,
          title: act.label,
          spec_id: `${plan.formatId}-act-${i + 1}`,
          duration_sec:
            typeof upParsed.data.durationSec === 'number' && upParsed.data.durationSec > 0
              ? upParsed.data.durationSec
              : act.durationSec,
          kind: 'chapter',
          chapter_index: i + 1,
        });
      }

      if (cancelRef.current.cancelled) throw new Error('cancelled');

      setProgress({
        actIdx: plan.acts.length,
        totalActs: plan.acts.length,
        label: plan.title,
        stage: '正在后台无损拼接 4 个连续阶段并写入自定义封面…',
        pct: 99,
        elapsedSec: elapsed(),
      });

      const description = buildLongformDescription(plan);
      const tags = buildLongformTags(plan.formatId);

      const buildParsed = await postCompilationWithPolling<{
        compilation?: { id: string; title: string; duration_sec: number; has_thumbnail?: boolean };
      }>(
        '/api/compilations/build-from-chapters',
        {
          channelId,
          title: plan.title,
          description,
          tags,
          formatId: plan.formatId,
          thumbnailDataUrl,
          noCrossfade: true,
          resolution,
          chapters: uploadedActs,
        },
        {
          channelId,
          fallbackError: '合成 16:9 连续长片失败',
          onProgress: (prog) => {
            setProgress({
              actIdx: plan.acts.length,
              totalActs: plan.acts.length,
              label: plan.title,
              stage: `${prog.phase}（已等待 ${Math.floor(prog.elapsed_ms / 1000)}s）`,
              pct: 99,
              elapsedSec: elapsed(),
            });
          },
        }
      );

      if (!buildParsed.ok || !buildParsed.data.compilation) {
        throw new Error(buildParsed.data.error ?? '合成 16:9 连续长片失败');
      }

      const cmp = buildParsed.data.compilation;
      await onBuilt({
        id: cmp.id,
        title: cmp.title,
        durationSec: cmp.duration_sec,
        hasThumbnail: Boolean(cmp.has_thumbnail),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成 16:9 连续长片失败';
      if (msg !== 'cancelled') {
        onError(sanitizeUiErrorMessage(err, '生成 16:9 连续长片失败'));
      }
    } finally {
      setRendering(false);
      setProgress(null);
      onRenderingChange?.(false);
    }
  };

  const activeActIdx = Math.min(
    plan.acts.length - 1,
    Math.floor(previewTime / Math.max(0.1, durationSec / plan.acts.length))
  );

  return (
    <div
      data-testid="longform-continuous-studio"
      className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-3"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-semibold text-white">
              主力模式 · 单主题连续长片
            </span>
            <h3 className="text-sm font-semibold text-slate-900">
              16:9 递进进化长视频 + 1280×720 自定义封面
            </h3>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            告别“硬拼几条无关短片 + PPT 字卡”：第 0 秒直接进动态画面，全程同一套物理舞台分 4 阶段平滑升级，上传时自动附带定制标签与高对比封面。
          </p>
        </div>
        <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums shrink-0">
          {formatLongformTimecode(durationSec)} · 4 阶递进 · 零切片字卡
        </span>
      </div>

      {/* Format Picker */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {LONGFORM_FORMATS.map((fmt) => {
          const active = fmt.id === formatId;
          return (
            <button
              key={fmt.id}
              type="button"
              disabled={rendering}
              data-testid={`longform-format-${fmt.id}`}
              onClick={() => handleSelectFormat(fmt.id)}
              className={`rounded-md border px-2.5 py-2 text-left transition-colors ${
                active
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300'
              }`}
            >
              <div className="text-xs font-semibold leading-snug">{fmt.labelZh}</div>
              <div
                className={`mt-0.5 text-[11px] leading-snug line-clamp-2 ${
                  active ? 'text-slate-300' : 'text-slate-500'
                }`}
              >
                {fmt.summaryZh}
              </div>
            </button>
          );
        })}
      </div>

      {/* Main Split: Monitor (7) + Thumbnail & Config (5) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left 7: Continuous 16:9 Live Preview */}
        <div className="lg:col-span-7 space-y-3">
          <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex items-center gap-2">
                <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white shrink-0">
                  16:9 实时预览
                </span>
                <span className="truncate text-xs font-semibold text-slate-900">
                  {plan.acts[activeActIdx]?.label}
                </span>
              </div>
              <button
                type="button"
                data-testid="longform-preview-play-btn"
                onClick={() => setPlaying((p) => !p)}
                disabled={rendering}
                className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                {playing ? '暂停' : '试播画面'}
              </button>
            </div>

            <div className="overflow-hidden rounded-md border border-slate-200 bg-slate-950">
              <canvas
                ref={monitorCanvasRef}
                data-testid="longform-preview-canvas"
                width={960}
                height={540}
                className="aspect-video w-full block"
              />
            </div>

            <div className="flex items-center gap-3 text-[11px] text-slate-600">
              <span className="font-mono tabular-nums shrink-0">
                {formatLongformTimecode(previewTime)} / {formatLongformTimecode(durationSec)}
              </span>
              <input
                type="range"
                aria-label="拖动长视频预览进度"
                min={0.1}
                max={durationSec - 0.1}
                step={0.5}
                value={previewTime}
                onChange={(e) => {
                  setPlaying(false);
                  setPreviewTime(Number(e.target.value));
                }}
                className="h-1.5 flex-1 accent-slate-900 cursor-pointer"
              />
            </div>
          </div>

          {/* 4-Stage Escalation Roadmap */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {plan.acts.map((act) => {
              const isCur = act.index === activeActIdx;
              return (
                <button
                  key={act.index}
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    setPreviewTime(act.startSec + Math.min(8, act.durationSec * 0.25));
                  }}
                  className={`rounded-md border p-2.5 text-left transition-colors ${
                    isCur
                      ? 'border-slate-900 bg-white ring-1 ring-slate-900'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-[10px] text-slate-500">
                    <span className="font-semibold text-slate-900">{formatLongformTimecode(act.startSec)}</span>
                    <span>第 {act.index + 1} 阶</span>
                  </div>
                  <div className="mt-1 text-xs font-semibold text-slate-900 truncate">
                    {act.paramLabel}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right 5: Live 1280x720 Custom Thumbnail + Metadata Controls */}
        <div className="lg:col-span-5 flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-3.5">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <ImageIcon className="h-3.5 w-3.5 text-slate-700" />
                自定义封面 (1280×720)
              </div>
              <button
                type="button"
                data-testid="longform-download-thumb-btn"
                onClick={handleDownloadThumbnail}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3 w-3" />
                下载 JPG
              </button>
            </div>
            <div className="overflow-hidden rounded-md border border-slate-200 bg-slate-950">
              <canvas
                ref={thumbCanvasRef}
                data-testid="longform-thumbnail-canvas"
                width={1280}
                height={720}
                className="aspect-video w-full block"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="block text-[11px]">
                <span className="font-medium text-slate-700">封面主字（最多 2 行，英文）</span>
                <textarea
                  rows={2}
                  value={thumbHook}
                  disabled={rendering}
                  onChange={(e) => setThumbHook(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-200 px-2 py-1 font-mono text-[11px] text-slate-900 resize-none"
                />
              </label>
              <label className="block text-[11px]">
                <span className="font-medium text-slate-700">
                  封面抽帧时刻 ({formatLongformTimecode(thumbFreezeSec)})
                </span>
                <input
                  type="range"
                  min={2}
                  max={durationSec - 2}
                  step={1}
                  value={thumbFreezeSec}
                  disabled={rendering}
                  onChange={(e) => setThumbFreezeSec(Number(e.target.value))}
                  className="mt-3 h-1.5 w-full accent-slate-900 cursor-pointer"
                />
                <span className="mt-1 block text-[10px] text-slate-500">
                  建议选第 4 阶几何最对称的高潮帧
                </span>
              </label>
            </div>
          </div>

          <div className="border-t border-slate-100 pt-2 space-y-2">
            <div className="text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="longform-yt-title" className="font-medium text-slate-700">
                  YouTube 英文标题
                </label>
                <button
                  type="button"
                  disabled={rendering}
                  onClick={() => {
                    const opts = plan.meta.titleOptions;
                    const idx = opts.indexOf(title);
                    setTitle(opts[(idx + 1) % opts.length]);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900"
                >
                  <Sparkles className="h-3 w-3" />
                  换个高点击标题
                </button>
              </div>
              <input
                id="longform-yt-title"
                type="text"
                value={title}
                disabled={rendering}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="block text-[11px]">
                <span className="font-medium text-slate-700">总时长</span>
                <select
                  aria-label="长视频总时长"
                  value={durationSec}
                  disabled={rendering}
                  onChange={(e) => setDurationSec(Number(e.target.value) as LongformDurationSec)}
                  className="mt-1 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900"
                >
                  <option value={150}>2 分 30 秒 (快速验证)</option>
                  <option value={180}>3 分钟 (推荐主力)</option>
                  <option value={240}>4 分钟 (深度沉浸)</option>
                </select>
              </label>

              <label className="block text-[11px]">
                <span className="font-medium text-slate-700">分辨率</span>
                <select
                  aria-label="长视频分辨率"
                  value={resolution}
                  disabled={rendering}
                  onChange={(e) => setResolution(e.target.value as '1080' | '720')}
                  className="mt-1 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900"
                >
                  <option value="1080">1920×1080 (推荐)</option>
                  <option value="720">1280×720 (极速)</option>
                </select>
              </label>

              <label className="block text-[11px]">
                <span className="font-medium text-slate-700">整期画风</span>
                <select
                  aria-label="长视频画风"
                  value={themeIdx}
                  disabled={rendering}
                  onChange={(e) => setThemeIdx(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900"
                >
                  {THEMES.map((th, idx) => (
                    <option key={th.name} value={idx}>
                      {th.labelZh} ({th.isLight ? '浅色' : '深色'})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-[11px]">
                <span className="font-medium text-slate-700">主音色</span>
                <select
                  aria-label="长视频音色"
                  value={voice}
                  disabled={rendering}
                  onChange={(e) => setVoice(e.target.value as Voice)}
                  className="mt-1 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900"
                >
                  {VOICE_OPTIONS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.labelZh}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {progress && (
            <div className="rounded border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] text-sky-900 space-y-1">
              <div className="flex items-center justify-between font-mono font-semibold">
                <span className="truncate">
                  阶段 [{progress.actIdx}/{progress.totalActs}] {progress.label}
                </span>
                <span className="tabular-nums shrink-0">
                  {progress.pct}% · {progress.elapsedSec}s
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-sky-200">
                <div
                  className="h-full bg-slate-900 transition-all"
                  style={{
                    width: `${Math.round(((progress.actIdx - 1 + progress.pct / 100) / progress.totalActs) * 100)}%`,
                  }}
                />
              </div>
              <div className="text-sky-700 truncate">{progress.stage}</div>
            </div>
          )}

          <div className="mt-auto flex items-center gap-2 pt-1">
            {rendering && (
              <button
                type="button"
                onClick={() => {
                  cancelRef.current.cancelled = true;
                }}
                className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 shrink-0"
              >
                取消
              </button>
            )}
            <button
              type="button"
              data-testid="build-longform-continuous-btn"
              disabled={rendering || disabled}
              onClick={() => void handleRenderLongform()}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Film className="h-3.5 w-3.5" />
              {rendering
                ? '正在渲染连续长片与封面…'
                : `一键生成 ${formatLongformTimecode(durationSec)} 长片 + 自定义封面`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
