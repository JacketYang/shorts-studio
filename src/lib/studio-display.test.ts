import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeSpecPublishStage,
  describeVideoPublishStatus,
  formatAuditEntityLabel,
  formatUtc8Date,
  formatUtc8DateTime,
  formatUtc8Time,
  shortCode,
  STUDIO_TIMEZONE_LABEL,
  toUtc8WallDateKey,
} from './studio-display';
import { FIXTURE_MELODY_BOUNCE } from '../domain/templates';
import type { RemoteVideo, SpecRecord, VideoRecord } from '../domain/types';

test('UTC+8 formatting converts UTC midnight rollover accurately to Asia/Shanghai', () => {
  assert.equal(STUDIO_TIMEZONE_LABEL, '北京时间 UTC+8');
  const utcIso = '2026-11-14T22:15:30.000Z';
  assert.equal(formatUtc8DateTime(utcIso), '2026-11-15 06:15');
  assert.equal(formatUtc8DateTime(utcIso, { withSeconds: true }), '2026-11-15 06:15:30');
  assert.equal(formatUtc8Date(utcIso), '2026-11-15');
  assert.equal(formatUtc8Time(utcIso), '06:15');
  assert.equal(toUtc8WallDateKey(utcIso), '2026-11-15');
});

test('shortCode generates deterministic 4-hex Chinese labels and formats audit entities', () => {
  const a = shortCode('规格', 'spec-alpha-001');
  const b = shortCode('规格', 'spec-alpha-001');
  const c = shortCode('规格', 'spec-alpha-002');
  assert.match(a, /^规格·[0-9A-F]{4}$/);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(shortCode('视频', ''), '视频·----');

  assert.equal(formatAuditEntityLabel('ai_config'), 'AI 引擎配置');
  assert.equal(formatAuditEntityLabel('channel:ch-physics-music'), '频道·ch-physics-music');
  assert.match(formatAuditEntityLabel('spec:spec-alpha-001'), /^规格·[0-9A-F]{4}$/);
  assert.match(formatAuditEntityLabel('video:vid-123'), /^排期·[0-9A-F]{4}$/);
});

test('describeVideoPublishStatus & describeSpecPublishStage distinguish scheduled, private YT, timed public, and public live', () => {
  const baseVideo: VideoRecord = {
    id: 'vid-1',
    channel_id: 'ch-1',
    spec_id: 'spec-1',
    render_id: 'rnd-1',
    yt_video_id: null,
    idempotency_key: 'k1',
    state: 'scheduled',
    scheduled_at: '2026-11-26T10:00:00Z',
    published_at: null,
    privacy: 'private',
    title: 'Canon in D Hexagon',
    description: 'desc',
    first_comment: 'comment',
    first_comment_posted: false,
    quota_deferred: false,
  };

  assert.equal(describeVideoPublishStatus(baseVideo).label, '已排期·未传YouTube');

  const uploadedPrivate: VideoRecord = {
    ...baseVideo,
    yt_video_id: 'yt_abc',
    state: 'published',
    privacy: 'private',
    scheduled_at: '2020-01-01T00:00:00Z',
  };
  assert.equal(describeVideoPublishStatus(uploadedPrivate).label, '已传YT(私享·待公开)');

  const timedPublic: VideoRecord = {
    ...baseVideo,
    yt_video_id: 'yt_abc',
    state: 'published',
    privacy: 'private',
    scheduled_at: new Date(Date.now() + 86_400_000).toISOString(),
  };
  assert.equal(describeVideoPublishStatus(timedPublic).label, '已传YT·定时公开');

  const remotePublic: RemoteVideo[] = [
    {
      id: 'rv-1',
      channel_id: 'ch-1',
      yt_video_id: 'yt_abc',
      title: 'Canon in D Hexagon',
      published_at: '2026-11-20T10:00:00Z',
      privacy: 'public',
      duration_sec: 25,
      is_legacy: false,
      series_tag: 'melody-bounce',
      views: 1200,
      engaged_views: 900,
      avg_view_pct: 80,
      avg_view_sec: 20,
      stayed_to_watch_pct: 62,
      stayed_is_estimated: false,
      likes: 50,
      comments: 4,
      shares: 3,
      subs_gained: 5,
      subs_lost: 0,
      watch_hours: 6.7,
      last_synced: '2026-11-21T00:00:00Z',
    },
  ];
  assert.equal(describeVideoPublishStatus(uploadedPrivate, remotePublic).label, '已公开发布 ✓');

  const spec: SpecRecord = {
    id: 'spec-1',
    channel_id: 'ch-1',
    spec: FIXTURE_MELODY_BOUNCE,
    spec_hash: 'hash1',
    schema_version: 'videospec/1',
    status: 'spec_ready',
    series_id: null,
    episode: null,
    created_at: '2026-11-20T00:00:00Z',
    updated_at: '2026-11-20T00:00:00Z',
  };
  assert.equal(describeSpecPublishStage(spec, [], []).label, '未渲染');
  assert.equal(describeSpecPublishStage(spec, [baseVideo], []).label, '已排期·未传YouTube');
});
