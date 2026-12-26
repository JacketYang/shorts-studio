import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Film,
  MonitorPlay,
  Play,
  Smartphone,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  buildRenderedMediaItems,
  formatMediaBytes,
  formatMediaDuration,
  type RenderedMediaItem,
} from '../lib/rendered-media';
import { formatUtc8DateTime, matchesSearchTokens } from '../lib/studio-display';
import type { StudioState } from '../types/ui';
import { PaginationBar, paginateSlice } from './PaginationBar';

interface RenderedMediaGalleryProps {
  state: StudioState;
  onNavigate: (tab: string, intent?: string) => void;
  onPublishCompilation?: (compId: string) => void;
  publishingCompId?: string | null;
  pageSize?: number;
  title?: string;
  subtitle?: string;
  headerAction?: React.ReactNode;
}

export const RenderedMediaGallery: React.FC<RenderedMediaGalleryProps> = ({
  state,
  onNavigate,
  onPublishCompilation,
  publishingCompId = null,
  pageSize = 6,
  title = '已渲染成片库 (9:16 竖屏 + 16:9 横屏长片)',
  subtitle = '展示已实际生成 MP4/WebM 文件的成品视频，支持直接在线试播、核对文件大小、下载及上传 YouTube。',
  headerAction,
}) => {
  const [aspectFilter, setAspectFilter] = useState<'all' | '16:9' | '9:16'>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [previewItem, setPreviewItem] = useState<RenderedMediaItem | null>(null);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const allItems = useMemo(
    () =>
      buildRenderedMediaItems({
        specs: state.specs,
        renders: state.renders,
        compilations: state.compilations,
        videos: state.videos,
        remoteVideos: state.remote_videos,
      }),
    [state.specs, state.renders, state.compilations, state.videos, state.remote_videos]
  );

  const count16x9 = useMemo(
    () => allItems.filter((item) => item.aspect === '16:9').length,
    [allItems]
  );
  const count9x16 = useMemo(
    () => allItems.filter((item) => item.aspect === '9:16').length,
    [allItems]
  );
  const readyDiskCount = useMemo(
    () => allItems.filter((item) => item.fileReady).length,
    [allItems]
  );

  const filteredItems = useMemo(() => {
    return allItems.filter((item) => {
      if (aspectFilter !== 'all' && item.aspect !== aspectFilter) return false;
      if (!query.trim()) return true;
      const vid = state.videos.find(
        (v) => v.render_id === item.id || (item.specId && v.spec_id === item.specId)
      );
      return matchesSearchTokens(
        query,
        [
          item.title,
          item.shortLabel,
          item.id,
          item.specShortLabel,
          item.specId,
          item.ytVideoId,
          item.subtitle,
          item.chaptersSummary,
        ],
        [
          { prefix: item.kind === 'compilation' ? '合集' : '渲染', id: item.id },
          { prefix: '规格', id: item.specId },
          { prefix: '排期', id: vid?.id },
        ]
      );
    });
  }, [allItems, aspectFilter, query, state.videos]);

  const paged = useMemo(
    () => paginateSlice(filteredItems, page, pageSize),
    [filteredItems, page, pageSize]
  );

  const handleCopyDescription = async (item: RenderedMediaItem) => {
    if (!item.descriptionText) return;
    try {
      await navigator.clipboard.writeText(item.descriptionText);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore in headless
    }
  };

  return (
    <div
      data-testid="rendered-media-gallery"
      className="rounded-lg border border-slate-200 bg-white p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Film className="h-4 w-4 text-slate-700 shrink-0" />
            <h2 className="text-base font-semibold text-slate-900">{title}</h2>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              已存成片 {readyDiskCount} 条 · 总计 {allItems.length} 条
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">{subtitle}</p>
        </div>
        {headerAction && <div className="shrink-0">{headerAction}</div>}
      </div>

      {/* Filter & Search */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-md border border-slate-200 bg-slate-100 p-0.5 text-xs">
          {[
            { id: 'all', label: `全部 (${allItems.length})` },
            { id: '16:9', label: `16:9 横屏长片 (${count16x9})` },
            { id: '9:16', label: `9:16 竖屏 Shorts (${count9x16})` },
          ].map((flt) => (
            <button
              key={flt.id}
              type="button"
              onClick={() => {
                setAspectFilter(flt.id as typeof aspectFilter);
                setPage(1);
              }}
              className={`rounded px-2.5 py-1 font-medium transition-colors whitespace-nowrap shrink-0 ${
                aspectFilter === flt.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {flt.label}
            </button>
          ))}
        </div>

        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
          placeholder="搜索标题、渲染·2BB0 / 规格·053E / YT ID…"
          aria-label="搜索已渲染成片"
          className="w-full sm:w-56 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
        />
      </div>

      {/* Items Grid */}
      {paged.totalItems === 0 ? (
        <div className="rounded-md border border-slate-200 bg-slate-50/70 px-4 py-8 text-center space-y-2.5">
          <div className="text-xs font-medium text-slate-700">
            {allItems.length === 0
              ? '当前频道还没有已渲染完成的成片（仅模拟队列中的待出片记录不会出现在这里）。'
              : '当前筛选或搜索条件下没有匹配的已渲染成片。'}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {aspectFilter !== 'all' || query ? (
              <button
                type="button"
                onClick={() => {
                  setAspectFilter('all');
                  setQuery('');
                  setPage(1);
                }}
                className="rounded border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
              >
                清除筛选条件
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('studio', 'batch_render')}
                  className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                >
                  前往渲染 9:16 成片
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('studio', 'native_16x9_comp')}
                  className="rounded border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                >
                  前往合成 16:9 横屏长片
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {paged.items.map((item) => {
            const isComp = item.kind === 'compilation';
            const isCompPublishing = isComp && publishingCompId === item.id;
            return (
              <article
                key={item.key}
                data-testid={`rendered-media-card-${item.id}`}
                className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4 hover:border-slate-300 transition-colors"
              >
                <div className="space-y-2">
                  {/* Quiet Metadata Row */}
                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-slate-500">
                    <div className="flex items-center gap-1.5 font-mono">
                      {item.aspect === '16:9' ? (
                        <MonitorPlay className="h-3.5 w-3.5 text-sky-700 shrink-0" />
                      ) : (
                        <Smartphone className="h-3.5 w-3.5 text-slate-600 shrink-0" />
                      )}
                      <span className="font-semibold text-slate-800 whitespace-nowrap">{item.aspect}</span>
                      <span aria-hidden="true">·</span>
                      <span title={item.id} className="whitespace-nowrap">
                        {item.shortLabel}
                      </span>
                    </div>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap shrink-0 ${item.stageToneClass}`}
                    >
                      {item.stageLabel}
                    </span>
                  </div>

                  {/* Real 16:9 custom thumbnail preview if generated */}
                  {item.thumbnailUrl && (
                    <div className="overflow-hidden rounded border border-slate-200 bg-slate-950">
                      <img
                        src={item.thumbnailUrl}
                        alt={`${item.title} thumbnail`}
                        className="aspect-video w-full object-cover block"
                        loading="lazy"
                      />
                    </div>
                  )}

                  {/* Primary Title */}
                  <h3 className="text-sm font-semibold text-slate-900 leading-snug line-clamp-2" title={item.title}>
                    {item.title}
                  </h3>

                  {/* Technical specs */}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-slate-500 tabular-nums">
                    {item.specShortLabel && (
                      <>
                        <span>{item.specShortLabel}</span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    <span>{item.subtitle}</span>
                    <span aria-hidden="true">·</span>
                    <span className={item.fileReady ? 'font-semibold text-emerald-700' : 'text-amber-700'}>
                      {item.fileReady
                        ? `${item.ext.toUpperCase()} ${formatMediaBytes(item.fileBytes)}`
                        : '文件待重新生成'}
                    </span>
                  </div>

                  {item.chaptersSummary && (
                    <div className="truncate font-mono text-[11px] text-slate-400" title={item.chaptersSummary}>
                      {item.chaptersSummary}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-400 tabular-nums">
                    <span>{formatUtc8DateTime(item.createdAt)} UTC+8</span>
                    {item.ytVideoId && (
                      <a
                        href={`https://studio.youtube.com/video/${item.ytVideoId}/edit`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-emerald-700 hover:underline whitespace-nowrap"
                      >
                        <span>YT:{item.ytVideoId}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>

                {/* Card Actions */}
                <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5">
                  <button
                    type="button"
                    disabled={!item.fileReady}
                    onClick={() => {
                      setVideoError(null);
                      setPreviewItem(item);
                    }}
                    title={item.fileReady ? '在线试播成片' : '成片文件暂未就绪'}
                    className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3 w-3" />
                    试播成片
                  </button>

                  <a
                    href={item.downloadUrl}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3 w-3" />
                    下载
                  </a>

                  {isComp ? (
                    <>
                      {item.descriptionText && (
                        <button
                          type="button"
                          onClick={() => void handleCopyDescription(item)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          <Copy className="h-3 w-3" />
                          {copiedId === item.id ? '已复制' : '章节'}
                        </button>
                      )}
                      {item.ytVideoId ? (
                        <span className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 whitespace-nowrap">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          已传 YT
                        </span>
                      ) : onPublishCompilation ? (
                        <button
                          type="button"
                          disabled={publishingCompId !== null || !state.channel.oauth_connected || !item.fileReady}
                          onClick={() => onPublishCompilation(item.id)}
                          title={
                            !state.channel.oauth_connected
                              ? '请先在「频道与设置」完成 YouTube OAuth 授权'
                              : !item.fileReady
                                ? '合集文件尚未就绪'
                                : '上传此 16:9 成片至 YouTube'
                          }
                          className="ml-auto inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          <UploadCloud className="h-3 w-3" />
                          {isCompPublishing ? '上传中…' : '传 YT'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onNavigate('studio', 'native_16x9_comp')}
                          className="ml-auto rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          去发布 ↗
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onNavigate('studio', `render:${item.id}`)}
                      className="ml-auto rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                    >
                      改参数/重渲 ↗
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {paged.totalPages > 1 && (
        <PaginationBar
          page={paged.page}
          pageSize={pageSize}
          totalItems={paged.totalItems}
          onPageChange={setPage}
        />
      )}

      {/* Inline Video Playback Dialog */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rendered-preview-dialog-title"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="w-full max-w-3xl rounded-lg border border-slate-200 bg-white p-5 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-500">
                  <span className="font-semibold text-slate-900">{previewItem.aspect}</span>
                  <span aria-hidden="true">·</span>
                  <span>{previewItem.shortLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatMediaDuration(previewItem.durationSec)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatMediaBytes(previewItem.fileBytes)}</span>
                </div>
                <h3 id="rendered-preview-dialog-title" className="mt-1 text-base font-semibold text-slate-900">
                  {previewItem.title}
                </h3>
              </div>
              <button
                type="button"
                aria-label="关闭成片预览"
                onClick={() => setPreviewItem(null)}
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 shrink-0"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="rounded-lg bg-slate-950 p-2 flex items-center justify-center">
              {videoError ? (
                <div className="py-12 px-4 text-center space-y-2">
                  <div className="text-sm font-medium text-rose-300">{videoError}</div>
                  <div className="text-xs text-slate-400">
                    请确认本地媒体文件未被清理，或点击下方「下载 MP4」检查服务响应。
                  </div>
                </div>
              ) : (
                <video
                  key={previewItem.key}
                  controls
                  autoPlay
                  playsInline
                  src={previewItem.inlineUrl}
                  onError={() => setVideoError('视频流加载失败，可能文件正在生成或尚未存入本地磁盘。')}
                  className={
                    previewItem.aspect === '16:9'
                      ? 'w-full aspect-video max-h-[62vh] rounded bg-black'
                      : 'aspect-[9/16] h-[62vh] max-w-full rounded bg-black'
                  }
                />
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-slate-500 font-mono truncate max-w-md">
                {previewItem.chaptersSummary ?? previewItem.subtitle}
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={previewItem.downloadUrl}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  下载完整 MP4
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewItem(null)}
                  className="rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                >
                  关闭
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
