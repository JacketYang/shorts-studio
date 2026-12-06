import type { StudioDatabase } from './store.ts';
import type { VideoRecord } from '../domain/types.ts';
import { formatSubprocessError } from './ffmpeg-stitch.ts';

export type UploadTaskStatus = 'running' | 'completed' | 'failed';
export type UploadTaskKind = 'video_publish' | 'compilation_publish' | 'compilation_build';

export interface UploadTaskSnapshot<T = unknown> {
  id: string;
  target_key: string;
  kind: UploadTaskKind;
  status: UploadTaskStatus;
  phase: string;
  started_at: string;
  finished_at?: string;
  elapsed_ms: number;
  result?: T;
  error?: string;
}

interface StoredUploadTask<T = unknown> {
  id: string;
  target_key: string;
  kind: UploadTaskKind;
  status: UploadTaskStatus;
  phase: string;
  started_at: string;
  started_ms: number;
  finished_at?: string;
  finished_ms?: number;
  result?: T;
  error?: string;
}

export class UploadTaskRunner {
  private readonly tasks = new Map<string, StoredUploadTask>();
  private readonly inFlightByTarget = new Map<string, string>();
  private readonly latestByTarget = new Map<string, string>();
  private readonly ttlMs: number;

  constructor(ttlMs = 30 * 60_000) {
    this.ttlMs = ttlMs;
  }

  private pruneExpired() {
    const now = Date.now();
    for (const [id, task] of this.tasks.entries()) {
      const ref = task.finished_ms ?? task.started_ms;
      if (now - ref > this.ttlMs) {
        this.tasks.delete(id);
        if (this.inFlightByTarget.get(task.target_key) === id) {
          this.inFlightByTarget.delete(task.target_key);
        }
        if (this.latestByTarget.get(task.target_key) === id) {
          this.latestByTarget.delete(task.target_key);
        }
      }
    }
  }

  getActiveTaskForTarget(targetKey: string): UploadTaskSnapshot | null {
    this.pruneExpired();
    const id = this.inFlightByTarget.get(targetKey);
    if (!id) return null;
    const task = this.tasks.get(id);
    if (!task || task.status !== 'running') {
      this.inFlightByTarget.delete(targetKey);
      return null;
    }
    return this.toSnapshot(task);
  }

  getLatestTaskForTarget(targetKey: string): UploadTaskSnapshot | null {
    this.pruneExpired();
    const id = this.latestByTarget.get(targetKey);
    if (!id) return null;
    const task = this.tasks.get(id);
    return task ? this.toSnapshot(task) : null;
  }

  startOrReuseTask<T>(
    targetKey: string,
    kind: UploadTaskKind,
    initialPhase: string,
    work: (setPhase: (phase: string) => void) => Promise<T>
  ): { task: UploadTaskSnapshot<T>; reused: boolean } {
    const existing = this.getActiveTaskForTarget(targetKey);
    if (existing) {
      return { task: existing as UploadTaskSnapshot<T>, reused: true };
    }

    this.pruneExpired();
    const id = `uptask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const nowMs = Date.now();
    const record: StoredUploadTask<T> = {
      id,
      target_key: targetKey,
      kind,
      status: 'running',
      phase: initialPhase,
      started_at: new Date(nowMs).toISOString(),
      started_ms: nowMs,
    };
    this.tasks.set(id, record as StoredUploadTask);
    this.inFlightByTarget.set(targetKey, id);
    this.latestByTarget.set(targetKey, id);

    const setPhase = (phase: string) => {
      if (record.status === 'running') {
        record.phase = phase;
      }
    };

    void Promise.resolve()
      .then(() => work(setPhase))
      .then(
        (result) => {
          const doneMs = Date.now();
          record.status = 'completed';
          record.phase = kind === 'compilation_build' ? '16:9 成片合成与入库完成' : '上传与状态保存完成';
          record.finished_at = new Date(doneMs).toISOString();
          record.finished_ms = doneMs;
          record.result = result;
        },
        (err: unknown) => {
          const doneMs = Date.now();
          record.status = 'failed';
          record.phase = kind === 'compilation_build' ? '合成失败' : '上传失败';
          record.finished_at = new Date(doneMs).toISOString();
          record.finished_ms = doneMs;
          const rawMsg = err instanceof Error ? err.message : '后台任务执行失败';
          const looksLikeSubprocessDump =
            /Command failed:|ffmpeg version|-filter_complex|configuration:\s+--/i.test(rawMsg);
          record.error = looksLikeSubprocessDump
            ? formatSubprocessError(err, kind === 'compilation_build' ? '16:9 拼接失败' : '后台任务执行失败')
            : rawMsg.length > 420
              ? `${rawMsg.slice(0, 417)}…`
              : rawMsg;
        }
      )
      .finally(() => {
        if (this.inFlightByTarget.get(targetKey) === id) {
          this.inFlightByTarget.delete(targetKey);
        }
      });

    return { task: this.toSnapshot(record), reused: false };
  }

  getTask(id: string): UploadTaskSnapshot | null {
    this.pruneExpired();
    const record = this.tasks.get(id);
    if (!record) return null;
    return this.toSnapshot(record);
  }

  private toSnapshot<T>(record: StoredUploadTask<T>): UploadTaskSnapshot<T> {
    const endMs = record.finished_ms ?? Date.now();
    return {
      id: record.id,
      target_key: record.target_key,
      kind: record.kind,
      status: record.status,
      phase: record.phase,
      started_at: record.started_at,
      finished_at: record.finished_at,
      elapsed_ms: Math.max(0, endMs - record.started_ms),
      result: record.result,
      error: record.error,
    };
  }
}

/**
 * 严格的防重复上传检查：
 * 只要 video 已经拿到真实的 YouTube 视频 ID（无论是 published、scheduled 还是 semi_manual_pending），
 * 一律拦截重复上传，避免网关超时或误点两次导致同一条视频被传两次到频道。
 * 仅保留 `failed` 且为模拟断网 (`YT_...`) 的测试恢复通路。
 */
export function checkRealVideoAlreadyUploaded(video: VideoRecord): { note: string } | null {
  if (!video.yt_video_id) return null;
  if (video.state === 'failed' && video.yt_video_id.startsWith('YT_')) {
    return null;
  }
  if (video.state === 'scheduled') {
    return {
      note: `该视频已上传并交给 YouTube 定时发布（ID: ${video.yt_video_id} · ${video.scheduled_at}），已阻止重复上传`,
    };
  }
  if (video.state === 'semi_manual_pending') {
    return {
      note: `该视频已真实上传至 YouTube（ID: ${video.yt_video_id} · 当前私享待公开），已阻止重复上传；请使用「校验公开」或在 YouTube Studio 查看`,
    };
  }
  if (video.state === 'uploading') {
    return {
      note: `该视频已关联远端 ID（${video.yt_video_id}），无需重复上传`,
    };
  }
  return {
    note: `该视频已上传至 YouTube（ID: ${video.yt_video_id}），已阻止重复上传`,
  };
}

/**
 * 清理因服务异常重启遗留的 `uploading` 僵尸状态，避免按钮永久锁死。
 */
export function reconcileStaleUploadingVideos(
  db: StudioDatabase,
  hasActiveTask?: (videoId: string) => boolean
): number {
  let repaired = 0;
  for (const v of db.videos) {
    if (v.state !== 'uploading') continue;
    if (hasActiveTask?.(v.id)) continue;
    if (v.yt_video_id && !v.yt_video_id.startsWith('YT_')) {
      v.state = v.privacy === 'public' ? 'published' : 'semi_manual_pending';
      v.error_message =
        v.state === 'published'
          ? null
          : '检测到上次上传已获得 YouTube 视频 ID，已自动修复状态并防止重复上传。';
    } else {
      v.state = 'failed';
      v.error_message = '上次上传在服务重启前未完成，可安全重新点击发布。';
    }
    repaired++;
  }
  return repaired;
}
