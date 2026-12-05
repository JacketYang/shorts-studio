import type {
  Channel,
  CompilationRecord,
  RemoteVideo,
  SpecRecord,
  VideoRecord,
} from './types.ts';
import { normalizeTitleKey } from '../workbench/reconcile.ts';

export interface ReconcileLocalDatabase {
  channels: Channel[];
  remote_videos: RemoteVideo[];
  specs: SpecRecord[];
  videos: VideoRecord[];
  compilations: CompilationRecord[];
}

export interface ReconcileLocalSummary {
  updatedVideos: number;
  updatedSpecs: number;
  updatedCompilations: number;
}

/**
 * Reconciles local queued/scheduled/failed VideoRecords, SpecRecords, and CompilationRecords
 * against already-synced real RemoteVideos from YouTube, so channel data sync automatically
 * reflects published state without requiring manual per-video "verify-public" clicks.
 */
export function reconcileChannelRecordsWithRemote(
  db: ReconcileLocalDatabase,
  channelId: string
): ReconcileLocalSummary {
  const realRemotes = db.remote_videos.filter(
    (rv) => rv.channel_id === channelId && !rv.yt_video_id.startsWith('YT_')
  );
  if (realRemotes.length === 0) {
    return { updatedVideos: 0, updatedSpecs: 0, updatedCompilations: 0 };
  }

  const remoteByYtId = new Map<string, RemoteVideo>();
  const remotesByTitleKey = new Map<string, RemoteVideo[]>();
  for (const rv of realRemotes) {
    remoteByYtId.set(rv.yt_video_id, rv);
    const key = normalizeTitleKey(rv.title);
    if (key) {
      const list = remotesByTitleKey.get(key) ?? [];
      list.push(rv);
      remotesByTitleKey.set(key, list);
    }
  }

  const findUniqueTitleMatch = (title: string): RemoteVideo | undefined => {
    const key = normalizeTitleKey(title);
    if (!key) return undefined;
    const list = remotesByTitleKey.get(key);
    if (!list || list.length === 0) return undefined;
    // Prefer public video if multiple uploads shared title, else single match
    const publicOne = list.find((r) => r.privacy === 'public');
    if (publicOne) return publicOne;
    return list.length === 1 ? list[0] : list[0];
  };

  let updatedVideos = 0;
  let updatedSpecs = 0;
  let updatedCompilations = 0;

  const channel: Channel | undefined = db.channels.find((c) => c.id === channelId);
  const specMap = new Map(
    db.specs.filter((s) => s.channel_id === channelId).map((s) => [s.id, s])
  );

  for (const v of db.videos) {
    if (v.channel_id !== channelId || v.state === 'withdrawn') continue;

    const realYtId = v.yt_video_id && !v.yt_video_id.startsWith('YT_') ? v.yt_video_id : null;
    const rv = (realYtId ? remoteByYtId.get(realYtId) : undefined) ?? findUniqueTitleMatch(v.title);
    if (!rv) continue;

    let changed = false;
    if (!v.yt_video_id || v.yt_video_id.startsWith('YT_')) {
      v.yt_video_id = rv.yt_video_id;
      changed = true;
    }

    if (v.privacy !== rv.privacy) {
      v.privacy = rv.privacy;
      changed = true;
    }

    if (rv.privacy === 'public' || rv.privacy === 'unlisted') {
      if (v.state !== 'published') {
        v.state = 'published';
        changed = true;
      }
      if (!v.published_at) {
        v.published_at = rv.published_at;
        changed = true;
      }
      if (v.error_message) {
        v.error_message = null;
        changed = true;
      }
      if (rv.privacy === 'public' && channel) {
        channel.api_audit_verified = true;
        if (channel.status === 'audit_pending') channel.status = 'connected';
      }
      const parentSpec = specMap.get(v.spec_id);
      if (parentSpec && parentSpec.status !== 'published' && parentSpec.status !== 'measured') {
        parentSpec.status = 'published';
        parentSpec.updated_at = rv.published_at || new Date().toISOString();
        updatedSpecs++;
      }
    } else if (rv.privacy === 'private' && (v.state === 'failed' || v.state === 'semi_manual_pending')) {
      v.state = 'scheduled';
      v.error_message = null;
      changed = true;
    }

    if (changed) updatedVideos++;
  }

  // Also mark specs that already match a real public remote video even if VideoRecord is absent
  const activeVideoBySpec = new Set(
    db.videos.filter((v) => v.channel_id === channelId && v.state !== 'withdrawn').map((v) => v.spec_id)
  );
  for (const sp of specMap.values()) {
    if (sp.status === 'published' || sp.status === 'measured' || sp.status === 'rejected') continue;
    if (activeVideoBySpec.has(sp.id)) continue;
    const rv = findUniqueTitleMatch(sp.spec.publish.title);
    if (rv && rv.privacy === 'public') {
      sp.status = 'published';
      sp.updated_at = rv.published_at || new Date().toISOString();
      updatedSpecs++;
    }
  }

  // Reconcile 16:9 / 9:16 Compilations as well
  for (const cmp of db.compilations) {
    if (cmp.channel_id !== channelId) continue;
    const rv =
      (cmp.yt_video_id && !cmp.yt_video_id.startsWith('YT_')
        ? remoteByYtId.get(cmp.yt_video_id)
        : undefined) ?? findUniqueTitleMatch(cmp.title);
    if (!rv) continue;

    let cmpChanged = false;
    if (!cmp.yt_video_id || cmp.yt_video_id.startsWith('YT_')) {
      cmp.yt_video_id = rv.yt_video_id;
      cmpChanged = true;
    }
    if (cmp.privacy !== rv.privacy) {
      cmp.privacy = rv.privacy;
      cmpChanged = true;
    }
    if (rv.privacy === 'public' && !cmp.published_at) {
      cmp.published_at = rv.published_at;
      cmpChanged = true;
    }
    if (cmpChanged) updatedCompilations++;
  }

  return { updatedVideos, updatedSpecs, updatedCompilations };
}

export function isOwnerAuthoredComment(params: {
  author: string;
  text: string;
  isReplyToFirstComment?: boolean;
  channelTitle?: string;
  channelHandle?: string;
  postedFirstComments?: Set<string>;
}): boolean {
  if (params.isReplyToFirstComment) {
    // Reply to owner's first comment is from a viewer (unless author matches owner handle)
    const normAuthor = params.author.trim().toLowerCase().replace(/^@/, '');
    const normHandle = (params.channelHandle ?? '').trim().toLowerCase().replace(/^@/, '');
    const normTitle = (params.channelTitle ?? '').trim().toLowerCase().replace(/^@/, '');
    if (normAuthor && ((normHandle && normAuthor === normHandle) || (normTitle && normAuthor === normTitle))) {
      return true;
    }
    return false;
  }

  const normAuthor = params.author.trim().toLowerCase().replace(/^@/, '');
  const normHandle = (params.channelHandle ?? '').trim().toLowerCase().replace(/^@/, '');
  const normTitle = (params.channelTitle ?? '').trim().toLowerCase().replace(/^@/, '');

  if (normAuthor && ((normHandle && normAuthor === normHandle) || (normTitle && normAuthor === normTitle))) {
    return true;
  }

  if (params.postedFirstComments && params.postedFirstComments.size > 0) {
    const normText = params.text.replace(/\s+/g, ' ').trim().toLowerCase();
    if (normText && params.postedFirstComments.has(normText)) {
      return true;
    }
  }

  return false;
}
