import type { CompilationRecord, RemoteVideo, VideoRecord } from '../domain/types.ts';
import {
  formatUtc8DateTime,
  matchesSearchTokens,
  privacyLabel,
  toUtc8WallDateKey,
} from './studio-display.ts';
import { normalizeTitleKey } from '../workbench/reconcile.ts';

export type CalendarStatusFilter = 'all' | 'pending' | 'uploaded' | 'failed';

export type CalendarEntry =
  | {
      kind: 'video';
      id: string;
      sortTimeMs: number;
      displayTimeIso: string;
      displayTimeLabel: string;
      video: VideoRecord;
    }
  | {
      kind: 'compilation';
      id: string;
      sortTimeMs: number;
      displayTimeIso: string;
      displayTimeLabel: string;
      compilation: CompilationRecord;
      matchedRemote?: RemoteVideo;
    };

export function findMatchedRemoteForCompilation(
  comp: CompilationRecord,
  remoteVideos: RemoteVideo[] = []
): RemoteVideo | undefined {
  if (comp.yt_video_id && !comp.yt_video_id.startsWith('YT_')) {
    const byId = remoteVideos.find((r) => r.yt_video_id === comp.yt_video_id);
    if (byId) return byId;
  }
  const key = normalizeTitleKey(comp.title);
  if (!key) return undefined;
  const matches = remoteVideos.filter((r) => !r.is_legacy && normalizeTitleKey(r.title) === key);
  return matches.find((r) => r.privacy === 'public') ?? matches[0];
}

export function isRealYoutubeId(id: string | null | undefined): boolean {
  return Boolean(id && !id.startsWith('YT_'));
}

export function isCompilationUploaded(
  comp: CompilationRecord,
  remoteVideos: RemoteVideo[] = []
): boolean {
  if (isRealYoutubeId(comp.yt_video_id)) return true;
  return Boolean(findMatchedRemoteForCompilation(comp, remoteVideos));
}

export function getCompilationEffectiveTimestamp(
  comp: CompilationRecord,
  matchedRemote?: RemoteVideo
): { iso: string; label: string } {
  if (comp.scheduled_at && Date.parse(comp.scheduled_at) > Date.now()) {
    return { iso: comp.scheduled_at, label: '定时公开' };
  }
  if (comp.published_at) {
    return { iso: comp.published_at, label: '公开时间' };
  }
  if (matchedRemote?.published_at && matchedRemote.privacy === 'public') {
    return { iso: matchedRemote.published_at, label: '公开时间' };
  }
  if (comp.uploaded_at) {
    return { iso: comp.uploaded_at, label: '上传时间' };
  }
  if (comp.scheduled_at) {
    return { iso: comp.scheduled_at, label: '排期时间' };
  }
  return { iso: comp.created_at, label: '合成时间' };
}

export function describeCompilationPublishStatus(
  comp: CompilationRecord,
  remoteVideos: RemoteVideo[] = []
): { label: string; detail: string; toneClass: string; effectivePrivacy: 'public' | 'unlisted' | 'private' } {
  const matchedRemote = findMatchedRemoteForCompilation(comp, remoteVideos);
  const effectivePrivacy = matchedRemote?.privacy ?? comp.privacy ?? 'private';
  const hasYt = isRealYoutubeId(comp.yt_video_id) || Boolean(matchedRemote);
  const fileReady = comp.file_ready !== false;

  if (hasYt && effectivePrivacy === 'public') {
    const pubAt = comp.published_at ?? matchedRemote?.published_at;
    return {
      label: '已公开发布 ✓',
      detail: pubAt ? `公开时间 ${formatUtc8DateTime(pubAt)}` : 'YouTube 已公开可见',
      toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-800',
      effectivePrivacy,
    };
  }

  if (hasYt) {
    const schedMs = comp.scheduled_at ? Date.parse(comp.scheduled_at) : NaN;
    if (effectivePrivacy === 'private' && Number.isFinite(schedMs) && schedMs > Date.now()) {
      return {
        label: '已传YT·定时公开',
        detail: `将于 ${formatUtc8DateTime(comp.scheduled_at!)} 自动公开`,
        toneClass: 'border-sky-200 bg-sky-50 text-sky-800',
        effectivePrivacy,
      };
    }
    if (effectivePrivacy === 'unlisted') {
      return {
        label: '已传YT(不公开)',
        detail: '已上传至 YouTube，可见性为不公开',
        toneClass: 'border-amber-200 bg-amber-50 text-amber-800',
        effectivePrivacy,
      };
    }
    return {
      label: '已传YT(私享·待公开)',
      detail: '已上传至 YouTube，当前为私享状态（可点「校验公开」或在 YouTube Studio 公开）',
      toneClass: 'border-amber-200 bg-amber-50 text-amber-800',
      effectivePrivacy,
    };
  }

  if (fileReady) {
    return {
      label: '成片就绪·待传YouTube',
      detail: `${comp.chapters.length} 章节 · ${Math.round(comp.duration_sec)}s · ${privacyLabel(effectivePrivacy)}`,
      toneClass: 'border-sky-200 bg-sky-50 text-sky-700',
      effectivePrivacy,
    };
  }

  return {
    label: '文件待重合成',
    detail: '本地 MP4 文件尚未就绪，请在制作与渲染页重新生成',
    toneClass: 'border-amber-200 bg-amber-50 text-amber-700',
    effectivePrivacy,
  };
}

export function buildCalendarEntries(params: {
  videos: VideoRecord[];
  compilations: CompilationRecord[];
  remoteVideos: RemoteVideo[];
}): CalendarEntry[] {
  const entries: CalendarEntry[] = [];

  for (const v of params.videos) {
    const ms = Date.parse(v.scheduled_at);
    entries.push({
      kind: 'video',
      id: v.id,
      sortTimeMs: Number.isFinite(ms) ? ms : 0,
      displayTimeIso: v.scheduled_at,
      displayTimeLabel: v.quota_deferred ? '配额顺延' : 'UTC+8',
      video: v,
    });
  }

  for (const cmp of params.compilations) {
    const matchedRemote = findMatchedRemoteForCompilation(cmp, params.remoteVideos);
    const ts = getCompilationEffectiveTimestamp(cmp, matchedRemote);
    const ms = Date.parse(ts.iso);
    entries.push({
      kind: 'compilation',
      id: cmp.id,
      sortTimeMs: Number.isFinite(ms) ? ms : 0,
      displayTimeIso: ts.iso,
      displayTimeLabel: ts.label,
      compilation: cmp,
      matchedRemote,
    });
  }

  return entries.sort((a, b) => b.sortTimeMs - a.sortTimeMs);
}

export function filterCalendarEntries(
  entries: CalendarEntry[],
  opts: {
    statusFilter: CalendarStatusFilter;
    searchQuery: string;
    remoteVideos: RemoteVideo[];
  }
): CalendarEntry[] {
  const { statusFilter, searchQuery, remoteVideos } = opts;
  const trimmed = searchQuery.trim();

  return entries.filter((entry) => {
    if (entry.kind === 'video') {
      const v = entry.video;
      const hasRealYt = Boolean(
        v.yt_video_id && !(v.state === 'failed' && v.yt_video_id.startsWith('YT_'))
      );
      if (statusFilter === 'pending' && (hasRealYt || v.state === 'failed' || v.state === 'withdrawn')) {
        return false;
      }
      if (statusFilter === 'uploaded' && !hasRealYt) {
        return false;
      }
      if (statusFilter === 'failed' && v.state !== 'failed') {
        return false;
      }
      if (!trimmed) return true;
      return matchesSearchTokens(
        trimmed,
        [v.title, v.yt_video_id],
        [
          { prefix: '排期', id: v.id },
          { prefix: '规格', id: v.spec_id },
          { prefix: '渲染', id: v.render_id },
        ]
      );
    }

    const cmp = entry.compilation;
    const uploaded = isCompilationUploaded(cmp, remoteVideos);
    if (statusFilter === 'pending' && uploaded) return false;
    if (statusFilter === 'uploaded' && !uploaded) return false;
    if (statusFilter === 'failed') return false;
    if (!trimmed) return true;
    return matchesSearchTokens(
      trimmed,
      [
        cmp.title,
        cmp.yt_video_id ?? entry.matchedRemote?.yt_video_id,
        '16:9',
        '合集',
        ...cmp.chapters.map((ch) => ch.title),
      ],
      [{ prefix: '合集', id: cmp.id }]
    );
  });
}

export function isCalendarEntryOnDay(entry: CalendarEntry, dayKey: string): boolean {
  return toUtc8WallDateKey(entry.displayTimeIso) === dayKey;
}
