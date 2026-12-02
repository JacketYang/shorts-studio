import React, { useEffect, useState } from 'react';
import type { WorkbenchChannelStatus } from '../workbench/bridge';
import { copyText } from '../workbench/engine/download';
import { LAYOUT_ENGINES } from '../workbench/engine/presets';
import { startPreview } from '../workbench/engine/preview';
import {
  LANDSCAPE_LAYOUT,
  PORTRAIT_LAYOUT,
  type VideoSpec as WorkbenchSpec,
} from '../workbench/engine/types';
import { buildScene, themeOf } from '../workbench/scenes';
import { CreativeAudioTuner } from './CreativeAudioTuner';

const CAT_LABELS: Record<string, string> = {
  music: '🎵 旋律·球体奏乐',
  sort: '🌈 小球分拣',
  algo: '🔊 排序算法之声',
  phys: '⚛️ 物理现象',
  math: '📐 数学图形',
};

interface WorkbenchPreviewModalProps {
  spec: WorkbenchSpec;
  channelTitle: string;
  storageHint: string;
  channelStatus: WorkbenchChannelStatus;
  busy: boolean;
  onClose: () => void;
  onSaveSpec?: (updatedSpec: WorkbenchSpec) => void;
  onGenerateDownload: (specToUse: WorkbenchSpec, aspect?: 'portrait' | 'landscape') => void;
  onRenderAndUpload: (specToUse: WorkbenchSpec, aspect?: 'portrait' | 'landscape') => void;
  onEnqueueReview: (specToUse: WorkbenchSpec) => void;
  onEnqueueSchedule: (specToUse: WorkbenchSpec) => void;
  onNavigate?: (tab: string, intent?: string) => void;
}

export const WorkbenchPreviewModal: React.FC<WorkbenchPreviewModalProps> = ({
  spec,
  channelTitle,
  storageHint,
  channelStatus,
  busy,
  onClose,
  onSaveSpec,
  onGenerateDownload,
  onRenderAndUpload,
  onEnqueueReview,
  onEnqueueSchedule,
  onNavigate,
}) => {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const [draftSpec, setDraftSpec] = useState<WorkbenchSpec>(spec);
  const [dirty, setDirty] = useState(false);
  const [aspectMode, setAspectMode] = useState<'portrait' | 'landscape'>('portrait');
  const [showTuner, setShowTuner] = useState(true);
  const [sound, setSound] = useState(true);
  const [loading, setLoading] = useState(true);
  const [duration, setDuration] = useState(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const supportsLandscape = LAYOUT_ENGINES.has(draftSpec.engine);
  const activeAspect: 'portrait' | 'landscape' =
    supportsLandscape && aspectMode === 'landscape' ? 'landscape' : 'portrait';
  const activeLayout = activeAspect === 'landscape' ? LANDSCAPE_LAYOUT : PORTRAIT_LAYOUT;

  useEffect(() => {
    setDraftSpec(spec);
    setDirty(false);
    setAspectMode('portrait');
  }, [spec]);

  useEffect(() => {
    setLoading(true);
    let handle: { stop: () => void } | null = null;
    let dead = false;
    const timer = setTimeout(() => {
      if (dead || !canvasRef.current) return;
      try {
        const scene = buildScene(draftSpec, activeLayout);
        setDuration(scene.duration);
        handle = startPreview(
          canvasRef.current,
          scene,
          themeOf(draftSpec),
          draftSpec.hook,
          sound,
          activeLayout
        );
      } catch (err) {
        console.error('Workbench preview error:', err);
      }
      setLoading(false);
    }, 90);

    return () => {
      dead = true;
      clearTimeout(timer);
      handle?.stop();
    };
  }, [draftSpec, sound, activeLayout]);

  const handleCopy = async (key: string, value: string) => {
    const ok = await copyText(value);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1400);
    }
  };

  const patchParams = (patch: Record<string, unknown>) => {
    setDraftSpec((prev) => ({
      ...prev,
      params: {
        ...(prev.params && typeof prev.params === 'object' ? (prev.params as Record<string, unknown>) : {}),
        ...patch,
      },
    }));
    setDirty(true);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`预览 ${draftSpec.title}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[94vh] w-full max-w-5xl flex-col gap-5 overflow-auto rounded-xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl md:flex-row"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={
            activeAspect === 'landscape'
              ? 'relative mx-auto my-auto aspect-[16/9] w-full max-w-[540px] shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-950'
              : 'relative mx-auto aspect-[9/16] h-[68vh] max-h-[720px] shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-950'
          }
        >
          <canvas
            ref={canvasRef}
            width={activeAspect === 'landscape' ? 640 : 540}
            height={activeAspect === 'landscape' ? 360 : 960}
            data-testid="workbench-preview-canvas"
            data-aspect={activeAspect}
            className="h-full w-full"
          />
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 text-xs text-white">
              正在构建音画仿真…
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3.5 text-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs font-medium text-sky-700">
                {CAT_LABELS[draftSpec.category] ?? draftSpec.catLabel}
                {duration > 0 && ` · ${duration.toFixed(1)}s`}
              </div>
              <h3 className="text-lg font-bold leading-snug text-slate-900">{draftSpec.title}</h3>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭预览"
              className="shrink-0 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              关闭 ✕
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {supportsLandscape && (
              <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setAspectMode('portrait')}
                  className={`rounded px-2.5 py-1 font-medium transition-colors ${
                    activeAspect === 'portrait'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  9:16 竖屏
                </button>
                <button
                  type="button"
                  onClick={() => setAspectMode('landscape')}
                  className={`rounded px-2.5 py-1 font-medium transition-colors ${
                    activeAspect === 'landscape'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  16:9 横版
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => setShowTuner((v) => !v)}
              aria-expanded={showTuner}
              className={`rounded-md border px-3 py-1.5 text-xs font-medium ${
                showTuner
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {showTuner ? '🎚️ 收起音乐/速度微调' : '🎚️ 调整音乐/速度/画风'}
            </button>
            <button
              type="button"
              onClick={() => setSound((s) => !s)}
              className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              {sound ? '🔊 声音开' : '🔇 静音'}
            </button>
            <button
              type="button"
              onClick={() => handleCopy('title', draftSpec.title)}
              className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              {copiedKey === 'title' ? '✓ 已复制标题' : '复制标题'}
            </button>
            <button
              type="button"
              onClick={() => handleCopy('desc', draftSpec.description)}
              className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              {copiedKey === 'desc' ? '✓ 已复制描述' : '复制描述'}
            </button>
            <button
              type="button"
              onClick={() => handleCopy('tags', draftSpec.tags.join(', '))}
              className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              {copiedKey === 'tags' ? '✓ 已复制标签' : '复制标签'}
            </button>
          </div>

          {showTuner && (
            <div className="space-y-2">
              <CreativeAudioTuner
                mode="workbench"
                engine={draftSpec.engine}
                params={
                  draftSpec.params && typeof draftSpec.params === 'object'
                    ? (draftSpec.params as Record<string, unknown>)
                    : {}
                }
                theme={draftSpec.theme}
                seed={draftSpec.seed}
                durationSec={duration || 25}
                hookLine={draftSpec.hook}
                title={draftSpec.title}
                compact
                onChangeParams={patchParams}
                onChangeTheme={(nextTheme) => {
                  setDraftSpec((prev) => ({ ...prev, theme: nextTheme }));
                  setDirty(true);
                }}
                onChangeSeed={(nextSeed) => {
                  setDraftSpec((prev) => ({ ...prev, seed: nextSeed }));
                  setDirty(true);
                }}
                onChangeHookLine={(val) => {
                  setDraftSpec((prev) => ({ ...prev, hook: val }));
                  setDirty(true);
                }}
                onChangeTitle={(val) => {
                  setDraftSpec((prev) => ({ ...prev, title: val }));
                  setDirty(true);
                }}
              />
              {dirty && onSaveSpec && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
                  <span>已应用实时音画改动（预览已同步更新）。</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDraftSpec(spec);
                        setDirty(false);
                      }}
                      className="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                    >
                      还原
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onSaveSpec(draftSpec);
                        setDirty(false);
                      }}
                      className="rounded bg-slate-900 px-3 py-1 font-semibold text-white hover:bg-slate-800"
                    >
                      保存调校到列表
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 font-sans text-xs leading-relaxed text-slate-700">
            {draftSpec.description}
          </pre>

          <div className="text-xs leading-relaxed text-slate-500">
            标签 : {draftSpec.tags.join(', ')}
          </div>

          <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
            统一存储位置：<span className="font-mono text-slate-900">{storageHint}</span>（与主生产线 Render/合集共享）
          </div>

          <div className="mt-auto space-y-2 pt-1">
            <button
              type="button"
              onClick={() => {
                onGenerateDownload(draftSpec, activeAspect);
                onClose();
              }}
              className="w-full rounded-md bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
            >
              ⬇ 生成并下载 {activeAspect === 'landscape' ? '16:9 横版' : '9:16 竖屏'} MP4
            </button>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                disabled={busy}
                title={
                  channelStatus.inChannel
                    ? '点击跳转至对应审校/制作页面'
                    : `送入「${channelTitle}」制作与审核队列`
                }
                onClick={() => {
                  if (channelStatus.inChannel && onNavigate) {
                    if (channelStatus.status === 'in_review') {
                      onNavigate('review', channelStatus.specId ? `spec:${channelStatus.specId}` : undefined);
                    } else if (channelStatus.status === 'scheduled') {
                      onNavigate('calendar');
                    } else if (channelStatus.status === 'published') {
                      onNavigate('videos');
                    } else {
                      onNavigate(
                        channelStatus.renderId ? 'studio' : 'library',
                        channelStatus.renderId
                          ? `render:${channelStatus.renderId}`
                          : channelStatus.specId
                            ? `spec:${channelStatus.specId}`
                            : undefined
                      );
                    }
                    onClose();
                    return;
                  }
                  onEnqueueReview(draftSpec);
                  onClose();
                }}
                className="truncate rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40"
              >
                {channelStatus.inChannel
                  ? channelStatus.status === 'in_review'
                    ? '前往审校队列 ↗'
                    : channelStatus.status === 'scheduled'
                      ? '查看排期 ↗'
                      : channelStatus.status === 'published'
                        ? '查看已发视频 ↗'
                        : '在生产线定位 ↗'
                  : '送入审校队列'}
              </button>
              <button
                type="button"
                disabled={busy}
                title={`直接加入「${channelTitle}」排期`}
                onClick={() => {
                  onEnqueueSchedule(draftSpec);
                  onClose();
                }}
                className="truncate rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40"
              >
                {channelStatus.status === 'scheduled' ? '✓ 已排期' : '直接加入排期'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onRenderAndUpload(draftSpec, activeAspect);
                  onClose();
                }}
                className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 whitespace-nowrap hover:bg-sky-100 disabled:opacity-40"
              >
                渲染并存入生产线存储
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
