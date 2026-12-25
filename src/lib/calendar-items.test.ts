import test from 'node:test';
import assert from 'node:assert/strict';
import type { CompilationRecord, RemoteVideo, VideoRecord } from '../domain/types.ts';
import {
  buildCalendarEntries,
  describeCompilationPublishStatus,
  filterCalendarEntries,
  isCalendarEntryOnDay,
} from './calendar-items.ts';
import { shortCode } from './studio-display.ts';

function makeVideo(overrides: Partial<VideoRecord> = {}): VideoRecord {
  return {
    id: 'vid-1',
    channel_id: 'ch-1',
    spec_id: 'spec-1',
    render_id: 'rnd-1',
    yt_video_id: null,
    idempotency_key: 'idem-1',
    state: 'scheduled',
    scheduled_at: '2026-12-05T04:00:00.000Z',
    published_at: null,
    privacy: 'private',
    title: 'Short Pendulum Test',
    description: 'desc',
    first_comment: '',
    first_comment_posted: false,
    quota_deferred: false,
    ...overrides,
  };
}

function makeComp(overrides: Partial<CompilationRecord> = {}): CompilationRecord {
  return {
    id: 'cmp-abc',
    channel_id: 'ch-1',
    title: '16:9 Physics Symphony',
    aspect: '16:9',
    render_ids: ['s1', 's2'],
    duration_sec: 150,
    chapters: [
      { timecode: '00:00', title: 'Pendulum Opening', spec_id: 's1', render_id: 'r1', duration_sec: 75 },
      { timecode: '01:15', title: 'Orbit Finale', spec_id: 's2', render_id: 'r2', duration_sec: 75 },
    ],
    description_text: '00:00 Pendulum Opening\n01:15 Orbit Finale',
    file_ready: true,
    file_bytes: 18_500_000,
    yt_video_id: null,
    privacy: 'private',
    published_at: null,
    created_at: '2026-12-05T06:00:00.000Z',
    ...overrides,
  };
}

test('buildCalendarEntries merges Shorts and 16:9 compilations sorted newest first', () => {
  const vOlder = makeVideo({ id: 'vid-old', scheduled_at: '2026-12-04T12:00:00.000Z' });
  const cUploaded = makeComp({
    id: 'cmp-new',
    yt_video_id: 'RealCompYtId',
    privacy: 'private',
    uploaded_at: '2026-12-05T09:00:00.000Z',
    created_at: '2026-12-03T06:00:00.000Z',
  });

  const entries = buildCalendarEntries({
    videos: [vOlder],
    compilations: [cUploaded],
    remoteVideos: [],
  });

  assert.equal(entries.length, 2);
  assert.equal(entries[0].kind, 'compilation');
  assert.equal(entries[0].displayTimeLabel, '上传时间');
  assert.equal(entries[0].displayTimeIso, '2026-12-05T09:00:00.000Z');
  assert.equal(isCalendarEntryOnDay(entries[0], '2026-12-05'), true);
  assert.equal(entries[1].kind, 'video');
});

test('filterCalendarEntries filters compilations by status and searches by code, chapter, and YT ID', () => {
  const cPending = makeComp({ id: 'cmp-pend', title: 'Draft Compilation' });
  const cUploaded = makeComp({
    id: 'cmp-up',
    title: 'Uploaded Compilation',
    yt_video_id: 'CompYt999',
    privacy: 'public',
    published_at: '2026-12-05T10:00:00.000Z',
  });
  const vPending = makeVideo({ id: 'vid-p' });

  const entries = buildCalendarEntries({
    videos: [vPending],
    compilations: [cPending, cUploaded],
    remoteVideos: [],
  });

  assert.equal(
    filterCalendarEntries(entries, { statusFilter: 'pending', searchQuery: '', remoteVideos: [] }).length,
    2
  );
  assert.equal(
    filterCalendarEntries(entries, { statusFilter: 'uploaded', searchQuery: '', remoteVideos: [] }).length,
    1
  );
  assert.equal(
    filterCalendarEntries(entries, { statusFilter: 'failed', searchQuery: '', remoteVideos: [] }).length,
    0
  );

  // Search by shortCode
  const byCode = filterCalendarEntries(entries, {
    statusFilter: 'all',
    searchQuery: shortCode('合集', 'cmp-up'),
    remoteVideos: [],
  });
  assert.equal(byCode.length, 1);
  assert.equal(byCode[0].id, 'cmp-up');

  // Search by YT ID
  const byYt = filterCalendarEntries(entries, {
    statusFilter: 'all',
    searchQuery: 'CompYt999',
    remoteVideos: [],
  });
  assert.equal(byYt.length, 1);
  assert.equal(byYt[0].id, 'cmp-up');

  // Search by chapter title
  const byChapter = filterCalendarEntries(entries, {
    statusFilter: 'all',
    searchQuery: 'Orbit Finale',
    remoteVideos: [],
  });
  assert.equal(byChapter.length, 2);
});

test('describeCompilationPublishStatus reflects private, scheduled, public, and remote-synced states', () => {
  const ready = describeCompilationPublishStatus(makeComp(), []);
  assert.equal(ready.label, '成片就绪·待传YouTube');

  const priv = describeCompilationPublishStatus(
    makeComp({ yt_video_id: 'ytPriv1', privacy: 'private' }),
    []
  );
  assert.equal(priv.label, '已传YT(私享·待公开)');

  const remotePublic: RemoteVideo = {
    id: 'rv-1',
    channel_id: 'ch-1',
    yt_video_id: 'ytPriv1',
    title: '16:9 Physics Symphony',
    published_at: '2026-12-05T11:00:00.000Z',
    privacy: 'public',
    duration_sec: 150,
    is_legacy: false,
    series_tag: 'physics',
    views: 100,
    engaged_views: 80,
    avg_view_pct: 60,
    avg_view_sec: 90,
    stayed_to_watch_pct: 62,
    stayed_is_estimated: false,
    likes: 10,
    comments: 1,
    shares: 0,
    subs_gained: 1,
    subs_lost: 0,
    watch_hours: 2.5,
    last_synced: '2026-12-05T11:05:00.000Z',
  };
  const synced = describeCompilationPublishStatus(
    makeComp({ yt_video_id: 'ytPriv1', privacy: 'private' }),
    [remotePublic]
  );
  assert.equal(synced.label, '已公开发布 ✓');
  assert.equal(synced.effectivePrivacy, 'public');
});
