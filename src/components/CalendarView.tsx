import React, { useMemo, useState } from 'react';
import {
  CalendarDays,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Film,
  List,
  ListPlus,
  Package,
  ShieldAlert,
  ShieldOff,
  UploadCloud,
  CalendarClock,
} from 'lucide-react';
import type { CompilationRecord, VideoRecord } from '../domain/types';
import type { StudioState } from '../types/ui';
import { checkPublishSpacing, MIN_PUBLISH_SPACING_HOURS } from '../domain/quota';
import {
  COMMON_TIMEZONES,
  DEFAULT_TIMEZONE,
  timezoneOffsetLabel,
  utcToZonedWallTime,
  zonedWallTimeToUtc,
} from '../domain/timezone';
import { postUploadWithPolling, readJsonResponse } from '../lib/api-fetch';
import {
  buildCalendarEntries,
  describeCompilationPublishStatus,
  filterCalendarEntries,
  isCalendarEntryOnDay,
  isCompilationUploaded,
  isRealYoutubeId,
} from '../lib/calendar-items';
import { formatMediaBytes, formatMediaDuration } from '../lib/rendered-media';
import { PaginationBar, paginateSlice } from './PaginationBar';
import {
  UTC8_TZ,
  describeVideoPublishStatus,
  formatUtc8DateTime,
  formatUtc8Time,
  formatUtc8WeekdayLabel,
  privacyLabel,
  shortCode,
  toUtc8WallDateKey,
} from '../lib/studio-display';
import { workbenchMetaToWorkbenchSpec } from '../workbench/bridge';
import { renderVideo } from '../workbench/engine/render';
import { buildScene, themeOf } from '../workbench/scenes';

interface CalendarViewProps {
  state: StudioState;
  onRefresh: () => Promise<void>;
}

export const CalendarView: React.FC<CalendarViewProps> = ({ state, onRefresh }) => {
  const [viewMode, setViewMode] = useState<'list' | 'week'>('list');
  const [packVideo, setPackVideo] = useState<VideoRecord | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<VideoRecord | null>(null);
  const [rescheduleIso, setRescheduleIso] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadingVideoId, setUploadingVideoId] = useState<string | null>(null);
  const [uploadingCompId, setUploadingCompId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'uploaded' | 'failed'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 10;
  // 定时发布弹窗：选中的视频 + 用户设定的公开时间
  const [scheduleTarget, setScheduleTarget] = useState<VideoRecord | null>(null);
  const [scheduleAt, setScheduleAt] = useState<string>('');
  // 默认 UTC+8；YouTube Studio 也允许直接选时区，这里对齐
  const [scheduleTz, setScheduleTz] = useState<string>(DEFAULT_TIMEZONE);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [scheduleForceSpacing, setScheduleForceSpacing] = useState(false);
  const [rescheduleForceSpacing, setRescheduleForceSpacing] = useState(false);

  // 把"所选时区的墙上时间"换算成 UTC，供预览与提交使用
  const scheduleUtc = useMemo(
    () => (scheduleAt ? zonedWallTimeToUtc(scheduleAt, scheduleTz) : null),
    [scheduleAt, scheduleTz]
  );
  const schedulePreviewUtc = scheduleUtc ? scheduleUtc.toISOString().replace('.000Z', 'Z') : null;

  const scheduleSpacing = useMemo(() => {
    if (!scheduleTarget || !scheduleUtc) return { ok: true, minSpacingHours: MIN_PUBLISH_SPACING_HOURS };
    return checkPublishSpacing({
      channelId: state.channel.id,
      videos: state.videos,
      remoteVideos: state.remote_videos,
      targetTimeIso: scheduleUtc.toISOString(),
      excludeVideoId: scheduleTarget.id,
    });
  }, [scheduleTarget, scheduleUtc, state.channel.id, state.videos, state.remote_videos]);

  const rescheduleUtc = useMemo(
    () => (rescheduleIso ? zonedWallTimeToUtc(rescheduleIso, UTC8_TZ) : null),
    [rescheduleIso]
  );
  const rescheduleSpacing = useMemo(() => {
    if (!rescheduleTarget || !rescheduleUtc) return { ok: true, minSpacingHours: MIN_PUBLISH_SPACING_HOURS };
    return checkPublishSpacing({
      channelId: state.channel.id,
      videos: state.videos,
      remoteVideos: state.remote_videos,
      targetTimeIso: rescheduleUtc.toISOString(),
      excludeVideoId: rescheduleTarget.id,
    });
  }, [rescheduleTarget, rescheduleUtc, state.channel.id, state.videos, state.remote_videos]);

  const [renderingId, setRenderingId] = useState<string | null>(null);
  const [renderProgress, setRenderProgress] = useState<{ stage: string; p: number } | null>(null);

  const allCalendarEntries = useMemo(
    () =>
      buildCalendarEntries({
        videos: state.videos,
        compilations: state.compilations,
        remoteVideos: state.remote_videos,
      }),
    [state.videos, state.compilations, state.remote_videos]
  );

  const weekDays = useMemo(() => {
    const todayKey = toUtc8WallDateKey(new Date());
    const startUtc8 = zonedWallTimeToUtc(`${todayKey}T00:00`, UTC8_TZ) ?? new Date();
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(startUtc8.getTime() + i * 86400_000);
      const key = toUtc8WallDateKey(d);
      const label = formatUtc8WeekdayLabel(d);
      const items = allCalendarEntries.filter((entry) => isCalendarEntryOnDay(entry, key));
      return { key, label, items };
    });
  }, [allCalendarEntries]);

  const filteredEntries = useMemo(
    () =>
      filterCalendarEntries(allCalendarEntries, {
        statusFilter,
        searchQuery,
        remoteVideos: state.remote_videos,
      }),
    [allCalendarEntries, statusFilter, searchQuery, state.remote_videos]
  );

  const pendingCount = useMemo(
    () =>
      filterCalendarEntries(allCalendarEntries, {
        statusFilter: 'pending',
        searchQuery: '',
        remoteVideos: state.remote_videos,
      }).length,
    [allCalendarEntries, state.remote_videos]
  );

  const uploadedCount = useMemo(
    () =>
      filterCalendarEntries(allCalendarEntries, {
        statusFilter: 'uploaded',
        searchQuery: '',
        remoteVideos: state.remote_videos,
      }).length,
    [allCalendarEntries, state.remote_videos]
  );

  const failedCount = useMemo(
    () => state.videos.filter((v) => v.state === 'failed').length,
    [state.videos]
  );

  const pagedEntries = useMemo(
    () => paginateSlice(filteredEntries, page, PAGE_SIZE),
    [filteredEntries, page]
  );

  const handlePublishCompilation = async (cmp: CompilationRecord) => {
    if (isRealYoutubeId(cmp.yt_video_id)) {
      setStatusMsg(`防重拦截：16:9 合集已上传至 YouTube (${cmp.yt_video_id})，请勿重复上传。`);
      return;
    }
    setBusy(true);
    setUploadingCompId(cmp.id);
    setStatusMsg('正在后台上传 16:9 合集至 YouTube，请勿重复点击…');
    try {
      const parsed = await postUploadWithPolling<{
        compilation?: CompilationRecord;
        quotaCharged?: number;
        alreadyExisted?: boolean;
      }>(
        `/api/compilations/${cmp.id}/publish-youtube`,
        { action: 'publish_now' },
        {
          targetKey: `comp:${cmp.id}`,
          fallbackError: '合集上传 YouTube 失败',
          onProgress: (prog) => {
            const sec = Math.floor(prog.elapsed_ms / 1000);
            setStatusMsg(`${prog.phase}（已耗时 ${sec}s）`);
          },
        }
      );
      if (!parsed.ok) {
        setStatusMsg(parsed.data.error ?? '合集上传 YouTube 失败');
      } else if (parsed.data.alreadyExisted) {
        setStatusMsg(
          `防重拦截：该 16:9 合集已存在于 YouTube (${parsed.data.compilation?.yt_video_id})，未重复上传与扣费。`
        );
      } else {
        setStatusMsg(
          `16:9 合集已上传至 YouTube (ID: ${parsed.data.compilation?.yt_video_id} · 状态 ${parsed.data.compilation?.privacy})，消耗配额 ${parsed.data.quotaCharged ?? 0} 单位，已同步至排期与首页待办。`
        );
      }
      await onRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? `合集上传异常：${err.message}` : '合集上传请求失败');
    } finally {
      setBusy(false);
      setUploadingCompId(null);
    }
  };

  const handleVerifyCompilationPublic = async (cmp: CompilationRecord) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const r = await fetch(`/api/compilations/${cmp.id}/verify-public`, { method: 'POST' });
      const d = await r.json();
      setStatusMsg(
        r.ok
          ? `16:9 合集远端公开校验：${privacyLabel(d.privacyStatus)} (${d.isPublic ? '已公开，项目已验证' : '仍为私享'})`
          : d.error ?? '校验失败'
      );
      await onRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? `校验公开失败：${err.message}` : '校验公开请求失败');
    } finally {
      setBusy(false);
    }
  };

  const handlePublishAction = async (
    videoId: string,
    opts: {
      action?: string;
      simulateNetworkDrop?: boolean;
      manualYoutubeUrl?: string;
      /** schedule_publish 用：ISO 时间，由 YouTube 到点自动公开 */
      publishAt?: string;
      forceSpacingOverride?: boolean;
    }
  ) => {
    const targetVideo = state.videos.find((v) => v.id === videoId);
    const isAsyncUploadAction =
      !opts.simulateNetworkDrop &&
      opts.action !== 'link_manual' &&
      (opts.action === 'upload' || opts.action === 'publish_now' || opts.action === 'schedule_publish' || !opts.action);

    if (
      isAsyncUploadAction &&
      targetVideo?.yt_video_id &&
      !(targetVideo.state === 'failed' && targetVideo.yt_video_id.startsWith('YT_'))
    ) {
      setStatusMsg(
        `防重拦截：该视频已存在 YouTube 视频 ID (${targetVideo.yt_video_id})，请勿重复上传，可直接点「校验公开」或在 YouTube Studio 查看。`
      );
      return;
    }

    setBusy(true);
    if (isAsyncUploadAction) {
      setUploadingVideoId(videoId);
      setStatusMsg('正在后台提交 YouTube 上传任务（防超时轮询模式，切勿重复点击）…');
    } else {
      setStatusMsg(null);
    }
    try {
      const parsed = isAsyncUploadAction
        ? await postUploadWithPolling<{ video?: VideoRecord; alreadyExisted?: boolean }>(
            `/api/videos/${videoId}/publish`,
            opts as Record<string, unknown>,
            {
              targetKey: `video:${videoId}`,
              fallbackError: '发布操作失败',
              onProgress: (prog) => {
                const sec = Math.floor(prog.elapsed_ms / 1000);
                setStatusMsg(`${prog.phase}（已耗时 ${sec}s）`);
              },
            }
          )
        : await (async () => {
            const res = await fetch(`/api/videos/${videoId}/publish`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(opts),
            });
            return readJsonResponse<{ video?: VideoRecord; alreadyExisted?: boolean }>(
              res,
              '发布操作失败'
            );
          })();

      if (!parsed.ok) {
        setStatusMsg(parsed.data.error ?? '发布操作失败');
      } else if (opts.simulateNetworkDrop) {
        setStatusMsg(
          `已模拟 90% 断网：远端已记录幂等 ID (${parsed.data.video?.yt_video_id})，点击「幂等恢复上传」将自动恢复而不重复创建。`
        );
      } else if (parsed.data.alreadyExisted) {
        setStatusMsg(
          `防重拦截/幂等恢复成功：复用远端视频 ${parsed.data.video?.yt_video_id}，未重复上传且未重复扣除 1,600 上传配额！`
        );
      } else {
        const pubStatus = parsed.data.video
          ? describeVideoPublishStatus(parsed.data.video, state.remote_videos).label
          : '已处理';
        setStatusMsg(
          `操作完成：${pubStatus}${parsed.data.video?.yt_video_id ? ` · YT ID: ${parsed.data.video.yt_video_id}` : ''}`
        );
      }
      await onRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? `发布请求异常：${err.message}` : '发布请求失败');
    } finally {
      setBusy(false);
      setUploadingVideoId(null);
    }
  };

  const handleRescheduleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rescheduleTarget || !rescheduleIso) return;
    const utc = zonedWallTimeToUtc(rescheduleIso, UTC8_TZ);
    if (!utc) {
      setStatusMsg('排期时间格式无效，请重新选择北京时间');
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/videos/${rescheduleTarget.id}/schedule`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheduledAt: utc.toISOString(),
          forceSpacingOverride: rescheduleForceSpacing,
        }),
      });
      const parsed = await readJsonResponse<{ video: VideoRecord }>(res, '调整排期失败');
      if (!parsed.ok) {
        setStatusMsg(parsed.data.error ?? '调整排期失败');
      } else {
        setStatusMsg(
          `已将「${rescheduleTarget.title}」排期调整至 ${formatUtc8DateTime(parsed.data.video.scheduled_at)} (北京时间 UTC+8)`
        );
        setRescheduleTarget(null);
        setRescheduleForceSpacing(false);
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? `调整排期失败：${err.message}` : '调整排期请求失败');
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async (v: VideoRecord) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/videos/${v.id}/withdraw`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(data.error ?? '紧急撤回失败');
      } else {
        setStatusMsg(`已紧急撤回「${v.title}」（设为私享）并按安全规则将该频道审核档位降级为 L0 全手动。`);
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? `紧急撤回失败：${err.message}` : '紧急撤回请求失败');
    } finally {
      setBusy(false);
    }
  };

  const handleAddToPlaylist = async (v: VideoRecord) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const sp = state.specs.find((s) => s.id === v.spec_id);
      const playlistTitle = sp?.spec.concept.series?.title || 'Physics & Music Shorts';
      const res = await fetch(`/api/videos/${v.id}/playlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playlistTitle }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg(data.error ?? '加入播放列表失败');
      } else {
        setStatusMsg(
          `已将「${v.title}」归入系列播放列表「${data.playlistTitle}」(${data.playlistId})`
        );
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? `加入播放列表失败：${err.message}` : '加入播放列表请求失败');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(label);
      setTimeout(() => setCopiedField(null), 1500);
    } catch {
      // Fallback ignored in headless
    }
  };

  const handleRenderWorkbenchMedia = async (v: VideoRecord) => {
    const render = state.renders.find((r) => r.id === v.render_id);
    const specRec = state.specs.find((s) => s.id === v.spec_id);
    if (!render?.workbench_meta || !specRec) return;

    setBusy(true);
    setRenderingId(v.id);
    setRenderProgress({ stage: '构建音画场景', p: 0 });
    setStatusMsg(null);
    try {
      const wbSpec = workbenchMetaToWorkbenchSpec(
        render.workbench_meta,
        v.title,
        v.description,
        specRec.spec.publish.tags
      );
      const scene = buildScene(wbSpec);
      const out = await renderVideo(scene, themeOf(wbSpec), wbSpec.hook, {
        width: 1080,
        height: 1920,
        fps: 30,
        bitrate: 7e6,
        token: { cancelled: false },
        onProgress: (p, stage) => setRenderProgress({ stage, p }),
      });
      setRenderProgress({ stage: '上传至服务端', p: 0.99 });
      const upRes = await fetch(`/api/renders/${render.id}/upload-media?ext=${out.ext}`, {
        method: 'POST',
        headers: { 'Content-Type': out.ext === 'webm' ? 'video/webm' : 'video/mp4' },
        body: out.blob,
      });
      const upData = await upRes.json().catch(() => ({}));
      if (!upRes.ok) {
        setStatusMsg(upData.error ?? '上传成片失败');
      } else {
        const mb = ((upData.bytes ?? out.blob.size) / 1048576).toFixed(1);
        setStatusMsg(`成片已渲染并上传至服务端：「${v.title}」(${out.ext.toUpperCase()} · ${mb} MB)，现在可直接上传发布或下载。`);
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '浏览器渲染成片失败');
    } finally {
      setBusy(false);
      setRenderingId(null);
      setRenderProgress(null);
    }
  };

  const quotaPct = Math.min(100, Math.round((state.quota.used_units / state.quota.daily_limit) * 100));

  return (
    <div className="space-y-6">
      {/* Quota Dashboard */}
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              YouTube API 项目配额台账 ({state.quota.date_pt} PT)
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              按太平洋时间午夜重置 · Shorts 与 16:9 合集上传均预扣 1,600 单位 · 全局上传上限 {state.quota.global_daily_upload_cap} 条/天（所有频道合计）
            </p>
          </div>
          <div className="text-right font-mono tabular-nums">
            <div className="text-lg font-semibold text-slate-900">
              {state.quota.used_units.toLocaleString()} / {state.quota.daily_limit.toLocaleString()}
            </div>
            <div className="text-xs text-slate-500">今日剩余可上传约 {state.quota.remaining_uploads_today} 条</div>
          </div>
        </div>
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-100">
          <div className="h-full bg-slate-900 transition-all" style={{ width: `${quotaPct}%` }} />
        </div>
      </div>

      {/* View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap max-w-full items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              viewMode === 'list' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            <List className="h-3.5 w-3.5" />
            排期与上传队列 ({allCalendarEntries.length}
            {state.compilations.length > 0 ? ` · 含 ${state.compilations.length} 条 16:9` : ''})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('week')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              viewMode === 'week' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            <CalendarDays className="h-3.5 w-3.5" />
            7 天内容日历
          </button>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums">
          防内耗间隔 ≥ {MIN_PUBLISH_SPACING_HOURS}h · 频道日上限 {state.profile.daily_cap} 条 · 发布窗 {state.profile.posting_windows.map((w) => w.join('-')).join(', ')} ({state.profile.tz})
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs font-medium text-slate-800">
          {statusMsg}
        </div>
      )}

      {viewMode === 'week' && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-7">
          {weekDays.map((day) => (
            <div key={day.key} className="rounded-lg border border-slate-200 bg-white p-3 space-y-2.5">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <span className="text-xs font-semibold text-slate-900">{day.label}</span>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {day.items.length}/{state.profile.daily_cap}
                </span>
              </div>
              <div className="space-y-2">
                {day.items.map((entry) => {
                  if (entry.kind === 'compilation') {
                    const cmp = entry.compilation;
                    const pubInfo = describeCompilationPublishStatus(cmp, state.remote_videos);
                    return (
                      <div key={`cmp:${cmp.id}`} className="rounded border border-sky-200 bg-sky-50/60 p-2 text-xs space-y-1.5 min-w-0 overflow-hidden">
                        <div className="space-y-0.5 font-mono text-[10px] text-sky-700 tabular-nums">
                          <div>{formatUtc8Time(entry.displayTimeIso)} UTC+8</div>
                          <div className="truncate font-sans text-[10px] font-medium text-sky-800" title={pubInfo.detail}>
                            {pubInfo.label}
                          </div>
                        </div>
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="inline-block whitespace-nowrap rounded bg-white px-1 py-px font-mono text-[10px] text-sky-800 ring-1 ring-sky-200">
                              {shortCode('合集', cmp.id)}
                            </span>
                            <span className="inline-block whitespace-nowrap rounded bg-sky-100 px-1 py-px font-mono text-[10px] font-semibold text-sky-900">
                              {cmp.aspect ?? '16:9'}
                            </span>
                          </div>
                          <div className="font-medium text-slate-900 leading-snug line-clamp-2 break-words" title={cmp.title}>
                            {cmp.title}
                          </div>
                        </div>
                        {isRealYoutubeId(cmp.yt_video_id ?? entry.matchedRemote?.yt_video_id) ? (
                          <a
                            href={`https://studio.youtube.com/video/${cmp.yt_video_id ?? entry.matchedRemote?.yt_video_id}/edit`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 underline hover:text-emerald-900"
                          >
                            查看 YT Studio
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <div className="text-[11px] text-sky-700">待上传 16:9 长视频</div>
                        )}
                      </div>
                    );
                  }
                  const item = entry.video;
                  const pubInfo = describeVideoPublishStatus(item, state.remote_videos);
                  return (
                    <div key={item.id} className="rounded border border-slate-200 bg-slate-50 p-2 text-xs space-y-1 min-w-0 overflow-hidden">
                      <div className="flex items-center justify-between gap-1 font-mono text-[11px] text-slate-500 tabular-nums">
                        <span className="shrink-0">{formatUtc8Time(item.scheduled_at)} UTC+8</span>
                        <span className="truncate text-right font-sans text-[10px] font-medium text-slate-700" title={pubInfo.detail}>
                          {pubInfo.label}
                        </span>
                      </div>
                      <div className="font-medium text-slate-900 line-clamp-2 break-words">
                        <span className="mr-1 rounded bg-white px-1 py-px font-mono text-[10px] text-slate-600 ring-1 ring-slate-200">
                          {shortCode('排期', item.id)}
                        </span>
                        {item.title}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setRescheduleTarget(item);
                          setRescheduleForceSpacing(false);
                          setRescheduleIso(utcToZonedWallTime(new Date(item.scheduled_at), UTC8_TZ));
                        }}
                        className="text-[11px] font-medium text-slate-700 underline hover:text-slate-900"
                      >
                        调整时间 (UTC+8)
                      </button>
                    </div>
                  );
                })}
                {day.items.length === 0 && (
                  <div className="py-4 text-center text-[11px] text-slate-400">空闲槽位</div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Scheduled Queue Table */}
      {viewMode === 'list' && (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
            <div className="inline-flex flex-wrap items-center gap-1 rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[11px]">
              {[
                { id: 'all', label: `全部 (${allCalendarEntries.length})` },
                { id: 'pending', label: `待上传 (${pendingCount})` },
                { id: 'uploaded', label: `已传 YT (${uploadedCount})` },
                { id: 'failed', label: `失败/待恢复 (${failedCount})` },
              ].map((flt) => (
                <button
                  key={flt.id}
                  type="button"
                  onClick={() => {
                    setStatusFilter(flt.id as typeof statusFilter);
                    setPage(1);
                  }}
                  className={`rounded px-2.5 py-1 font-medium transition-colors whitespace-nowrap shrink-0 ${
                    statusFilter === flt.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {flt.label}
                </button>
              ))}
            </div>
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              placeholder="搜索标题、编号、合集或 YT ID…"
              aria-label="搜索排期队列"
              className="w-60 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="px-4 py-3 whitespace-nowrap">排期时间 (北京时间 UTC+8)</th>
                <th className="px-4 py-3 whitespace-nowrap">编号与标题</th>
                <th className="px-4 py-3 whitespace-nowrap">发布进度 / 可见性</th>
                <th className="px-4 py-3 whitespace-nowrap">YouTube ID</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">发布操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pagedEntries.items.map((entry) => {
                if (entry.kind === 'compilation') {
                  const cmp = entry.compilation;
                  const pubInfo = describeCompilationPublishStatus(cmp, state.remote_videos);
                  const ytId = isRealYoutubeId(cmp.yt_video_id)
                    ? cmp.yt_video_id!
                    : entry.matchedRemote?.yt_video_id ?? null;
                  const isLockedOnYoutube = isCompilationUploaded(cmp, state.remote_videos);
                  const isUploadingComp = uploadingCompId === cmp.id;
                  const fileReady = cmp.file_ready !== false;
                  return (
                    <tr
                      key={`cmp:${cmp.id}`}
                      data-testid={`calendar-compilation-row-${cmp.id}`}
                      className="bg-sky-50/20 hover:bg-sky-50/50"
                    >
                      <td className="px-4 py-3 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        <div>{formatUtc8DateTime(entry.displayTimeIso)}</div>
                        <div className="text-[10px] text-slate-400">UTC+8 · {entry.displayTimeLabel}</div>
                      </td>
                      <td className="px-4 py-3 min-w-[240px]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            title={`合集 ID: ${cmp.id}`}
                            className="inline-block rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 shrink-0"
                          >
                            {shortCode('合集', cmp.id)}
                          </span>
                          <span className="inline-block rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800 shrink-0">
                            {cmp.aspect ?? '16:9'} 合集
                          </span>
                          <span className="font-medium text-slate-900">{cmp.title}</span>
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                          <span
                            className={
                              fileReady
                                ? 'text-emerald-700'
                                : isLockedOnYoutube
                                  ? 'text-slate-500'
                                  : 'text-amber-700'
                            }
                          >
                            {cmp.chapters.length} 章节 · {formatMediaDuration(cmp.duration_sec)} ·{' '}
                            {fileReady
                              ? `MP4 ${formatMediaBytes(cmp.file_bytes)}`
                              : isLockedOnYoutube
                                ? '本地缓存已清理'
                                : '文件待重合成'}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <span
                          title={pubInfo.detail}
                          className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${pubInfo.toneClass}`}
                        >
                          {pubInfo.label}
                        </span>
                        <div className="mt-1 text-[11px] text-slate-500">
                          可见性：{privacyLabel(pubInfo.effectivePrivacy)}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700 whitespace-nowrap">
                        {ytId ? (
                          <a
                            href={`https://studio.youtube.com/video/${ytId}/edit`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-700 hover:underline"
                          >
                            {ytId}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          '未上传'
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5 min-w-[280px]">
                          {isUploadingComp ? (
                            <span className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 whitespace-nowrap shrink-0">
                              <UploadCloud className="h-3.5 w-3.5 animate-pulse" />
                              后台上传中…
                            </span>
                          ) : isLockedOnYoutube ? (
                            <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 whitespace-nowrap shrink-0">
                              已传 YT · 防重锁定
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={busy || !fileReady || !state.channel.oauth_connected}
                              onClick={() => void handlePublishCompilation(cmp)}
                              className="inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 disabled:opacity-40"
                            >
                              <UploadCloud className="h-3.5 w-3.5" />
                              上传至 YouTube
                            </button>
                          )}
                          {isRealYoutubeId(cmp.yt_video_id) && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleVerifyCompilationPublic(cmp)}
                              className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-40"
                            >
                              校验公开
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleCopy(`cmp-${cmp.id}`, cmp.description_text)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                          >
                            <Copy className="h-3 w-3" />
                            {copiedField === `cmp-${cmp.id}` ? '已复制' : '复制章节'}
                          </button>
                          {fileReady && (
                            <a
                              href={`/api/compilations/${cmp.id}/mp4`}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                            >
                              <Download className="h-3 w-3" />
                              下载 MP4
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                }

                const v = entry.video;
                const render = state.renders.find((r) => r.id === v.render_id);
                const isWorkbench = Boolean(render?.workbench_meta);
                const isRenderingThis = renderingId === v.id;
                const isUploadingThis = v.state === 'uploading' || uploadingVideoId === v.id;
                const isLockedOnYoutube = Boolean(
                  v.yt_video_id && !(v.state === 'failed' && v.yt_video_id.startsWith('YT_'))
                );
                const pubInfo = describeVideoPublishStatus(v, state.remote_videos);
                return (
                <tr key={v.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                    <div>{formatUtc8DateTime(v.scheduled_at)}</div>
                    <div className="text-[10px] text-slate-400">UTC+8</div>
                    {v.quota_deferred && <div className="text-amber-700">配额顺延</div>}
                  </td>
                  <td className="px-4 py-3 min-w-[240px]">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        title={`排期 ID: ${v.id} · 幂等键: ${v.idempotency_key}`}
                        className="inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 shrink-0"
                      >
                        {shortCode('排期', v.id)}
                      </span>
                      <span
                        title={`关联规格 ID: ${v.spec_id}`}
                        className="inline-block rounded bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 ring-1 ring-slate-200 shrink-0"
                      >
                        {shortCode('规格', v.spec_id)}
                      </span>
                      <span className="font-medium text-slate-900">{v.title}</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                      {isWorkbench ? (
                        <span className={render?.media_ready ? 'text-emerald-700' : 'text-amber-700'}>
                          {render?.media_ready
                            ? `工坊成片已就绪 (${((render.media_bytes ?? 0) / 1048576).toFixed(1)} MB)`
                            : '工坊配方 · 待渲染上传成片'}
                        </span>
                      ) : (
                        <span>标准确定性渲染成片</span>
                      )}
                    </div>
                    {isRenderingThis && renderProgress && (
                      <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-700">
                        <span>{renderProgress.stage}</span>
                        <span className="font-mono tabular-nums">{Math.round(renderProgress.p * 100)}%</span>
                      </div>
                    )}
                    {v.error_message && <div className="mt-1 text-xs text-amber-700">{v.error_message}</div>}
                  </td>
                  <td className="px-4 py-3 text-xs whitespace-nowrap">
                    <span
                      title={pubInfo.detail}
                      className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${pubInfo.toneClass}`}
                    >
                      {pubInfo.label}
                    </span>
                    <div className="mt-1 text-[11px] text-slate-500">
                      可见性：{privacyLabel(v.privacy)}
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-700 whitespace-nowrap">
                    {v.yt_video_id ? (
                      !v.yt_video_id.startsWith('YT_') ? (
                        <a
                          href={`https://studio.youtube.com/video/${v.yt_video_id}/edit`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-emerald-700 hover:underline"
                        >
                          {v.yt_video_id}
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        v.yt_video_id
                      )
                    ) : (
                      '未上传'
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex flex-wrap items-center justify-end gap-1.5 min-w-[280px]">
                      {isWorkbench && (
                        <button
                          type="button"
                          disabled={busy || isUploadingThis}
                          onClick={() => handleRenderWorkbenchMedia(v)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-40"
                        >
                          <Film className="h-3 w-3" />
                          {render?.media_ready ? '重渲成片' : '渲染成片'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || isUploadingThis}
                        onClick={() => {
                          setRescheduleTarget(v);
                          setRescheduleForceSpacing(false);
                          setRescheduleIso(utcToZonedWallTime(new Date(v.scheduled_at), UTC8_TZ));
                        }}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-40"
                      >
                        <Clock className="h-3 w-3" />
                        改期
                      </button>

                      {isUploadingThis ? (
                        <span className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 whitespace-nowrap shrink-0">
                          <UploadCloud className="h-3.5 w-3.5 animate-pulse" />
                          后台上传中…
                        </span>
                      ) : isLockedOnYoutube ? (
                        <span
                          title="已生成远端视频 ID，已启用防重锁定，禁止再次上传同一条视频"
                          className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 whitespace-nowrap shrink-0"
                        >
                          已传 YT · 防重锁定
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handlePublishAction(v.id, { action: 'upload', simulateNetworkDrop: true })}
                            className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-40"
                          >
                            模拟90%断网
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            title="后台异步上传为 public，立刻公开（自动防超时且严格防重）"
                            onClick={() => handlePublishAction(v.id, { action: 'publish_now' })}
                            className="inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 disabled:opacity-40"
                          >
                            <UploadCloud className="h-3.5 w-3.5" />
                            {v.state === 'failed' ? '幂等恢复上传' : '立即发布'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            title="上传为 private + publishAt，到点由 YouTube 自动公开"
                            onClick={() => {
                              setScheduleError(null);
                              setScheduleForceSpacing(false);
                              setScheduleAt(utcToZonedWallTime(new Date(Date.now() + 9 * 3600_000), scheduleTz));
                              setScheduleTarget(v);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-40"
                          >
                            <CalendarClock className="h-3.5 w-3.5" />
                            定时发布
                          </button>
                        </>
                      )}

                      {v.yt_video_id && !v.yt_video_id.startsWith('YT_') && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              const r = await fetch(`/api/videos/${v.id}/verify-public`, { method: 'POST' });
                              const d = await r.json();
                              setStatusMsg(
                                r.ok
                                  ? `远端公开校验：${privacyLabel(d.privacyStatus)} (${d.isPublic ? '已公开，项目已验证' : '仍为私享'})`
                                  : d.error ?? '校验失败'
                              );
                              await onRefresh();
                            } catch (err) {
                              setStatusMsg(err instanceof Error ? `校验公开失败：${err.message}` : '校验公开请求失败');
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-40"
                        >
                          校验公开
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || isUploadingThis}
                        onClick={() => handleAddToPlaylist(v)}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-40"
                      >
                        <ListPlus className="h-3 w-3" />
                        入列表
                      </button>
                      {v.state !== 'withdrawn' && (
                        <button
                          type="button"
                          disabled={busy || isUploadingThis}
                          onClick={() => handleWithdraw(v)}
                          className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2.5 py-1.5 text-xs text-rose-700 hover:bg-rose-50 whitespace-nowrap shrink-0 disabled:opacity-40"
                        >
                          <ShieldOff className="h-3 w-3" />
                          撤回
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setPackVideo(v);
                          setManualUrl('');
                        }}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        <Package className="h-3.5 w-3.5" />
                        发布包
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
              {filteredEntries.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-500">
                    {allCalendarEntries.length === 0
                      ? '暂无排期视频或 16:9 合集，请先在审核队列通过视频或在制作与渲染页合成合集。'
                      : '当前筛选下没有匹配的排期记录，可清空搜索词或切换状态筛选。'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
          <PaginationBar
            page={pagedEntries.page}
            pageSize={PAGE_SIZE}
            totalItems={pagedEntries.totalItems}
            onPageChange={setPage}
          />
        </div>
      )}

      {/* Reschedule Modal */}
      {rescheduleTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="调整排期时间"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
        >
          <form
            onSubmit={handleRescheduleSave}
            className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">调整定时发布槽位</h3>
            <p className="text-xs text-slate-600">{rescheduleTarget.title}</p>
            <div>
              <label htmlFor="reschedule-dt" className="block text-xs font-medium text-slate-700 mb-1">
                目标时间 (北京时间 UTC+8)
              </label>
              <input
                id="reschedule-dt"
                type="datetime-local"
                required
                value={rescheduleIso}
                onChange={(e) => setRescheduleIso(e.target.value)}
                className="w-full rounded border border-slate-200 px-3 py-2 font-mono text-xs"
              />
            </div>
            {!rescheduleSpacing.ok && rescheduleSpacing.conflict && (
              <div className="rounded border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900 space-y-1.5">
                <div>
                  防内耗提示：距离「{rescheduleSpacing.conflict.title}」（
                  {formatUtc8DateTime(rescheduleSpacing.conflict.timeIso)} UTC+8）仅差{' '}
                  <strong>{rescheduleSpacing.conflict.gapHours} 小时</strong>（建议 ≥{' '}
                  {rescheduleSpacing.minSpacingHours} 小时，避免 Shorts 互相抢流量）。
                </div>
                <label className="flex items-center gap-1.5 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rescheduleForceSpacing}
                    onChange={(e) => setRescheduleForceSpacing(e.target.checked)}
                    className="rounded border-amber-400"
                  />
                  忽略 {rescheduleSpacing.minSpacingHours} 小时间隔限制强制改期
                </label>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRescheduleTarget(null)}
                className="rounded border border-slate-200 px-3 py-1.5 text-xs text-slate-700"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy || (!rescheduleSpacing.ok && !rescheduleForceSpacing)}
                className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                保存新排期
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 定时发布弹窗：只收集时间，真正的定时代理是 YouTube */}
      {scheduleTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="定时发布"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">定时发布</h3>
                <p className="mt-1 text-xs text-slate-500">
                  视频会先上传为「私享」并带上公开时间，<strong>由 YouTube 到点自动转公开</strong>。
                  本机不运行任何定时任务，关机也不影响。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setScheduleTarget(null)}
                className="rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"
              >
                关闭
              </button>
            </div>

            <div className="space-y-2">
              <label htmlFor="schedule-at" className="block text-xs font-medium text-slate-600">
                公开时间与所在时区
              </label>
              <div className="flex gap-2">
                <input
                  id="schedule-at"
                  type="datetime-local"
                  value={scheduleAt}
                  onChange={(e) => setScheduleAt(e.target.value)}
                  className="min-w-0 flex-1 rounded border border-slate-300 px-3 py-2 text-sm"
                />
                <select
                  aria-label="时区"
                  value={scheduleTz}
                  onChange={(e) => setScheduleTz(e.target.value)}
                  className="w-44 shrink-0 rounded border border-slate-300 px-2 py-2 text-xs"
                >
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz.id} value={tz.id}>
                      {tz.label.replace(/\s*\(UTC[^)]*\)$/, '')} · {timezoneOffsetLabel(tz.id)}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-[11px] text-slate-500">
                必须晚于当前时间 1 分钟。YouTube 会按这个时间自动公开。
              </p>
              {schedulePreviewUtc && (
                // 只给一个 UTC 时间戳，不再追加偏移标签。
                // 之前写成 "UTC 2026-11-15T15:43:00Z（UTC+8）"：
                // 末尾的 Z 已经表示 UTC，再跟 "UTC+8" 会让人误以为
                // 这个 UTC 时间属于 UTC+8，语义自相矛盾。
                <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                  对应 UTC 时间：
                  <span className="ml-1 font-mono font-medium text-slate-900">{schedulePreviewUtc}</span>
                </div>
              )}
              {!scheduleSpacing.ok && scheduleSpacing.conflict && (
                <div className="rounded border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900 space-y-1.5">
                  <div>
                    防内耗提示：距离「{scheduleSpacing.conflict.title}」（
                    {formatUtc8DateTime(scheduleSpacing.conflict.timeIso)} UTC+8）仅差{' '}
                    <strong>{scheduleSpacing.conflict.gapHours} 小时</strong>（建议 ≥{' '}
                    {scheduleSpacing.minSpacingHours} 小时）。
                  </div>
                  <label className="flex items-center gap-1.5 font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={scheduleForceSpacing}
                      onChange={(e) => setScheduleForceSpacing(e.target.checked)}
                      className="rounded border-amber-400"
                    />
                    忽略 {scheduleSpacing.minSpacingHours} 小时间隔限制强制上传定时
                  </label>
                </div>
              )}
              {scheduleError && (
                <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
                  {scheduleError}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: '9 小时后 (推荐)', min: 540 },
                  { label: '12 小时后', min: 720 },
                  { label: '明天此刻', min: 1440 },
                  { label: '1 小时后', min: 60 },
                ].map((q) => (
                  <button
                    key={q.min}
                    type="button"
                    onClick={() => {
                      // 按所选时区计算墙上时间，而不是浏览器本地时区
                      const d = new Date(Date.now() + q.min * 60_000);
                      setScheduleAt(utcToZonedWallTime(d, scheduleTz));
                    }}
                    className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-100"
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setScheduleTarget(null)}
                className="rounded border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy || !scheduleAt || (!scheduleSpacing.ok && !scheduleForceSpacing)}
                onClick={async () => {
                  const target = scheduleTarget;
                  setScheduleError(null);
                  if (!scheduleAt) {
                    setScheduleError('请先选择公开时间');
                    return;
                  }
                  const utc = zonedWallTimeToUtc(scheduleAt, scheduleTz);
                  if (!utc) {
                    setScheduleError('时间格式无效，请重新选择');
                    return;
                  }
                  if (utc.getTime() < Date.now() + 60_000) {
                    setScheduleError(
                      `该时间在过去或距现在不足 1 分钟（换算后 UTC ${utc.toISOString().replace('.000Z', 'Z')}）`
                    );
                    return;
                  }
                  setScheduleTarget(null);
                  await handlePublishAction(target.id, {
                    action: 'schedule_publish',
                    publishAt: utc.toISOString(),
                    forceSpacingOverride: scheduleForceSpacing,
                  });
                }}
                className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                上传并定时
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Semi-Manual Publish Pack Modal */}
      {packVideo && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="半手动发布包"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
        >
          <div className="w-full max-w-xl rounded-lg border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">半手动发布包 (API 审计降级方案)</h3>
                <p className="mt-1 text-xs text-slate-500">
                  下载确定性成片后在 YouTube Studio 上传定时，再回填视频链接完成数据关联。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPackVideo(null)}
                className="rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"
              >
                关闭
              </button>
            </div>

            {!state.channel.api_audit_verified && (
              <div className="flex items-center gap-2 rounded border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>当前项目未通过 YouTube API 合规审计，自动上传的视频会被锁为私享，推荐使用此发布包。</span>
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between rounded border border-slate-200 p-3">
                <div>
                  <div className="font-medium text-slate-900">1. 下载确定性渲染成片 (1080×1920 H.264 + -14 LUFS)</div>
                  <div className="text-slate-500 mt-0.5">由 Python + ffmpeg 按 Spec 种子实时合成</div>
                </div>
                <a
                  href={`/api/renders/${packVideo.render_id}/mp4`}
                  className="inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  下载 MP4
                </a>
              </div>

              <div className="rounded border border-slate-200 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-700">标题</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('title', packVideo.title)}
                    className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedField === 'title' ? '已复制' : '复制'}
                  </button>
                </div>
                <div className="font-mono text-slate-900">{packVideo.title}</div>
              </div>

              <div className="rounded border border-slate-200 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-700">首评 (发布后复制发送并手动置顶)</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('comment', packVideo.first_comment)}
                    className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedField === 'comment' ? '已复制' : '复制'}
                  </button>
                </div>
                <div className="font-mono text-slate-900">{packVideo.first_comment || '—'}</div>
              </div>

              <div className="rounded border border-slate-200 p-3 space-y-2">
                <label htmlFor="manual-yt-url" className="block font-medium text-slate-700">
                  2. 回填 YouTube Shorts 链接以关联指标快照
                </label>
                <div className="flex gap-2">
                  <input
                    id="manual-yt-url"
                    type="text"
                    value={manualUrl}
                    onChange={(e) => setManualUrl(e.target.value)}
                    placeholder="https://youtube.com/shorts/JTrpkr4ZGCo"
                    className="flex-1 rounded border border-slate-200 px-3 py-1.5 font-mono text-xs"
                  />
                  <button
                    type="button"
                    disabled={busy || !manualUrl.trim()}
                    onClick={async () => {
                      await handlePublishAction(packVideo.id, {
                        action: 'link_manual',
                        manualYoutubeUrl: manualUrl,
                      });
                      setPackVideo(null);
                    }}
                    className="inline-flex items-center gap-1 rounded bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    关联视频
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
