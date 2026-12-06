import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScene } from './scenes/index.ts';
import { LANDSCAPE_LAYOUT, PORTRAIT_LAYOUT } from './engine/types.ts';
import { buildEpisodeIntroScene, buildChapterBumperScene, buildEpisodeOutroScene } from './engine/episode-cards.ts';
import { buildEpisodePlan, formatEpisodeTimecode } from './compilation-plan.ts';
import { THEMES } from './engine/util.ts';
import { buildCatalog } from './catalog/catalog.ts';
import { toWorkbenchEnqueueItem } from './bridge.ts';
import { createSeedDatabase, enqueueWorkbenchItems, updateSpecCreative } from '../server/store.ts';
import type { CompilationRecipePick } from './diversity.ts';

function baseWorkbenchSpec(engine: string, params: Record<string, unknown>, seed = 12345, theme = 4) {
  return {
    id: `test-${engine}`,
    engine,
    params,
    seed,
    theme,
    category: 'test',
    catLabel: 'Test',
    title: `Test ${engine}`,
    hook: 'Wait for it',
    description: 'Deterministic tuning verification.',
    tags: [engine],
    filename: `test-${engine}`,
  };
}

test('portrait scene engines honor dur parameter instead of keeping static durations', () => {
  const cases: Array<{ engine: string; params: Record<string, unknown> }> = [
    { engine: 'pendwave', params: { n: 15, cycles: 12 } },
    { engine: 'orbits', params: { rings: 9 } },
    { engine: 'pi', params: { digits: 3 } },
    { engine: 'polyrhythm', params: { voices: 7 } },
    { engine: 'canon', params: { preset: 'pachelbel', voices: 3 } },
    { engine: 'galton', params: { rows: 10, balls: 160 } },
    { engine: 'race', params: { mode: 'brachi' } },
    { engine: 'race', params: { mode: 'tauto' } },
    { engine: 'sieve', params: { N: 120 } },
    { engine: 'sorting', params: { n: 24, algo: 'quick' } },
    { engine: 'hop', params: { songId: 'canon' } },
    { engine: 'rain', params: { songId: 'elise' } },
    { engine: 'ring', params: { songId: 'ode' } },
    { engine: 'multiply', params: {} },
  ];

  for (const tc of cases) {
    const shortScene = buildScene(baseWorkbenchSpec(tc.engine, { ...tc.params, dur: 14 }), PORTRAIT_LAYOUT);
    const longScene = buildScene(baseWorkbenchSpec(tc.engine, { ...tc.params, dur: 32 }), PORTRAIT_LAYOUT);
    assert.ok(
      longScene.duration - shortScene.duration >= 6,
      `Expected ${tc.engine} (${JSON.stringify(tc.params)}) duration to scale with dur: short=${shortScene.duration}, long=${longScene.duration}`
    );
  }
});

test('pi, galton, and canon honor voice, scale, preset, and voices overrides', () => {
  const piA = buildScene(baseWorkbenchSpec('pi', { digits: 2, voice: 'bell', scale: 0, dur: 18 }), PORTRAIT_LAYOUT);
  const piB = buildScene(baseWorkbenchSpec('pi', { digits: 2, voice: 'rhodes', scale: 4, dur: 18 }), PORTRAIT_LAYOUT);
  assert.ok(piA.audio.some((e) => e.voice === 'bell'));
  assert.ok(piB.audio.some((e) => e.voice === 'rhodes'));
  assert.notDeepEqual(
    piA.audio.map((e) => Math.round(e.f * 10)),
    piB.audio.map((e) => Math.round(e.f * 10))
  );

  const galA = buildScene(baseWorkbenchSpec('galton', { rows: 9, balls: 80, voice: 'kalimba', dur: 16 }), PORTRAIT_LAYOUT);
  const galB = buildScene(baseWorkbenchSpec('galton', { rows: 9, balls: 80, voice: 'pluck', dur: 16 }), PORTRAIT_LAYOUT);
  assert.ok(galA.audio.some((e) => e.voice === 'kalimba'));
  assert.ok(galB.audio.some((e) => e.voice === 'pluck'));

  const canonA = buildScene(
    baseWorkbenchSpec('canon', { preset: 'pachelbel', voices: 2, voice: 'bell', scale: 0, dur: 20 }),
    PORTRAIT_LAYOUT
  );
  const canonB = buildScene(
    baseWorkbenchSpec('canon', { preset: 'frere', voices: 4, voice: 'celesta', scale: 5, dur: 20 }),
    PORTRAIT_LAYOUT
  );
  assert.ok(canonA.audio.some((e) => e.voice === 'bell'));
  assert.ok(canonB.audio.some((e) => e.voice === 'celesta'));
  assert.ok(canonB.audio.length > canonA.audio.length, '4 voices should schedule more events than 2 voices');
  assert.notDeepEqual(
    canonA.audio.slice(0, 8).map((e) => Math.round(e.f * 10)),
    canonB.audio.slice(0, 8).map((e) => Math.round(e.f * 10))
  );
});

test('updateSpecCreative clears remote_url, visual_qa, auto_qa, updates video render_id, and emits invalidatedRenderIds', () => {
  const db = structuredClone(createSeedDatabase());
  const ch = db.channels[0];

  const wbEnq = enqueueWorkbenchItems(
    db,
    ch.id,
    [
      {
        id: 'canon-tune-inval',
        baseId: 'canon-tune-inval',
        engine: 'canon',
        params: { preset: 'pachelbel', voices: 3, dur: 22, voice: 'marimba', scale: 0 },
        seed: 31415,
        theme: 4,
        category: 'music',
        catLabel: '🎼 严格卡农',
        title: 'Canon Before Tuning',
        hook: 'Voice 1',
        description: 'Canon before tuning',
        tags: ['canon'],
        filename: 'canon-tune-inval',
        durationSec: 22,
      },
    ],
    { autoSchedule: true }
  );

  const wbSpecId = wbEnq.entries[0].specId;
  const wbRender = db.renders.find((r) => r.id === wbEnq.entries[0].renderId)!;
  wbRender.media_ready = true;
  wbRender.media_bytes = 3_100_000;
  wbRender.media_uploaded_at = '2026-12-01T00:00:00.000Z';
  wbRender.remote_url = '/api/renders/' + wbRender.id + '/mp4';
  wbRender.visual_qa = {
    model: 'test-model',
    passed: true,
    occlusion_risk: 'none',
    hook_readable: true,
    summary: 'OK',
    issues: [],
    checked_at: '2026-12-01T00:00:00.000Z',
  };
  wbRender.auto_qa = {
    qa_score: 1,
    qa_passed: true,
    checks: [],
    meta: { duration_sec: 22, template: 'canon', frames_sampled: 8, audio_samples: 100, events: 20 },
  };

  const resWb = updateSpecCreative(db, wbSpecId, {
    paramsPatch: { voice: 'celesta', scale: 4, dur: 17 },
    theme: 7,
  });

  assert.equal(resWb.render?.media_ready, false);
  assert.equal(resWb.render?.media_bytes, null);
  assert.equal(resWb.render?.media_uploaded_at, null);
  assert.equal(resWb.render?.remote_url, null);
  assert.equal(resWb.render?.visual_qa, undefined);
  assert.equal(resWb.render?.auto_qa, undefined);
  assert.deepEqual(resWb.invalidatedRenderIds, [wbRender.id]);

  // Native Studio spec should re-bind non-published scheduled videos to the new render_id
  const nativeSpec = db.specs.find((s) => !db.renders.some((r) => r.spec_id === s.id && r.workbench_meta));
  assert.ok(nativeSpec);
  const oldNativeRender = db.renders.find((r) => r.spec_id === nativeSpec.id)!;
  db.videos.push({
    id: 'vid-native-test',
    channel_id: ch.id,
    spec_id: nativeSpec.id,
    render_id: oldNativeRender.id,
    yt_video_id: null,
    idempotency_key: 'upload:vid-native-test',
    state: 'scheduled',
    scheduled_at: '2026-12-07T16:00:00.000Z',
    published_at: null,
    privacy: 'private',
    title: nativeSpec.spec.publish.title,
    description: nativeSpec.spec.publish.description,
    first_comment: '',
    first_comment_posted: false,
    quota_deferred: false,
  });

  const resNative = updateSpecCreative(db, nativeSpec.id, {
    audioPatch: { instrument: 'bell', tempoBpm: 132 },
  });
  assert.ok(resNative.render);
  assert.notEqual(resNative.render.id, oldNativeRender.id);
  assert.ok(resNative.invalidatedRenderIds.includes(oldNativeRender.id));
  const updatedVid = db.videos.find((v) => v.id === 'vid-native-test')!;
  assert.equal(updatedVid.render_id, resNative.render.id);
});

test('16:9 episode cards & episode packaging plan enforce visual continuity and clean timecodes', () => {
  const recipes = buildCatalog().slice(0, 4);
  const picks: CompilationRecipePick[] = recipes.map((r, i) => {
    const spec = r.spec(i);
    // Deliberately mix light (0, 2) and dark (4, 7) themes
    spec.theme = i % 2 === 0 ? 0 : 4;
    const sc = buildScene(spec, LANDSCAPE_LAYOUT);
    const payload = toWorkbenchEnqueueItem(spec, sc.duration);
    return {
      recipeId: r.id,
      variant: i,
      spec,
      durationSec: Math.round(sc.duration),
      payload,
    };
  });

  const chapters = picks.map((p, idx) => ({
    key: `${p.recipeId}:${idx}`,
    recipeId: p.recipeId,
    spec: p.spec,
    durationSec: p.durationSec,
    voiceOverride: idx === 1 ? ('celesta' as const) : undefined,
  }));

  const darkPlan = buildEpisodePlan(chapters, {
    episodeTitle: 'Widescreen Continuity Test',
    episodeSubtitle: 'Curated deterministic physics',
    continuityMode: 'unified_dark',
    unifiedThemeIdx: 4,
    includeIntro: true,
    includeBumpers: true,
    includeOutro: true,
  });

  assert.equal(darkPlan.segments[0]?.kind, 'intro');
  assert.equal(darkPlan.segments[darkPlan.segments.length - 1]?.kind, 'outro');
  assert.ok(darkPlan.fadeSec > 0);
  for (const seg of darkPlan.segments) {
    assert.equal(THEMES[seg.themeIdx].isLight, false, `Expected dark theme on ${seg.id} in unified_dark mode`);
  }
  const ch2 = darkPlan.segments.find((s) => s.kind === 'chapter' && s.chapterIndex === 2);
  assert.ok(ch2 && ch2.kind === 'chapter');
  assert.equal((ch2.chapterItem.spec.params as Record<string, unknown>).voice, 'celesta');

  assert.equal(darkPlan.chapterMarkers.length, 4);
  assert.ok(darkPlan.chapterMarkers[0].timecode === '00:03' || darkPlan.chapterMarkers[0].timecode === '00:02');

  const lightPlan = buildEpisodePlan(chapters, {
    episodeTitle: 'Paper Edition',
    episodeSubtitle: 'Unified drafting aesthetic',
    continuityMode: 'unified_light',
    unifiedThemeIdx: 0,
    includeIntro: false,
    includeBumpers: false,
    includeOutro: true,
  });
  for (const seg of lightPlan.segments) {
    assert.equal(THEMES[seg.themeIdx].isLight, true, `Expected light theme on ${seg.id} in unified_light mode`);
  }
  assert.equal(lightPlan.chapterMarkers[0].timecode, '00:00');
  assert.equal(formatEpisodeTimecode(3665), '1:01:05');

  // Verify intro, bumper, and outro procedural 16:9 scenes build cleanly without HUD bar
  const introScene = buildEpisodeIntroScene({
    title: 'Widescreen Episode',
    subtitle: 'Four connected physics music chapters',
    theme: THEMES[4],
    totalDurationLabel: '01:40',
    chapters: chapters.map((c, idx) => ({
      index: idx + 1,
      title: c.spec.title,
      engineLabel: c.spec.engine,
      durationSec: c.durationSec,
    })),
  });
  const bumperScene = buildChapterBumperScene({
    chapterIndex: 2,
    totalChapters: 4,
    title: chapters[1].spec.title,
    hook: chapters[1].spec.hook,
    engineLabel: chapters[1].spec.engine,
    theme: THEMES[4],
  });
  const outroScene = buildEpisodeOutroScene({
    title: 'Widescreen Episode',
    chaptersCount: 4,
    totalDurationLabel: '01:40',
    theme: THEMES[4],
  });

  assert.equal(introScene.hideHudBar, true);
  assert.equal(bumperScene.hideHudBar, true);
  assert.equal(outroScene.hideHudBar, true);
  assert.ok(introScene.audio.length >= 4);
  assert.ok(bumperScene.audio.length >= 2);
  assert.ok(outroScene.audio.length >= 3);
});
