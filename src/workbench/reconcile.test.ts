import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog } from './catalog/catalog.ts';
import { matchWorkbenchChannelStatus } from './bridge.ts';
import { normalizeTitleKey, reconcileRemoteVideosToWorkbench } from './reconcile.ts';
import type { RemoteVideo, SpecRecord, VideoRecord } from '../domain/types.ts';

const CATALOG = buildCatalog();

function makeRemote(overrides: Partial<RemoteVideo> & { yt_video_id: string; title: string }): RemoteVideo {
  return {
    id: `rv-${overrides.yt_video_id}`,
    channel_id: 'ch-physics-music',
    published_at: '2026-11-20T12:00:00Z',
    privacy: 'public',
    duration_sec: 24,
    is_legacy: false,
    series_tag: 'default',
    views: 1500,
    engaged_views: 900,
    avg_view_pct: 92,
    avg_view_sec: 21,
    stayed_to_watch_pct: 51.2,
    stayed_is_estimated: false,
    likes: 40,
    comments: 4,
    shares: 3,
    subs_gained: 5,
    subs_lost: 0,
    watch_hours: 8.2,
    last_synced: '2026-11-29T00:00:00Z',
    ...overrides,
  };
}

test('normalizeTitleKey strips hashtags, emojis, diacritics, and punctuation consistently', () => {
  assert.equal(
    normalizeTitleKey('How Falling Balls Sync Every Chord of Für Elise #Shorts 🎹'),
    'how falling balls sync every chord of fur elise'
  );
  assert.equal(
    normalizeTitleKey('20 Pendulums, 22 Seconds: Watch Them Realign 🌊'),
    '20 pendulums 22 seconds watch them realign'
  );
});

test('reconcileRemoteVideosToWorkbench matches exact titles, variants, and real YouTube signatures accurately', () => {
  const rainEliseExactTitle = CATALOG.find((r) => r.id === 'rain-elise')!.spec(0).title;
  const shellRecipe = CATALOG.find((r) => r.id === 'algo-shell-bars')!;
  const shellVariantTitle =
    [1, 2, 3, 4, 5].map((v) => shellRecipe.spec(v).title).find((t) => normalizeTitleKey(t) !== normalizeTitleKey(shellRecipe.spec(0).title)) ??
    shellRecipe.spec(1).title;

  const remoteVideos: RemoteVideo[] = [
    // Exact catalog title (Rain Für Elise)
    makeRemote({
      yt_video_id: 'eliseReal01',
      title: rainEliseExactTitle,
      views: 4200,
    }),
    // Variant catalog title (Shell Sort 100)
    makeRemote({
      yt_video_id: 'shellReal02',
      title: shellVariantTitle,
      views: 1800,
    }),
    // Signature match: Double Pendulum chaos must NOT falsely map to pendwave
    makeRemote({
      yt_video_id: '2LiKhm9JezY',
      title: '40 Pendulums, Almost the Same Start. What Happens Next? #physics #chaos',
      views: 2100,
    }),
    // Signature match: 14 Orbits
    makeRemote({
      yt_video_id: 'orbitsReal4',
      title: '14 Orbits Align Into One Straight Line Every 22 Seconds',
      views: 3100,
    }),
    // Signature match: Pi 3,141 collisions
    makeRemote({
      yt_video_id: 'piDigits314',
      title: '3,141 Collisions Count the Digits of Pi (1,000,000 kg Block)',
      views: 2900,
    }),
    // Signature match: Quick sort (100)
    makeRemote({
      yt_video_id: 'quickSort05',
      title: 'Turning Array Inversions Into Sound: QUICK (100) #sorting',
      views: 1100,
    }),
    // Placeholder mock YT_* row MUST be ignored
    makeRemote({
      yt_video_id: 'YT_ORBIT_04',
      title: '16 Orbits Spin Into a Straight Line Every 22 Seconds',
      views: 9999,
    }),
    // Unrelated / external series videos MUST stay unmatched (no false positives)
    makeRemote({
      yt_video_id: 'vivaldiReal',
      title: "Vivaldi's Winter Played by 50 Bouncing Ice Spheres",
      views: 1600,
    }),
    makeRemote({
      yt_video_id: 'slinkyReal9',
      title: '3 Slinkies Dropped in Slow Motion — Physics Explained',
      views: 1400,
    }),
  ];

  const result = reconcileRemoteVideosToWorkbench({
    recipes: CATALOG,
    remoteVideos,
  });

  // Double pendulum goes to dpend-40-lines, leaving flagship pendwave-mk2-* untouched
  assert.equal(result.byBaseId.get('dpend-40-lines')?.yt_video_id, '2LiKhm9JezY');
  assert.equal(result.byBaseId.get('pendwave-mk2-16-28'), undefined);
  assert.equal(result.byBaseId.get('pendwave-mk2-20-26'), undefined);
  assert.equal(result.byBaseId.get('pendwave-mk2-24-28'), undefined);

  // Exact / variant / signature checks
  assert.equal(result.byBaseId.get('rain-elise')?.confidence, 'exact_title');
  assert.equal(result.byBaseId.get('algo-shell-bars')?.confidence, 'variant_title');
  assert.equal(result.byBaseId.get('orbits-14-22')?.yt_video_id, 'orbitsReal4');
  assert.equal(result.byBaseId.get('pi-3')?.yt_video_id, 'piDigits314');
  assert.equal(result.byBaseId.get('algo-quick-bars')?.yt_video_id, 'quickSort05');

  // Ignored mock YT_* seed row
  assert.equal(result.byBaseId.get('orbits-16-22'), undefined);

  // Unmatched external series stay cleanly unmatched
  assert.deepEqual(
    result.unmatchedRealRemotes.map((r) => r.yt_video_id).sort(),
    ['slinkyReal9', 'vivaldiReal']
  );
});

test('reconcileRemoteVideosToWorkbench prioritizes linked specs and manual links and propagates to matchWorkbenchChannelStatus', () => {
  const remoteVideos: RemoteVideo[] = [
    makeRemote({
      yt_video_id: 'KnXZr94gi4I',
      title: 'Bubble Sort vs Quick Sort: Exact Same 36 Numbers',
      views: 5400,
    }),
  ];

  const specs: SpecRecord[] = [
    {
      id: 'spec-wb-sortrace',
      channel_id: 'ch-physics-music',
      spec: {
        schema: 'videospec/1',
        spec_key: 'wb-sortrace-bubble-quick',
        channel_slug: 'loops-and-laws',
        concept: {
          working_title: 'Bubble Sort vs Quick Sort',
          hook_line: 'Bubble vs Quick',
          hook_style: 'contrast',
          payoff: 'Quick finishes first',
          emotion: 'curious',
          series: null,
          novelty_notes: 'Sorting comparison test fixture',
        },
        format: { aspect: '9:16', width: 1080, height: 1920, fps: 30, duration_sec: 28, loop: { enabled: false, mode: 'none' } },
        scene: {
          template: 'ball-sort',
          template_version: '^1.0',
          seed: 101,
          style: {
            palette: { family: 'neon', colors: ['#fff'] },
            background: { type: 'gradient', colors: ['#000', '#111'] },
            trail: { enabled: true, length_frames: 12, fade: 0.8 },
          },
          params: {},
        },
        timeline: [],
        audio: { mode: 'sim-driven', mix: { target_lufs: -14, true_peak_db: -1 } },
        publish: {
          title: 'Bubble Sort vs Quick Sort: Exact Same 36 Numbers',
          description: 'desc',
          tags: ['sort'],
          category_id: '28',
          made_for_kids: false,
          contains_synthetic_media: false,
          default_language: 'en',
          schedule: { mode: 'auto', window_local: ['17:00', '22:00'] },
        },
        axes: {
          mechanic: 'sortrace',
          arena: 'bubble-vs-quick',
          rule: 'n36',
          music_piece: 'wb:scale-0-blip',
          hook_style: 'contrast',
          title_pattern: 'challenge',
          ending: 'reveal',
          palette_family: 'neon',
          instrument: 'blip',
        },
        provenance: { generator: { kind: 'bot' }, created_at: '2026-11-20T00:00:00Z' },
      },
      spec_hash: 'hash-sortrace',
      schema_version: 'videospec/1',
      status: 'published',
      series_id: null,
      episode: null,
      workbench_id: 'sortrace-bubble-quick',
      created_at: '2026-11-20T00:00:00Z',
      updated_at: '2026-11-20T00:00:00Z',
    },
  ];

  const videos: VideoRecord[] = [
    {
      id: 'vid-sortrace',
      channel_id: 'ch-physics-music',
      spec_id: 'spec-wb-sortrace',
      render_id: 'rnd-sortrace',
      yt_video_id: 'KnXZr94gi4I',
      idempotency_key: 'upload:vid-sortrace',
      state: 'published',
      scheduled_at: '2026-11-20T12:00:00Z',
      published_at: '2026-11-20T12:00:00Z',
      privacy: 'public',
      title: 'Bubble Sort vs Quick Sort: Exact Same 36 Numbers',
      description: 'desc',
      first_comment: 'Who wins?',
      first_comment_posted: false,
      quota_deferred: false,
    },
  ];

  const manualLinks = {
    'sort-16b4': {
      base_id: 'sort-16b4',
      yt_video_id: null,
      remote_title: 'Manual test override',
      marked_at: '2026-11-29T00:00:00Z',
    },
  };

  const result = reconcileRemoteVideosToWorkbench({
    recipes: CATALOG,
    remoteVideos,
    specs,
    videos,
    manualLinks,
  });

  const sortraceMatch = result.byBaseId.get('sortrace-bubble-quick');
  assert.equal(sortraceMatch?.confidence, 'linked');
  assert.equal(sortraceMatch?.yt_video_id, 'KnXZr94gi4I');

  const manualMatch = result.byBaseId.get('sort-16b4');
  assert.equal(manualMatch?.confidence, 'manual');

  // matchWorkbenchChannelStatus marks remote-only recipes as 'published' even without a local spec
  const statusNoSpec = matchWorkbenchChannelStatus('sort-16b4', 'sort-16b4', specs, [], videos, manualMatch);
  assert.equal(statusNoSpec.status, 'published');
  assert.equal(statusNoSpec.inChannel, false);
  assert.equal(statusNoSpec.remoteMatch?.confidence, 'manual');

  const statusQueued = matchWorkbenchChannelStatus('pendwave-mk2-16-28', 'pendwave-mk2-16-28', specs, [], videos, null);
  assert.equal(statusQueued.status, 'available');
});
