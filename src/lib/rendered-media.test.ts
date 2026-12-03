import assert from 'node:assert/strict';
import test from 'node:test';
import { createSeedDatabase } from '../server/store.ts';
import { buildRenderedMediaItems, formatMediaBytes, formatMediaDuration } from './rendered-media.ts';

test('formatMediaBytes and formatMediaDuration format human-readable values', () => {
  assert.equal(formatMediaBytes(null), '—');
  assert.equal(formatMediaBytes(512_000), '500 KB');
  assert.equal(formatMediaBytes(14_680_064), '14.0 MB');
  assert.equal(formatMediaDuration(26), '26s');
  assert.equal(formatMediaDuration(195), '3m 15s');
});

test('buildRenderedMediaItems excludes unrendered workbench specs and prioritizes real ready files first', () => {
  const db = structuredClone(createSeedDatabase());
  const chId = 'ch-physics-music';

  // Add an unrendered workbench render (must NOT appear as already rendered)
  const unrenderedSpec = structuredClone(db.specs[0]);
  unrenderedSpec.id = 'spec-wb-unrendered';
  db.specs.push(unrenderedSpec);
  db.renders.push({
    ...structuredClone(db.renders[0]),
    id: 'rnd-wb-unrendered',
    spec_id: unrenderedSpec.id,
    media_ready: false,
    workbench_meta: {
      id: 'wb-1',
      base_id: 'base-1',
      engine: 'pendulum',
      params: {},
      seed: 123,
      theme: 0,
      category: 'pendulum',
      cat_label: '钟摆',
      hook: 'Wait for alignment',
      filename: 'wb-1.mp4',
      duration_sec: 26,
    },
  });

  // Add a rendered workbench render (MUST appear as fileReady=true)
  const readySpec = structuredClone(db.specs[0]);
  readySpec.id = 'spec-wb-ready';
  readySpec.spec.publish.title = 'Ready Workbench Short';
  db.specs.push(readySpec);
  db.renders.push({
    ...structuredClone(db.renders[0]),
    id: 'rnd-wb-ready',
    spec_id: readySpec.id,
    media_ready: true,
    media_ext: 'mp4',
    media_bytes: 8_400_000,
    media_uploaded_at: '2026-12-01T10:00:00.000Z',
    workbench_meta: {
      id: 'wb-2',
      base_id: 'base-2',
      engine: 'pendulum',
      params: {},
      seed: 456,
      theme: 1,
      category: 'pendulum',
      cat_label: '钟摆',
      hook: 'Sync at 15s',
      filename: 'wb-2.mp4',
      duration_sec: 28,
    },
  });

  // Add a 16:9 landscape compilation
  db.compilations.push({
    id: 'cmp-landscape-1',
    channel_id: chId,
    title: '16:9 Flagship Compilation',
    aspect: '16:9',
    render_ids: ['wb-2'],
    duration_sec: 185,
    chapters: [
      { timecode: '00:00', title: 'Ch 1', spec_id: 'wb-1', render_id: 'c1.mp4', duration_sec: 90 },
      { timecode: '01:30', title: 'Ch 2', spec_id: 'wb-2', render_id: 'c2.mp4', duration_sec: 95 },
    ],
    description_text: 'Chapters...',
    file_ready: true,
    file_bytes: 42_500_000,
    yt_video_id: null,
    privacy: 'private',
    published_at: null,
    created_at: '2026-12-02T08:00:00.000Z',
  });

  const items = buildRenderedMediaItems({
    specs: db.specs.filter((s) => s.channel_id === chId),
    renders: db.renders.filter((r) => r.channel_id === chId),
    compilations: db.compilations.filter((c) => c.channel_id === chId),
    videos: db.videos.filter((v) => v.channel_id === chId),
    remoteVideos: db.remote_videos.filter((rv) => rv.channel_id === chId),
  });

  assert.equal(items.some((i) => i.id === 'rnd-wb-unrendered'), false);
  assert.equal(items.some((i) => i.id === 'rnd-1'), false);
  assert.equal(items.length, 2);
  assert.equal(items[0].id, 'cmp-landscape-1');
  assert.equal(items[0].aspect, '16:9');
  assert.equal(items[0].fileReady, true);
  assert.equal(items[1].id, 'rnd-wb-ready');
  assert.equal(items[1].aspect, '9:16');
  assert.equal(items[1].fileReady, true);
});
