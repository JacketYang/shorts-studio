import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDailyTodoPlan,
  buildDeterministicCommentReply,
  toUtc8DateKey,
} from './daily-todo.ts';
import type { CommentRecord, RemoteVideo, SpecRecord, VideoRecord } from './types.ts';

test('toUtc8DateKey respects Asia/Shanghai UTC+8 midnight boundary', () => {
  // 2026-12-05T15:59:00Z = 2026-12-05 23:59 UTC+8
  assert.equal(toUtc8DateKey('2026-12-05T15:59:00.000Z'), '2026-12-05');
  // 2026-12-05T16:01:00Z = 2026-12-06 00:01 UTC+8
  assert.equal(toUtc8DateKey('2026-12-05T16:01:00.000Z'), '2026-12-06');
});

test('buildDeterministicCommentReply generates tailored zero-AI replies for questions, moments, and praise', () => {
  const songQ = buildDeterministicCommentReply({
    author: 'MusicFan',
    video_title: '20 Balls Play Canon in D',
    text: 'What is the name of this song?',
  });
  assert.match(songQ.text, /Canon in D/);
  assert.equal(songQ.intentTagZh, '询问曲目');

  const momentC = buildDeterministicCommentReply({
    author: 'PhaseWatcher',
    video_title: '20 Pendulums',
    text: 'The alignment at 0:18 gave me chills!',
  });
  assert.equal(momentC.intentTagZh, '高光时刻');
  assert.ok(momentC.text.length > 20);

  const praiseC = buildDeterministicCommentReply({
    author: 'ChillViewer',
    video_title: 'Falling Spheres',
    text: 'So satisfying and relaxing!',
  });
  assert.equal(praiseC.intentTagZh, '正向夸赞');
});

test('buildDailyTodoPlan prioritizes scheduled videos, fallback review recommendations, and inbox comments', () => {
  const nowMs = Date.parse('2026-12-05T10:00:00.000Z'); // 18:00 UTC+8 on 2026-12-05

  const scheduledVid: VideoRecord = {
    id: 'vid-sched-1',
    channel_id: 'ch-1',
    spec_id: 'spec-1',
    render_id: 'rnd-1',
    yt_video_id: null,
    idempotency_key: 'idem-sched-1',
    scheduled_at: '2026-12-05T12:00:00.000Z', // 20:00 UTC+8 today
    published_at: null,
    state: 'scheduled',
    privacy: 'public',
    title: '15 Pendulums Align at 22 Seconds',
    description: 'desc',
    first_comment: 'Wait for 0:18',
    first_comment_posted: false,
    quota_deferred: false,
  };

  const comments: CommentRecord[] = [
    {
      id: 'cmt-1',
      channel_id: 'ch-1',
      yt_comment_id: 'yt-c-1',
      yt_video_id: 'YT_1',
      video_title: '20 Balls Play Canon in D',
      author: 'Alex',
      text: 'How did you sync every bounce to Canon in D?',
      is_reply_to_first_comment: false,
      is_question: true,
      created_at: '2026-12-05T08:00:00.000Z',
      status: 'inbox',
      priority_score: 92,
      ai_draft: '',
    },
    {
      id: 'cmt-replied',
      channel_id: 'ch-1',
      yt_comment_id: 'yt-c-2',
      yt_video_id: 'YT_1',
      video_title: '20 Balls Play Canon in D',
      author: 'Bob',
      text: 'Nice!',
      is_reply_to_first_comment: false,
      is_question: false,
      created_at: '2026-12-04T08:00:00.000Z',
      status: 'replied',
      priority_score: 50,
    },
  ];

  const plan = buildDailyTodoPlan({
    oauthConnected: true,
    lastSyncedAt: '2026-12-05T09:00:00.000Z',
    autoSyncEnabled: true,
    remoteVideos: [] as RemoteVideo[],
    specs: [] as SpecRecord[],
    renders: [],
    videos: [scheduledVid],
    compilations: [],
    comments,
    quota: { remaining_units: 10000, daily_limit: 10000 },
    nowMs,
  });

  assert.equal(plan.dateUtc8, '2026-12-05');
  assert.equal(plan.publishItems.length, 1);
  assert.equal(plan.publishItems[0].id, 'vid-sched-1');
  assert.equal(plan.publishItems[0].scheduledToday, true);
  assert.equal(plan.totalInboxComments, 1);
  assert.equal(plan.commentItems[0].id, 'cmt-1');
  assert.match(plan.commentItems[0].defaultReply, /Canon in D|physics|deterministic/i);
  // Sync happened 1h ago today -> sync checkpoint is already done
  const syncOp = plan.opsItems.find((o) => o.id === 'sync_channel_metrics');
  assert.equal(syncOp?.done, true);
});

test('buildDailyTodoPlan excludes already-public remote videos from publishItems and excludes owner self-posted first-comments', () => {
  const nowMs = Date.parse('2026-12-05T10:00:00.000Z');
  const alreadyUploadedVideo: VideoRecord = {
    id: 'vid-already-1',
    channel_id: 'ch-1',
    spec_id: 'spec-already-1',
    render_id: 'rnd-already-1',
    yt_video_id: null, // e.g. semi-manual or uploaded before sync linked ID
    idempotency_key: 'idem-already-1',
    scheduled_at: '2026-12-04T12:00:00.000Z',
    published_at: null,
    state: 'scheduled',
    privacy: 'private',
    title: '16 Pendulums Synced Live',
    description: 'desc',
    first_comment: 'Which pendulum hits first? Watch 0:19!',
    first_comment_posted: true,
    quota_deferred: false,
  };

  const syncedPublicRemote: RemoteVideo = {
    id: 'rv-ch-1-abc',
    channel_id: 'ch-1',
    yt_video_id: 'abcRealYtId1',
    title: '16 Pendulums Synced Live #shorts',
    published_at: '2026-12-05T04:00:00.000Z',
    privacy: 'public',
    duration_sec: 25,
    is_legacy: false,
    series_tag: 'pendulum',
    views: 520,
    engaged_views: 300,
    avg_view_pct: 90,
    avg_view_sec: 22,
    stayed_to_watch_pct: 58,
    stayed_is_estimated: false,
    likes: 20,
    comments: 2,
    shares: 1,
    subs_gained: 2,
    subs_lost: 0,
    watch_hours: 3.1,
    last_synced: '2026-12-05T09:00:00.000Z',
  };

  const comments: CommentRecord[] = [
    {
      id: 'cmt-owner-by-name',
      channel_id: 'ch-1',
      yt_comment_id: 'yt-owner-1',
      yt_video_id: 'abcRealYtId1',
      video_title: '16 Pendulums Synced Live',
      author: '@PhysicsMusicLab',
      text: 'Random pinned note from channel',
      is_reply_to_first_comment: false,
      is_question: false,
      created_at: '2026-12-05T05:00:00.000Z',
      status: 'inbox',
      priority_score: 50,
    },
    {
      id: 'cmt-owner-by-text',
      channel_id: 'ch-1',
      yt_comment_id: 'yt-owner-2',
      yt_video_id: 'abcRealYtId1',
      video_title: '16 Pendulums Synced Live',
      author: 'Old Handle Name',
      text: 'Which pendulum hits first? Watch 0:19!',
      is_reply_to_first_comment: false,
      is_question: true,
      created_at: '2026-12-05T05:05:00.000Z',
      status: 'inbox',
      priority_score: 80,
    },
    {
      id: 'cmt-viewer-reply',
      channel_id: 'ch-1',
      yt_comment_id: 'yt-viewer-1',
      yt_video_id: 'abcRealYtId1',
      video_title: '16 Pendulums Synced Live',
      author: '@curious_viewer',
      text: 'The middle wave at 0:19 was insane!',
      is_reply_to_first_comment: true,
      is_question: false,
      created_at: '2026-12-05T06:00:00.000Z',
      status: 'inbox',
      priority_score: 100,
    },
  ];

  const plan = buildDailyTodoPlan({
    oauthConnected: true,
    channelTitle: 'PhysicsMusicLab',
    lastSyncedAt: '2026-12-05T09:00:00.000Z',
    remoteVideos: [syncedPublicRemote],
    specs: [] as SpecRecord[],
    renders: [],
    videos: [alreadyUploadedVideo],
    compilations: [],
    comments,
    quota: { remaining_units: 10000, daily_limit: 10000 },
    nowMs,
  });

  // Already-public video must NOT appear in pending publishItems, and SHOULD appear in publishedToday
  assert.equal(plan.publishItems.length, 0);
  assert.equal(plan.publishedToday.length, 1);
  assert.equal(plan.publishedToday[0].ytVideoId, 'abcRealYtId1');

  // Owner's own first-comments must be filtered out; only viewer reply remains
  assert.equal(plan.totalInboxComments, 1);
  assert.equal(plan.commentItems[0].id, 'cmt-viewer-reply');
});

