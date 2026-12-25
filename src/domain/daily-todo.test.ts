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

test('buildDailyTodoPlan syncs uploaded 16:9 compilation (private or public) into publishedToday and marks todo done', () => {
  const nowMs = Date.parse('2026-12-05T10:00:00.000Z'); // 18:00 UTC+8 on 2026-12-05

  const privateUploadedComp = {
    id: 'cmp-today-priv',
    channel_id: 'ch-1',
    title: 'Pendulum Wave Compilation (3 Chapters)',
    aspect: '16:9' as const,
    render_ids: ['s1', 's2', 's3'],
    duration_sec: 165,
    chapters: [
      { timecode: '00:00', title: 'Wave 1', spec_id: 's1', render_id: 'r1', duration_sec: 55 },
      { timecode: '00:55', title: 'Wave 2', spec_id: 's2', render_id: 'r2', duration_sec: 55 },
      { timecode: '01:50', title: 'Wave 3', spec_id: 's3', render_id: 'r3', duration_sec: 55 },
    ],
    description_text: '00:00 Wave 1',
    file_ready: true,
    file_bytes: 24_000_000,
    yt_video_id: 'realCompId01',
    privacy: 'private' as const,
    uploaded_at: '2026-12-05T08:00:00.000Z',
    published_at: null,
    created_at: '2026-12-04T08:00:00.000Z',
  };

  const planPrivate = buildDailyTodoPlan({
    oauthConnected: true,
    lastSyncedAt: '2026-12-05T09:00:00.000Z',
    remoteVideos: [],
    specs: [],
    renders: [],
    videos: [],
    compilations: [privateUploadedComp],
    comments: [],
    quota: { remaining_units: 8400, daily_limit: 10000 },
    nowMs,
  });

  assert.equal(planPrivate.publishedToday.length, 1);
  assert.equal(planPrivate.publishedToday[0].kind, 'compilation');
  assert.equal(planPrivate.publishedToday[0].aspect, '16:9');
  assert.equal(planPrivate.publishedToday[0].ytVideoId, 'realCompId01');
  assert.equal(planPrivate.publishedToday[0].privacy, 'private');
  const compOpPriv = planPrivate.opsItems.find((o) => o.id === 'upload_16x9_compilation');
  assert.ok(compOpPriv);
  assert.equal(compOpPriv?.done, true);
  assert.equal(compOpPriv?.targetTab, 'calendar');
  assert.match(compOpPriv?.badgeZh ?? '', /今日已传\(私享\)/);

  const publicUploadedComp = {
    ...privateUploadedComp,
    id: 'cmp-today-pub',
    privacy: 'public' as const,
    published_at: '2026-12-05T09:30:00.000Z',
  };

  const planPublic = buildDailyTodoPlan({
    oauthConnected: true,
    lastSyncedAt: '2026-12-05T09:00:00.000Z',
    remoteVideos: [],
    specs: [],
    renders: [],
    videos: [],
    compilations: [publicUploadedComp],
    comments: [],
    quota: { remaining_units: 8400, daily_limit: 10000 },
    nowMs,
  });

  const compOpPub = planPublic.opsItems.find((o) => o.id === 'upload_16x9_compilation');
  assert.ok(compOpPub);
  assert.equal(compOpPub?.done, true);
  assert.match(compOpPub?.badgeZh ?? '', /今日已发/);
});

test('buildDailyTodoPlan falls back to spec:<specId> when an unrendered video has a missing render record', () => {
  const nowMs = Date.parse('2026-12-05T10:00:00.000Z');
  const staleVideo: VideoRecord = {
    id: 'vid-missing-rnd',
    channel_id: 'ch-1',
    spec_id: 'spec-target-99',
    render_id: 'rnd-deleted-99',
    yt_video_id: null,
    idempotency_key: 'idem-missing-rnd',
    scheduled_at: '2026-12-05T12:00:00.000Z',
    published_at: null,
    state: 'scheduled',
    privacy: 'public',
    title: 'Target Video Missing Render',
    description: 'desc',
    first_comment: '',
    first_comment_posted: false,
    quota_deferred: false,
  };

  // When a workbench render exists for spec_id with media_ready=false, target that exact render ID
  const unrenderedPlan = buildDailyTodoPlan({
    oauthConnected: true,
    remoteVideos: [],
    specs: [],
    renders: [
      {
        id: 'rnd-live-99',
        channel_id: 'ch-1',
        spec_id: 'spec-target-99',
        template_version: '1.0.0',
        status: 'completed',
        worker: 'browser-workbench',
        started_at: '2026-12-05T09:00:00.000Z',
        ended_at: '2026-12-05T09:01:00.000Z',
        duration_ms: 400,
        sim_hash: 'h',
        file_sha256: 'sha',
        events: [],
        qa_checks: [],
        qa_passed: true,
        novelty: {
          score: 85,
          verdict: 'pass',
          violations: [],
          similarity: { visual_phash_distance: 20, melody_similarity: 0.2, text_jaccard: 0.1 },
          suggested_changes: [],
        },
        workbench_meta: {
          id: 'wb-r1',
          base_id: 'wb-r1',
          engine: 'pendwave',
          theme: 0,
          seed: 42,
          category: 'pendulum',
          cat_label: 'Pendulum',
          hook: 'Watch',
          filename: 'pendwave.mp4',
          duration_sec: 24,
          params: {},
        },
        media_ready: false,
      },
    ],
    videos: [staleVideo],
    compilations: [],
    comments: [],
    quota: { remaining_units: 10000, daily_limit: 10000 },
    nowMs,
  });

  assert.equal(unrenderedPlan.publishItems[0].targetTab, 'studio');
  assert.equal(unrenderedPlan.publishItems[0].targetIntent, 'render:rnd-live-99');
  assert.equal(unrenderedPlan.publishItems[0].mediaReady, false);

  // Also test opsItems flagship reserve when renderId is null -> uses spec:<specId>
  const specOnly: SpecRecord = {
    id: 'spec-ready-42',
    channel_id: 'ch-1',
    spec_hash: 'hash-42',
    schema_version: 'videospec/1',
    series_id: null,
    episode: null,
    status: 'spec_ready',
    created_at: '2026-12-05T08:00:00.000Z',
    updated_at: '2026-12-05T08:00:00.000Z',
    spec: {
      schema: 'videospec/1',
      spec_key: 'pw-42',
      channel_slug: 'physics-music',
      concept: {
        working_title: '15 Pendulums Align at 24s',
        hook_line: 'Wait for it',
        hook_style: 'countdown',
        payoff: 'align',
        emotion: 'satisfying',
        series: null,
        novelty_notes: 'new',
      },
      format: {
        aspect: '9:16',
        width: 1080,
        height: 1920,
        fps: 30,
        duration_sec: 24,
        loop: { enabled: true, mode: 'visual-return' },
      },
      scene: {
        template: 'pendulum-wave',
        template_version: '1.0.0',
        seed: 42,
        style: { palette: { family: 'neon', colors: ['#00F5D4'] } },
        params: {},
      },
      timeline: [],
      audio: { mode: 'none', mix: { target_lufs: -14, true_peak_db: -1 } },
      publish: {
        title: '15 Pendulums Align at 24s',
        description: 'desc',
        tags: [],
        made_for_kids: false,
        contains_synthetic_media: false,
        default_language: 'en',
      },
      axes: {
        mechanic: 'pendulum-wave',
        arena: 'wave-beam',
        rule: 'harmonic-align',
        music_piece: 'canon',
        hook_style: 'countdown',
        title_pattern: 'statement',
        ending: 'loop',
      },
      provenance: { generator: { kind: 'human' }, created_at: '2026-12-05T08:00:00.000Z' },
    },
  };

  const reservePlan = buildDailyTodoPlan({
    oauthConnected: true,
    remoteVideos: [],
    specs: [specOnly],
    renders: [],
    videos: [],
    compilations: [],
    comments: [],
    quota: { remaining_units: 10000, daily_limit: 10000 },
    nowMs,
  });

  assert.equal(reservePlan.publishItems[0].kind, 'recommended_render');
  assert.equal(reservePlan.publishItems[0].targetTab, 'studio');
  assert.equal(reservePlan.publishItems[0].targetIntent, 'spec:spec-ready-42');
});

