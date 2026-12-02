import assert from 'node:assert/strict';
import test from 'node:test';
import { createSeedDatabase, idempotentUploadVideo } from './store.ts';
import {
  checkRealVideoAlreadyUploaded,
  reconcileStaleUploadingVideos,
  UploadTaskRunner,
} from './upload-tasks.ts';

test('UploadTaskRunner deduplicates concurrent clicks for the same target_key', async () => {
  const runner = new UploadTaskRunner(60_000);
  let executions = 0;
  let release!: (val: { ytVideoId: string }) => void;

  const first = runner.startOrReuseTask(
    'video:vid-1',
    'video_publish',
    '初始化',
    (setPhase) =>
      new Promise<{ ytVideoId: string }>((resolve) => {
        executions++;
        setPhase('正在向 YouTube 上传视频分片…');
        release = resolve;
      })
  );

  assert.equal(first.reused, false);
  assert.equal(first.task.status, 'running');
  await Promise.resolve();
  assert.equal(executions, 1);

  const second = runner.startOrReuseTask('video:vid-1', 'video_publish', '重复发起', async () => {
    executions++;
    return { ytVideoId: 'SHOULD_NOT_RUN' };
  });

  assert.equal(second.reused, true);
  assert.equal(second.task.id, first.task.id);
  assert.equal(executions, 1);
  assert.equal(runner.getActiveTaskForTarget('video:vid-1')?.id, first.task.id);

  release({ ytVideoId: 'ytReal123' });
  await new Promise((r) => setTimeout(r, 15));

  const done = runner.getTask(first.task.id);
  assert.equal(done?.status, 'completed');
  assert.deepEqual(done?.result, { ytVideoId: 'ytReal123' });
  assert.equal(runner.getActiveTaskForTarget('video:vid-1'), null);
});

test('checkRealVideoAlreadyUploaded blocks duplicate uploads across published, scheduled, and semi_manual_pending', () => {
  const db = structuredClone(createSeedDatabase());
  const baseVideo = structuredClone(db.videos[0]);

  baseVideo.yt_video_id = null;
  baseVideo.state = 'semi_manual_pending';
  assert.equal(checkRealVideoAlreadyUploaded(baseVideo), null);

  baseVideo.yt_video_id = 'dQw4w9WgXcQ';
  for (const state of ['published', 'scheduled', 'semi_manual_pending', 'uploading', 'failed'] as const) {
    baseVideo.state = state;
    const guard = checkRealVideoAlreadyUploaded(baseVideo);
    assert.ok(guard, `Expected duplicate guard to block state=${state} when real yt_video_id exists`);
    assert.match(guard.note, /dQw4w9WgXcQ/);
  }

  // Simulated 90% drop uses synthetic YT_* + state=failed and remains recoverable
  baseVideo.yt_video_id = 'YT_SIM123';
  baseVideo.state = 'failed';
  assert.equal(checkRealVideoAlreadyUploaded(baseVideo), null);
});

test('idempotentUploadVideo prevents duplicate quota burn when semi_manual_pending already has yt_video_id', () => {
  const db = structuredClone(createSeedDatabase());
  const v = db.videos[0];
  v.yt_video_id = 'REAL_YT_001';
  v.state = 'semi_manual_pending';
  const beforeLedger = db.quota_ledger.length;

  const res = idempotentUploadVideo(db, v.id, false, { kind: 'public_now' });
  assert.equal(res.alreadyExisted, true);
  assert.equal(res.quotaCharged, 0);
  assert.equal(res.video.yt_video_id, 'REAL_YT_001');
  assert.equal(db.quota_ledger.length, beforeLedger);
});

test('reconcileStaleUploadingVideos repairs stuck uploading records cleanly', () => {
  const db = structuredClone(createSeedDatabase());
  const v0 = db.videos[0];
  v0.state = 'uploading';
  v0.yt_video_id = null;

  const v1 = {
    ...structuredClone(v0),
    id: 'vid-uploading-2',
    state: 'uploading' as const,
    yt_video_id: 'REAL_YT_999',
    privacy: 'private' as const,
  };
  db.videos.push(v1);

  const fixed = reconcileStaleUploadingVideos(db);
  assert.equal(fixed, 2);
  assert.equal(v0.state, 'failed');
  assert.equal(v1.state, 'semi_manual_pending');
});
