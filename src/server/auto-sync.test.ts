import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applySyncScheduleUpdate,
  computeNextSyncAt,
  isChannelSyncDue,
  normalizeRunsPerDay,
  normalizeSyncSchedule,
  RECOMMENDED_AUTO_SYNC_RUNS_PER_DAY,
  recordAutoSyncOutcome,
} from './auto-sync.ts';

test('normalizeRunsPerDay snaps to supported cadences and defaults to recommended 3/day', () => {
  assert.equal(RECOMMENDED_AUTO_SYNC_RUNS_PER_DAY, 3);
  assert.equal(normalizeRunsPerDay(undefined), 3);
  assert.equal(normalizeRunsPerDay(3), 3);
  assert.equal(normalizeRunsPerDay(4), 4);
  assert.equal(normalizeRunsPerDay(5), 4);
  assert.equal(normalizeRunsPerDay(10), 6);
  assert.equal(normalizeRunsPerDay(0), 1);
});

test('applySyncScheduleUpdate calculates interval_hours and next_auto_sync_at accurately', () => {
  const now = new Date('2026-12-05T08:00:00.000Z');
  const enabled3 = applySyncScheduleUpdate(undefined, { enabled: true, runs_per_day: 3 }, { now });
  assert.equal(enabled3.enabled, true);
  assert.equal(enabled3.runs_per_day, 3);
  assert.equal(enabled3.interval_hours, 8);
  assert.equal(enabled3.next_auto_sync_at, '2026-12-05T16:00:00.000Z');

  // When an earlier sync already fell within the interval window, respect anchor + interval
  const anchored = applySyncScheduleUpdate(
    { ...enabled3, last_auto_sync_at: '2026-12-05T06:00:00.000Z' },
    { enabled: true, runs_per_day: 3 },
    { now },
  );
  assert.equal(anchored.next_auto_sync_at, '2026-12-05T14:00:00.000Z');

  // Disabling clears next_auto_sync_at
  const disabled = applySyncScheduleUpdate(anchored, { enabled: false }, { now });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.next_auto_sync_at, null);
  assert.equal(computeNextSyncAt(disabled, now), null);
});

test('isChannelSyncDue checks oauth status, pause flags, and next_auto_sync_at boundary', () => {
  const now = new Date('2026-12-05T12:00:00.000Z');
  const sched = normalizeSyncSchedule({
    enabled: true,
    runs_per_day: 3,
    next_auto_sync_at: '2026-12-05T11:59:00.000Z',
  });

  // Due when active + OAuth connected + next_auto_sync_at <= now
  assert.equal(
    isChannelSyncDue(
      { status: 'connected', oauth_connected: true, oauth_refresh_token_enc: 'enc-token', sync_schedule: sched },
      now,
    ),
    true,
  );

  // Blocked without OAuth / refresh token
  assert.equal(
    isChannelSyncDue(
      { status: 'connected', oauth_connected: false, oauth_refresh_token_enc: undefined, sync_schedule: sched },
      now,
    ),
    false,
  );

  // Blocked when paused or reauth_required
  assert.equal(
    isChannelSyncDue(
      { status: 'paused', oauth_connected: true, oauth_refresh_token_enc: 'enc-token', sync_schedule: sched },
      now,
    ),
    false,
  );
  assert.equal(
    isChannelSyncDue(
      { status: 'reauth_required', oauth_connected: true, oauth_refresh_token_enc: 'enc-token', sync_schedule: sched },
      now,
    ),
    false,
  );

  // Not due yet when next_auto_sync_at is in the future
  assert.equal(
    isChannelSyncDue(
      {
        status: 'connected',
        oauth_connected: true,
        oauth_refresh_token_enc: 'enc-token',
        sync_schedule: { ...sched, next_auto_sync_at: '2026-12-05T12:05:00.000Z' },
      },
      now,
    ),
    false,
  );
});

test('recordAutoSyncOutcome records success & error outcomes and rolls next_auto_sync_at forward', () => {
  const start = normalizeSyncSchedule({ enabled: true, runs_per_day: 4 });
  const t1 = new Date('2026-12-05T00:00:00.000Z');
  const okOut = recordAutoSyncOutcome(start, { ok: true, syncedCount: 53, now: t1 });
  assert.equal(okOut.last_auto_sync_at, '2026-12-05T00:00:00.000Z');
  assert.equal(okOut.last_auto_sync_status, 'ok');
  assert.equal(okOut.last_auto_sync_count, 53);
  assert.equal(okOut.last_auto_sync_error, null);
  assert.equal(okOut.next_auto_sync_at, '2026-12-05T06:00:00.000Z');

  const t2 = new Date('2026-12-05T06:01:00.000Z');
  const errOut = recordAutoSyncOutcome(okOut, { ok: false, error: 'Quota temporarily exceeded', now: t2 });
  assert.equal(errOut.last_auto_sync_status, 'error');
  assert.equal(errOut.last_auto_sync_error, 'Quota temporarily exceeded');
  assert.equal(errOut.last_auto_sync_count, 53);
  assert.equal(errOut.next_auto_sync_at, '2026-12-05T12:01:00.000Z');
});
