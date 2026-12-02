import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGateAActionPlan,
  classifyVideoSeries,
  computeChannelDiagnostics,
  computeYppProjection,
  durationBucket,
  evaluateGates,
} from './strategy';
import type { RemoteVideo, RenderRecord, SpecRecord } from './types';

function makeRemote(partial: Partial<RemoteVideo> & { id: string; title: string }): RemoteVideo {
  return {
    channel_id: 'ch-physics-music',
    yt_video_id: partial.id,
    published_at: '2026-11-25T10:00:00.000Z',
    privacy: 'public',
    duration_sec: 25,
    is_legacy: false,
    series_tag: 'pendulum-wave',
    views: 1000,
    engaged_views: 550,
    avg_view_pct: 88,
    avg_view_sec: 22,
    stayed_to_watch_pct: 55,
    stayed_is_estimated: false,
    likes: 40,
    comments: 4,
    shares: 3,
    subs_gained: 2,
    subs_lost: 0,
    watch_hours: 6.1,
    performance_tier: 'solid',
    last_synced: '2026-11-28T00:00:00.000Z',
    ...partial,
  };
}

test('classifyVideoSeries and durationBucket classify new & existing Shorts consistently', () => {
  assert.equal(classifyVideoSeries('16 Synced Pendulums Swinging Together'), 'pendulum');
  assert.equal(classifyVideoSeries('Bubble Sort vs Quick Sort — 400 Bars Race'), 'sorting');
  assert.equal(classifyVideoSeries('3-Voice Canon in D Played by Bouncing Balls'), 'melody');
  assert.equal(classifyVideoSeries('75 Rock Paper Scissors Particles Battle'), 'rps');
  assert.equal(classifyVideoSeries('Times Table 2 → 8 Smooth Loop Around 200 Points'), 'math');
  assert.equal(classifyVideoSeries('14 Orbits Locked in Phase'), 'physics');
  assert.equal(classifyVideoSeries('历史中文视频', true), 'legacy-cn');

  assert.equal(durationBucket(16), '<18s');
  assert.equal(durationBucket(20), '18-22s');
  assert.equal(durationBucket(22), '22-30s');
  assert.equal(durationBucket(28), '22-30s');
  assert.equal(durationBucket(36), '30-45s');
  assert.equal(durationBucket(50), '45s+');
});

test('computeChannelDiagnostics aggregates series and duration retention while excluding legacy', () => {
  const videos: RemoteVideo[] = [
    makeRemote({ id: 'v1', title: '16 Pendulums Wave Loop', duration_sec: 28, views: 2000, stayed_to_watch_pct: 58, subs_gained: 5, performance_tier: 'breakout' }),
    makeRemote({ id: 'v2', title: 'Canon in D 3-Voice', duration_sec: 26, views: 1500, stayed_to_watch_pct: 54, subs_gained: 3 }),
    makeRemote({ id: 'v3', title: '48-Second Long Bubble Sort', duration_sec: 48, views: 800, stayed_to_watch_pct: 32, subs_gained: 0 }),
    makeRemote({ id: 'v4', title: '历史旧视频', is_legacy: true, duration_sec: 60, views: 9999, stayed_to_watch_pct: 12 }),
  ];

  const diag = computeChannelDiagnostics(videos, new Date('2026-11-30T00:00:00.000Z').getTime());
  assert.equal(diag.activeCount, 3);
  assert.equal(diag.totalViews, 4300);
  assert.equal(diag.totalSubs, 8);
  assert.equal(diag.medianStayed, 54);
  assert.equal(diag.bySeries[0].series, 'pendulum');
  const sweet = diag.byDuration.find((d) => d.bucket === '22-30s');
  assert.ok(sweet?.isSweetSpot);
  assert.equal(sweet?.count, 2);
  assert.equal(sweet?.medianStayed, 56);
});

test('evaluateGates checks Gate A/B/C progress cleanly against targets', () => {
  const videos: RemoteVideo[] = [
    makeRemote({ id: 'g1', title: 'Pendulum Wave', stayed_to_watch_pct: 54, views: 2000, subs_gained: 4, duration_sec: 26 }),
    makeRemote({ id: 'g2', title: 'Sort Race', stayed_to_watch_pct: 52, views: 2000, subs_gained: 2, duration_sec: 28 }),
  ];

  const gates = evaluateGates(videos, { longVideosCount: 4, longAvgWatchMin: 3.1, publicWatchHours: 20 });
  assert.equal(gates.length, 3);
  assert.equal(gates[0].id, 'A');
  assert.equal(gates[0].passed, true);
  assert.equal(gates[1].id, 'B');
  assert.equal(gates[1].passed, false);
  assert.equal(gates[2].id, 'C');
  assert.equal(gates[2].passed, false);
});

test('computeYppProjection computes 2027-02-01 dual-track feasibility accurately', () => {
  const proj = computeYppProjection({
    currentSubs: 120,
    currentShorts90dViews: 45_000,
    weeklyShortsCount: 7,
    avgViewsPerShort: 3_000,
    subsPer1kViews: 2.0,
    currentLongWatchHours: 12,
    weeklyLongVideosCount: 2,
    avgLongWatchHoursPerVideo: 110,
  });
  assert.equal(proj.weeklyShortsViews, 21_000);
  assert.equal(proj.weeklyLongHours, 220);
  assert.equal(proj.fullTier2027.recommendedTrack, 'long_watch_hours');
  assert.ok((proj.fullTier2027.weeksToWatchHours ?? 0) > 0);
  assert.equal(proj.fullTier2027.weeksToShorts20m, null);
});

test('buildGateAActionPlan surfaces sorting drags, unrendered flagships, and 16:9 compilation gap', () => {
  const remoteVideos: RemoteVideo[] = [
    makeRemote({ id: 'p1', title: '20 Pendulums Realign', views: 4500, stayed_to_watch_pct: 53.3, subs_gained: 4, duration_sec: 25 }),
    makeRemote({ id: 'p2', title: '16 Pendulums Wave', views: 2000, stayed_to_watch_pct: 55.0, subs_gained: 1, duration_sec: 27 }),
    makeRemote({ id: 's1', title: 'Bubble Sort Sound', views: 900, stayed_to_watch_pct: 33.4, subs_gained: 0, duration_sec: 17 }),
    makeRemote({ id: 's2', title: 'Shell Sort Gaps', views: 600, stayed_to_watch_pct: 24.7, subs_gained: 0, duration_sec: 19 }),
    makeRemote({ id: 's3', title: 'Quick Sort Rainbow', views: 1000, stayed_to_watch_pct: 26.3, subs_gained: 0, duration_sec: 21 }),
  ];

  const specs = [
    {
      id: 'spec-flagship-1',
      channel_id: 'ch-physics-music',
      workbench_id: 'pendwave-16-28',
      status: 'in_review',
      spec: {
        spec_key: 'pendwave-16-28-key',
        format: { duration_sec: 28 },
        publish: { title: 'Watch Closely: 16 Pendulums Realign at Exact 28s' },
        axes: { mechanic: 'pendwave' },
      },
    },
    {
      id: 'spec-ready-2',
      channel_id: 'ch-physics-music',
      workbench_id: 'orbits-14-26',
      status: 'spec_ready',
      spec: {
        spec_key: 'orbits-14-26-key',
        format: { duration_sec: 26 },
        publish: { title: '14 Orbits Align at 26s' },
        axes: { mechanic: 'orbits' },
      },
    },
    {
      id: 'spec-sort-skip',
      channel_id: 'ch-physics-music',
      status: 'in_review',
      spec: {
        spec_key: 'sort-128-key',
        format: { duration_sec: 15 },
        publish: { title: 'Comb Sort 128 Bars' },
        axes: { mechanic: 'sorting' },
      },
    },
  ] as unknown as SpecRecord[];

  const renders = [
    {
      id: 'rnd-flag-1',
      spec_id: 'spec-flagship-1',
      media_ready: false,
      workbench_meta: { engine: 'pendwave' },
    },
  ] as unknown as RenderRecord[];

  const plan = buildGateAActionPlan({
    remoteVideos,
    specs,
    renders,
    videos: [],
    compilations: [],
    comments: [],
  });

  assert.equal(plan.dragSeries[0]?.series, 'sorting');
  assert.equal(plan.winnerSeries[0]?.series, 'pendulum');
  assert.equal(plan.unrenderedFlagships.length, 2);
  assert.equal(plan.unrenderedFlagships[0].specId, 'spec-flagship-1');
  assert.equal(plan.unrenderedFlagships[0].renderId, 'rnd-flag-1');
  assert.equal(plan.unrenderedFlagships[0].workbenchId, 'pendwave-16-28');
  assert.equal(plan.unrenderedFlagships[0].specKey, 'pendwave-16-28-key');
  assert.equal(plan.unrenderedFlagships[0].missingReason, 'media_not_ready');
  assert.equal(plan.unrenderedFlagships[1].specId, 'spec-ready-2');
  assert.equal(plan.unrenderedFlagships[1].renderId, null);
  assert.equal(plan.unrenderedFlagships[1].missingReason, 'no_render');
  assert.ok(plan.pendingRenderItems.some((item) => item.specId === 'spec-sort-skip'));
  assert.deepEqual(
    plan.actions.map((a) => a.id),
    ['render_flagships', 'build_long_comp', 'replenish_gate_a', 'engage_comments']
  );
});
