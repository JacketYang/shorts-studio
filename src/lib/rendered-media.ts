import type {
  CompilationRecord,
  RemoteVideo,
  RenderRecord,
  SpecRecord,
  VideoRecord,
} from '../domain/types.ts';
import { describeSpecPublishStage, mechanicLabel, shortCode } from './studio-display.ts';

export interface RenderedMediaItem {
  key: string;
  kind: 'compilation' | 'short';
  aspect: '16:9' | '9:16';
  id: string;
  shortLabel: string;
  specId?: string;
  specShortLabel?: string;
  title: string;
  subtitle: string;
  durationSec: number;
  fileReady: boolean;
  onDemandReady: boolean;
  fileBytes: number | null;
  ext: 'mp4' | 'webm';
  createdAt: string;
  inlineUrl: string;
  downloadUrl: string;
  ytVideoId: string | null;
  ytPrivacy: string | null;
  stageLabel: string;
  stageToneClass: string;
  chaptersCount?: number;
  chaptersSummary?: string;
  descriptionText?: string;
  thumbnailUrl?: string | null;
  thumbnailUploaded?: boolean;
}

export function formatMediaBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function formatMediaDuration(sec: number): string {
  const whole = Math.max(0, Math.round(sec));
  if (whole < 60) return `${whole}s`;
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export function buildRenderedMediaItems(params: {
  specs: SpecRecord[];
  renders: RenderRecord[];
  compilations: CompilationRecord[];
  videos: VideoRecord[];
  remoteVideos: RemoteVideo[];
}): RenderedMediaItem[] {
  const specMap = new Map(params.specs.map((s) => [s.id, s]));
  const items: RenderedMediaItem[] = [];

  for (const cmp of params.compilations) {
    const fileReady = cmp.file_ready !== false;
    const ytUploaded = Boolean(cmp.yt_video_id);
    items.push({
      key: `cmp:${cmp.id}`,
      kind: 'compilation',
      aspect: cmp.aspect === '9:16' ? '9:16' : '16:9',
      id: cmp.id,
      shortLabel: shortCode('合集', cmp.id),
      title: cmp.title,
      subtitle: `${cmp.chapters.length} 章节 · ${formatMediaDuration(cmp.duration_sec)}`,
      durationSec: cmp.duration_sec,
      fileReady,
      onDemandReady: false,
      fileBytes: cmp.file_bytes ?? null,
      ext: 'mp4',
      createdAt: cmp.created_at,
      inlineUrl: `/api/compilations/${encodeURIComponent(cmp.id)}/mp4?inline=1&v=${encodeURIComponent(cmp.created_at)}`,
      downloadUrl: `/api/compilations/${encodeURIComponent(cmp.id)}/mp4?v=${encodeURIComponent(cmp.created_at)}`,
      ytVideoId: cmp.yt_video_id ?? null,
      ytPrivacy: cmp.privacy ?? null,
      stageLabel: ytUploaded
        ? `YT 已传 (${cmp.privacy ?? 'private'})`
        : fileReady
          ? '16:9 成片就绪'
          : '文件待重新生成',
      stageToneClass: ytUploaded
        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
        : fileReady
          ? 'border-sky-200 bg-sky-50 text-sky-800'
          : 'border-amber-200 bg-amber-50 text-amber-800',
      chaptersCount: cmp.chapters.length,
      chaptersSummary: cmp.chapters.map((c) => `${c.timecode} ${c.title}`).join(' | '),
      descriptionText: cmp.description_text,
      thumbnailUrl: cmp.has_thumbnail
        ? `/api/compilations/${encodeURIComponent(cmp.id)}/thumbnail?v=${encodeURIComponent(cmp.created_at)}`
        : null,
      thumbnailUploaded: Boolean(cmp.thumbnail_uploaded),
    });
  }

  for (const rnd of params.renders) {
    if (rnd.status !== 'completed') continue;
    const hasUploadedOrCachedFile = Boolean(rnd.media_ready || rnd.remote_url);
    if (!hasUploadedOrCachedFile) continue;

    const spec = specMap.get(rnd.spec_id);
    if (!spec) continue;

    const stage = describeSpecPublishStage(spec, params.videos, params.remoteVideos);
    const linkedVideo = params.videos.find((v) => v.render_id === rnd.id || v.spec_id === spec.id);
    const realYtId =
      linkedVideo?.yt_video_id && !linkedVideo.yt_video_id.startsWith('YT_')
        ? linkedVideo.yt_video_id
        : null;

    const engineOrMech = rnd.workbench_meta?.engine
      ? `工坊:${rnd.workbench_meta.engine}`
      : mechanicLabel(spec.spec.axes.mechanic);

    items.push({
      key: `rnd:${rnd.id}`,
      kind: 'short',
      aspect: '9:16',
      id: rnd.id,
      shortLabel: shortCode('渲染', rnd.id),
      specId: spec.id,
      specShortLabel: shortCode('规格', spec.id),
      title: spec.spec.publish.title,
      subtitle: `${engineOrMech} · ${spec.spec.format.duration_sec}s · 差异度 ${rnd.novelty.score}/100`,
      durationSec: spec.spec.format.duration_sec,
      fileReady: true,
      onDemandReady: false,
      fileBytes: rnd.media_bytes ?? null,
      ext: rnd.media_ext ?? 'mp4',
      createdAt: rnd.media_uploaded_at || rnd.ended_at || rnd.started_at,
      inlineUrl: `/api/renders/${encodeURIComponent(rnd.id)}/mp4?inline=1&v=${encodeURIComponent(
        rnd.media_uploaded_at || rnd.ended_at || rnd.started_at
      )}`,
      downloadUrl: `/api/renders/${encodeURIComponent(rnd.id)}/mp4?v=${encodeURIComponent(
        rnd.media_uploaded_at || rnd.ended_at || rnd.started_at
      )}`,
      ytVideoId: realYtId,
      ytPrivacy: linkedVideo?.privacy ?? null,
      stageLabel: stage.label,
      stageToneClass: stage.toneClass,
    });
  }

  return items.sort((a, b) => {
    if (a.fileReady !== b.fileReady) return a.fileReady ? -1 : 1;
    const ta = Date.parse(a.createdAt) || 0;
    const tb = Date.parse(b.createdAt) || 0;
    return tb - ta;
  });
}
