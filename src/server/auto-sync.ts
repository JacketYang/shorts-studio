import type { Channel } from '../domain/types.ts';

export type AutoSyncRunsPerDay = 1 | 2 | 3 | 4 | 6;

export const ALLOWED_AUTO_SYNC_RUNS_PER_DAY: readonly AutoSyncRunsPerDay[] = [1, 2, 3, 4, 6];
export const RECOMMENDED_AUTO_SYNC_RUNS_PER_DAY: AutoSyncRunsPerDay = 3;

export interface ChannelSyncSchedule {
  enabled: boolean;
  runs_per_day: AutoSyncRunsPerDay;
  interval_hours: number;
  last_auto_sync_at: string | null;
  last_auto_sync_status: 'ok' | 'error' | null;
  last_auto_sync_error: string | null;
  last_auto_sync_count?: number | null;
  next_auto_sync_at: string | null;
}

export function normalizeRunsPerDay(raw: unknown): AutoSyncRunsPerDay {
  const num = Number(raw);
  if (!Number.isFinite(num)) return RECOMMENDED_AUTO_SYNC_RUNS_PER_DAY;
  let best: AutoSyncRunsPerDay = RECOMMENDED_AUTO_SYNC_RUNS_PER_DAY;
  let bestDiff = Infinity;
  for (const candidate of ALLOWED_AUTO_SYNC_RUNS_PER_DAY) {
    const diff = Math.abs(candidate - num);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  }
  return best;
}

export function normalizeSyncSchedule(
  raw?: Partial<ChannelSyncSchedule> | null
): ChannelSyncSchedule {
  const runsPerDay = normalizeRunsPerDay(raw?.runs_per_day);
  const intervalHours = Number((24 / runsPerDay).toFixed(2));
  return {
    enabled: Boolean(raw?.enabled),
    runs_per_day: runsPerDay,
    interval_hours: intervalHours,
    last_auto_sync_at: typeof raw?.last_auto_sync_at === 'string' && raw.last_auto_sync_at ? raw.last_auto_sync_at : null,
    last_auto_sync_status: raw?.last_auto_sync_status === 'ok' || raw?.last_auto_sync_status === 'error' ? raw.last_auto_sync_status : null,
    last_auto_sync_error: typeof raw?.last_auto_sync_error === 'string' && raw.last_auto_sync_error ? raw.last_auto_sync_error : null,
    last_auto_sync_count: typeof raw?.last_auto_sync_count === 'number' && Number.isFinite(raw.last_auto_sync_count)
      ? raw.last_auto_sync_count
      : null,
    next_auto_sync_at: typeof raw?.next_auto_sync_at === 'string' && raw.next_auto_sync_at ? raw.next_auto_sync_at : null,
  };
}

export function computeNextSyncAt(
  schedule: Pick<ChannelSyncSchedule, 'enabled' | 'runs_per_day' | 'last_auto_sync_at'>,
  now: Date = new Date(),
  lastSyncedAtFallback?: string | null
): string | null {
  if (!schedule.enabled) return null;
  const intervalMs = (24 / normalizeRunsPerDay(schedule.runs_per_day)) * 3600_000;
  const anchorIso = schedule.last_auto_sync_at || lastSyncedAtFallback || null;
  const anchorMs = anchorIso ? Date.parse(anchorIso) : NaN;
  if (!Number.isNaN(anchorMs)) {
    const targetMs = anchorMs + intervalMs;
    if (targetMs > now.getTime()) {
      return new Date(targetMs).toISOString();
    }
    return new Date(now.getTime() + 60_000).toISOString();
  }
  return new Date(now.getTime() + intervalMs).toISOString();
}

export function applySyncScheduleUpdate(
  current: Partial<ChannelSyncSchedule> | null | undefined,
  patch: { enabled?: boolean; runs_per_day?: unknown },
  options: { now?: Date; lastSyncedAt?: string | null } = {}
): ChannelSyncSchedule {
  const now = options.now ?? new Date();
  const base = normalizeSyncSchedule(current);
  const nextRuns = patch.runs_per_day !== undefined ? normalizeRunsPerDay(patch.runs_per_day) : base.runs_per_day;
  const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : base.enabled;
  const updated: ChannelSyncSchedule = {
    ...base,
    enabled: nextEnabled,
    runs_per_day: nextRuns,
    interval_hours: Number((24 / nextRuns).toFixed(2)),
    next_auto_sync_at: null,
  };
  updated.next_auto_sync_at = computeNextSyncAt(updated, now, options.lastSyncedAt ?? null);
  return updated;
}

export function recordAutoSyncOutcome(
  current: Partial<ChannelSyncSchedule> | null | undefined,
  outcome: { ok: boolean; syncedCount?: number; error?: string; now?: Date }
): ChannelSyncSchedule {
  const now = outcome.now ?? new Date();
  const base = normalizeSyncSchedule(current);
  const intervalMs = (24 / base.runs_per_day) * 3600_000;
  return {
    ...base,
    last_auto_sync_at: now.toISOString(),
    last_auto_sync_status: outcome.ok ? 'ok' : 'error',
    last_auto_sync_error: outcome.ok ? null : (outcome.error ?? '定时同步失败').slice(0, 300),
    last_auto_sync_count: outcome.ok && typeof outcome.syncedCount === 'number' ? outcome.syncedCount : base.last_auto_sync_count ?? null,
    next_auto_sync_at: base.enabled ? new Date(now.getTime() + intervalMs).toISOString() : null,
  };
}

export function isChannelSyncDue(
  channel: Pick<Channel, 'status' | 'oauth_connected' | 'oauth_refresh_token_enc' | 'sync_schedule'>,
  now: Date = new Date()
): boolean {
  if (!channel.oauth_connected || !channel.oauth_refresh_token_enc) return false;
  if (channel.status === 'paused' || channel.status === 'reauth_required') return false;
  const sched = normalizeSyncSchedule(channel.sync_schedule);
  if (!sched.enabled) return false;
  if (!sched.next_auto_sync_at) return true;
  const dueMs = Date.parse(sched.next_auto_sync_at);
  if (Number.isNaN(dueMs)) return true;
  return dueMs <= now.getTime();
}
