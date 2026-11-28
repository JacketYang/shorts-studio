import type { AiProviderType, ThinkingLevel } from '../domain/types.ts';

export type AiTaskStatus = 'running' | 'completed' | 'failed';

export interface AiTaskSnapshot<T = unknown> {
  id: string;
  kind: string;
  provider: AiProviderType;
  model: string;
  thinking_level: ThinkingLevel;
  status: AiTaskStatus;
  started_at: string;
  finished_at?: string;
  elapsed_ms: number;
  result?: T;
  error?: string;
}

interface StoredAiTask<T = unknown> {
  id: string;
  kind: string;
  provider: AiProviderType;
  model: string;
  thinking_level: ThinkingLevel;
  status: AiTaskStatus;
  started_at: string;
  started_ms: number;
  finished_at?: string;
  finished_ms?: number;
  result?: T;
  error?: string;
}

export class AiTaskRunner {
  private readonly tasks = new Map<string, StoredAiTask>();
  private readonly ttlMs: number;

  constructor(ttlMs = 20 * 60_000) {
    this.ttlMs = ttlMs;
  }

  private pruneExpired() {
    const now = Date.now();
    for (const [id, task] of this.tasks.entries()) {
      const ref = task.finished_ms ?? task.started_ms;
      if (now - ref > this.ttlMs) {
        this.tasks.delete(id);
      }
    }
  }

  startTask<T>(
    meta: {
      kind: string;
      provider: AiProviderType;
      model: string;
      thinking_level: ThinkingLevel;
    },
    work: () => Promise<T>
  ): AiTaskSnapshot<T> {
    this.pruneExpired();
    const id = `aitask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const nowMs = Date.now();
    const record: StoredAiTask<T> = {
      id,
      kind: meta.kind,
      provider: meta.provider,
      model: meta.model,
      thinking_level: meta.thinking_level,
      status: 'running',
      started_at: new Date(nowMs).toISOString(),
      started_ms: nowMs,
    };
    this.tasks.set(id, record as StoredAiTask);

    void Promise.resolve()
      .then(work)
      .then(
        (result) => {
          const doneMs = Date.now();
          record.status = 'completed';
          record.finished_at = new Date(doneMs).toISOString();
          record.finished_ms = doneMs;
          record.result = result;
        },
        (err: unknown) => {
          const doneMs = Date.now();
          record.status = 'failed';
          record.finished_at = new Date(doneMs).toISOString();
          record.finished_ms = doneMs;
          record.error = err instanceof Error ? err.message : 'AI 后台任务执行失败';
        }
      );

    return this.toSnapshot(record);
  }

  getTask(id: string): AiTaskSnapshot | null {
    this.pruneExpired();
    const record = this.tasks.get(id);
    if (!record) return null;
    return this.toSnapshot(record);
  }

  private toSnapshot<T>(record: StoredAiTask<T>): AiTaskSnapshot<T> {
    const endMs = record.finished_ms ?? Date.now();
    return {
      id: record.id,
      kind: record.kind,
      provider: record.provider,
      model: record.model,
      thinking_level: record.thinking_level,
      status: record.status,
      started_at: record.started_at,
      finished_at: record.finished_at,
      elapsed_ms: Math.max(0, endMs - record.started_ms),
      result: record.result,
      error: record.error,
    };
  }
}
