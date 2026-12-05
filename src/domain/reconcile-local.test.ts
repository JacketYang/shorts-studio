import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedDatabase } from '../server/store.ts';
import { matchesSearchTokens, shortCode } from '../lib/studio-display.ts';
import { reconcileChannelRecordsWithRemote } from './reconcile-local.ts';

test('reconcileChannelRecordsWithRemote marks scheduled and failed videos published once synced remote_videos show public', () => {
  const db = createSeedDatabase();
  const ch = db.channels[0];
  const spec = db.specs.find((s) => s.channel_id === ch.id)!;
  spec.status = 'scheduled';
  spec.spec.publish.title = '20 Pendulums Phase Alignment Live';

  db.videos.push({
    id: 'vid-sync-test-1',
    channel_id: ch.id,
    spec_id: spec.id,
    render_id: 'rnd-sync-1',
    yt_video_id: 'RealYtAbc123',
    idempotency_key: 'idem-sync-1',
    scheduled_at: '2026-12-03T10:00:00.000Z',
    published_at: null,
    state: 'scheduled',
    privacy: 'private',
    title: '20 Pendulums Phase Alignment Live',
    description: 'desc',
    first_comment: 'Wait for 0:21',
    first_comment_posted: false,
    quota_deferred: false,
  });

  db.videos.push({
    id: 'vid-sync-test-2',
    channel_id: ch.id,
    spec_id: spec.id,
    render_id: 'rnd-sync-2',
    yt_video_id: null,
    idempotency_key: 'idem-sync-2',
    scheduled_at: '2026-12-03T18:00:00.000Z',
    published_at: null,
    state: 'failed',
    privacy: 'private',
    title: 'Canon in D Rain Drops 25s',
    description: 'desc',
    first_comment: 'Guess the song!',
    first_comment_posted: false,
    quota_deferred: false,
    error_message: '502 timeout',
  });

  db.remote_videos.push(
    {
      id: `rv-${ch.id}-RealYtAbc123`,
      channel_id: ch.id,
      yt_video_id: 'RealYtAbc123',
      title: '20 Pendulums Phase Alignment Live',
      published_at: '2026-12-04T10:00:00.000Z',
      privacy: 'public',
      duration_sec: 26,
      is_legacy: false,
      series_tag: 'pendulum',
      views: 410,
      engaged_views: 250,
      avg_view_pct: 92,
      avg_view_sec: 24,
      stayed_to_watch_pct: 61,
      stayed_is_estimated: false,
      likes: 15,
      comments: 1,
      shares: 0,
      subs_gained: 1,
      subs_lost: 0,
      watch_hours: 2.5,
      last_synced: '2026-12-05T01:00:00.000Z',
    },
    {
      id: `rv-${ch.id}-RealYtDef456`,
      channel_id: ch.id,
      yt_video_id: 'RealYtDef456',
      title: 'Canon in D Rain Drops 25s #shorts',
      published_at: '2026-12-04T18:00:00.000Z',
      privacy: 'public',
      duration_sec: 25,
      is_legacy: false,
      series_tag: 'melody',
      views: 680,
      engaged_views: 410,
      avg_view_pct: 95,
      avg_view_sec: 24,
      stayed_to_watch_pct: 60.3,
      stayed_is_estimated: false,
      likes: 28,
      comments: 3,
      shares: 2,
      subs_gained: 2,
      subs_lost: 0,
      watch_hours: 4.1,
      last_synced: '2026-12-05T01:00:00.000Z',
    }
  );

  const summary = reconcileChannelRecordsWithRemote(db, ch.id);
  assert.equal(summary.updatedVideos, 2);
  assert.equal(summary.updatedSpecs, 1);

  const v1 = db.videos.find((v) => v.id === 'vid-sync-test-1')!;
  assert.equal(v1.state, 'published');
  assert.equal(v1.privacy, 'public');
  assert.equal(v1.published_at, '2026-12-04T10:00:00.000Z');

  const v2 = db.videos.find((v) => v.id === 'vid-sync-test-2')!;
  assert.equal(v2.state, 'published');
  assert.equal(v2.privacy, 'public');
  assert.equal(v2.yt_video_id, 'RealYtDef456');
  assert.equal(v2.error_message, null);

  assert.equal(spec.status, 'published');
});

test('matchesSearchTokens matches formatted short codes, bare 4-char hex, raw IDs, and titles', () => {
  const renderId = 'rnd-wb-sample-alpha';
  const specId = 'sp-wb-sample-beta';
  const renderCode = shortCode('渲染', renderId);
  const specCode = shortCode('规格', specId);
  const renderHex = renderCode.split('·')[1];
  const specHex = specCode.split('·')[1];

  const coded = [
    { prefix: '渲染', id: renderId },
    { prefix: '规格', id: specId },
  ];

  assert.equal(matchesSearchTokens(renderCode, ['Sample Title'], coded), true);
  assert.equal(matchesSearchTokens(renderHex, ['Sample Title'], coded), true);
  assert.equal(matchesSearchTokens(renderHex.toLowerCase(), ['Sample Title'], coded), true);
  assert.equal(matchesSearchTokens(`渲染${renderHex}`, ['Sample Title'], coded), true);
  assert.equal(matchesSearchTokens(specCode, ['Sample Title'], coded), true);
  assert.equal(matchesSearchTokens(specHex, ['Sample Title'], coded), true);
  assert.equal(matchesSearchTokens(renderId, ['Sample Title'], coded), true);
  assert.equal(matchesSearchTokens('Sample', ['Sample Title'], coded), true);
  assert.equal(matchesSearchTokens('NOPE999', ['Sample Title'], coded), false);
});
