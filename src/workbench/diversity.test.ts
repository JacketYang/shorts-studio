import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog } from './catalog/catalog.ts';
import {
  auditWorkbenchSpecStrict,
  buildAuditContextFromHistory,
  computeEngineBoostsFromRemote,
  findPassingVariant,
  GATE_A_BLOCKED_ENGINES,
  pickCompilationRecipeBatch,
  pickDiversePassBatch,
} from './diversity.ts';
import { toWorkbenchEnqueueItem, workbenchItemToStudioSpec } from './bridge.ts';
import { THEMES } from './engine/util.ts';
import { buildScene } from './scenes/index.ts';
import type { ChannelProfile } from '../domain/types.ts';

function makeStrictProfile(): ChannelProfile {
  return {
    channel_id: 'ch-test',
    locale: 'en-US',
    niche: 'Physics & Music Simulation',
    brand: {
      primary_color: '#1e3a8a',
      palette_family: 'pastel',
      tone_rules: 'clear, technical, zero clickbait',
      forbidden_topics: ['clickbait', 'copyrighted pop songs'],
    },
    allowed_templates: ['melody-bounce', 'ball-sort', 'pendulum-wave', 'orbit-sync'],
    review_mode: 'L1',
    trust_level: 1,
    novelty_mode: 'block',
    daily_cap: 3,
    is_new_channel: false,
    tz: 'America/New_York',
    posting_windows: [['17:00', '19:00']],
    ai_budget_monthly_usd: 5,
  };
}

test('pickDiversePassBatch selects 7 items across engines and light/dark themes that ALL strictly pass', () => {
  const recipes = buildCatalog();
  const profile = makeStrictProfile();
  const ctx = buildAuditContextFromHistory({
    channelProfile: profile,
    specs: [],
    renders: [],
    videos: [],
    remoteTitles: [],
    now: new Date('2026-11-16T10:00:00.000Z'),
  });

  const batch = pickDiversePassBatch(recipes, 7, ctx);
  assert.equal(batch.picks.length, 7);

  const engines = new Set<string>();
  let lightCount = 0;
  let darkCount = 0;

  for (const pick of batch.picks) {
    assert.equal(
      pick.audit.passed,
      true,
      `Pick ${pick.spec.id} failed strict audit: ${pick.audit.reasons.join('; ')}`
    );
    assert.equal(pick.audit.novelty.verdict, 'pass');
    assert.equal(pick.audit.metadata.passed, true);
    engines.add(pick.spec.engine);
    const th = THEMES[pick.spec.theme % THEMES.length];
    if (th.isLight) lightCount++;
    else darkCount++;
  }

  assert.ok(engines.size >= 5, `Expected >= 5 distinct engines in batch, got ${engines.size}`);
  assert.ok(lightCount >= 2, `Expected >= 2 light-theme items in batch, got ${lightCount}`);
  assert.ok(darkCount >= 2, `Expected >= 2 dark-theme items in batch, got ${darkCount}`);
});

test('findPassingVariant escapes exact title + recent mechanic/music collisions without relaxing thresholds', () => {
  const recipes = buildCatalog();
  const profile = makeStrictProfile();
  const firstRecipe = recipes[0];
  const baseSpec = firstRecipe.spec(0);
  const baseStudio = workbenchItemToStudioSpec(toWorkbenchEnqueueItem(baseSpec, 25), 'ch-test');

  const now = new Date('2026-11-16T10:00:00.000Z');
  const ctx = buildAuditContextFromHistory({
    channelProfile: profile,
    specs: [
      {
        id: 'hist-1',
        channel_id: 'ch-test',
        spec: baseStudio,
        created_at: new Date(now.getTime() - 3600_000).toISOString(),
      },
      {
        id: 'hist-2',
        channel_id: 'ch-test',
        spec: baseStudio,
        created_at: new Date(now.getTime() - 7200_000).toISOString(),
      },
    ],
    renders: [],
    videos: [],
    remoteTitles: [baseSpec.title],
    now,
  });

  const beforeAudit = auditWorkbenchSpecStrict(baseSpec, ctx);
  assert.equal(beforeAudit.passed, false);

  const rerolled = findPassingVariant(firstRecipe, 0, ctx, 18);
  assert.ok(rerolled.variant > 0);
  assert.notEqual(rerolled.spec.title, baseSpec.title);
  assert.ok(
    rerolled.audit.score > beforeAudit.score,
    `Expected rerolled audit score (${rerolled.audit.score}) > collision score (${beforeAudit.score})`
  );
  // Wait: if R1 weekly cap (same mechanic >=2 in 7d) blocks single recipe reroll, metadata should still be clean
  assert.equal(rerolled.audit.metadata.passed, true);
});

test('computeEngineBoostsFromRemote rewards high-retention pendwave/rain and downweights low-stay sorting', () => {
  const boosts = computeEngineBoostsFromRemote([
    { title: '20 Pendulums, 22 Seconds: Watch Them Realign', views: 4551, stayed_to_watch_pct: 53.4, avg_view_pct: 89.2, subs_gained: 8 },
    { title: 'Falling Spheres Strike Every Chord of Ode to Joy', views: 1200, stayed_to_watch_pct: 62.2, avg_view_pct: 50.0, subs_gained: 1 },
    { title: 'Turning Array Inversions Into bell Arpeggios', views: 480, stayed_to_watch_pct: 24.4, avg_view_pct: 42.0, subs_gained: 0 },
  ]);

  assert.ok(boosts.pendwave > 1.5, `Expected strong positive boost for pendwave, got ${boosts.pendwave}`);
  assert.ok(boosts.rain > 0.5, `Expected positive boost for rain, got ${boosts.rain}`);
  assert.ok(boosts.sorting < -1.0, `Expected negative boost for sorting, got ${boosts.sorting}`);

  const recipes = buildCatalog();
  const ctx = buildAuditContextFromHistory({
    channelProfile: makeStrictProfile(),
    specs: [],
    renders: [],
    videos: [],
    remoteTitles: [],
    now: new Date('2026-11-16T10:00:00.000Z'),
  });
  const weighted = pickDiversePassBatch(recipes, 7, ctx, { analyticsBoost: boosts });
  assert.equal(weighted.picks.length, 7);
  assert.ok(weighted.picks.every((p) => p.audit.passed));
  assert.ok(weighted.picks.some((p) => p.spec.engine === 'pendwave'));
  assert.ok(weighted.picks.some((p) => p.spec.engine === 'rain'));

  // Regression: loop-inflated avg_view_pct (200%) on low-stay plinko must NOT beat 62% rain,
  // and 'Rainbow'/'Brain' substrings must not pollute rain.
  const loopChecked = computeEngineBoostsFromRemote([
    { title: '16 Balls, 4 Bins, Spiral Machine', views: 1156, stayed_to_watch_pct: 32.4, avg_view_pct: 207.7, subs_gained: 0 },
    { title: 'Quick Sort Turns Chaos Into a Rainbow', views: 1098, stayed_to_watch_pct: 26.3, avg_view_pct: 128.8, subs_gained: 0 },
    { title: 'When Falling Spheres Strike Every Chord of Ode to Joy', views: 1526, stayed_to_watch_pct: 61.9, avg_view_pct: 50, subs_gained: 0 },
  ]);
  assert.ok(loopChecked.plinko < -1.0, `Low-stay plinko with loop avgPct should be negative, got ${loopChecked.plinko}`);
  assert.ok(loopChecked.sorting < -1.0, `Rainbow sorting should match sorting and stay negative, got ${loopChecked.sorting}`);
  assert.ok(loopChecked.rain > 0.5, `True rain should not be diluted by Rainbow/plinko, got ${loopChecked.rain}`);
});

test('pickDiversePassBatch completes rapidly under dense channel history + remote titles', () => {
  const recipes = buildCatalog();
  const profile = makeStrictProfile();
  const now = new Date('2026-11-29T12:00:00.000Z');
  const historySpecs = recipes.slice(0, 27).map((r, idx) => {
    const s = r.spec(0);
    return {
      id: `hist-${idx}`,
      channel_id: 'ch-test',
      spec: workbenchItemToStudioSpec(toWorkbenchEnqueueItem(s, 25), 'ch-test'),
      created_at: new Date(now.getTime() - idx * 18 * 3600_000).toISOString(),
    };
  });
  const remoteTitles = recipes.slice(0, 50).map((r) => r.spec(0).title);
  const ctx = buildAuditContextFromHistory({
    channelProfile: profile,
    specs: historySpecs,
    renders: [],
    videos: [],
    remoteTitles,
    now,
  });

  const t0 = performance.now();
  const batch = pickDiversePassBatch(recipes, 7, ctx, {
    analyticsBoost: { pendwave: 1.15, ring: 0.8, hop: 0.75, rain: 0.74, sorting: -1.18 },
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(batch.picks.length, 7);
  assert.ok(batch.picks.every((p) => p.audit.passed));
  assert.ok(elapsedMs < 800, `Expected pickDiversePassBatch under 800ms, took ${Math.round(elapsedMs)}ms`);
});

test('pickDiversePassBatch with focus gate_a_bleed_stop blocks drag/short engines and locks >=20s duration', () => {
  const recipes = buildCatalog();
  const profile = makeStrictProfile();
  const ctx = buildAuditContextFromHistory({
    channelProfile: profile,
    specs: [],
    renders: [],
    videos: [],
    remoteTitles: [],
    now: new Date('2026-11-30T12:00:00.000Z'),
  });

  const batch = pickDiversePassBatch(recipes, 7, ctx, {
    focus: 'gate_a_bleed_stop',
    analyticsBoost: { pendwave: 1.2, rain: 0.9, sorting: -1.2, plinko: -1.1 },
  });

  assert.equal(batch.picks.length, 7);
  for (const p of batch.picks) {
    assert.equal(p.audit.passed, true);
    assert.equal(GATE_A_BLOCKED_ENGINES.has(p.spec.engine), false, `Unexpected blocked engine ${p.spec.engine}`);
    const dur = buildScene(p.spec).duration;
    assert.ok(dur >= 20, `Expected duration >= 20s in bleed-stop mode, got ${dur}s for ${p.spec.id}`);
  }
});

test('pickCompilationRecipeBatch selects diverse 20-35s high-retention chapters without blocked engines', () => {
  const recipes = buildCatalog();
  const comp = pickCompilationRecipeBatch(recipes, 8, {
    analyticsBoost: { pendwave: 1.2, rain: 0.9, canon: 0.9, sorting: -1.2 },
  });

  assert.equal(comp.picks.length, 8);
  assert.ok(comp.estimatedTotalSec >= 160, `Expected >=160s total, got ${comp.estimatedTotalSec}s`);
  const distinctEngines = new Set(comp.picks.map((p) => p.spec.engine));
  assert.ok(distinctEngines.size >= 4, `Expected >=4 distinct engines, got ${distinctEngines.size}`);
  for (const p of comp.picks) {
    assert.equal(GATE_A_BLOCKED_ENGINES.has(p.spec.engine), false);
    assert.ok(p.durationSec >= 20 && p.durationSec <= 35, `Expected 20-35s chapter, got ${p.durationSec}s`);
  }
});

test('pickCompilationRecipeBatch supports cohesive classical-arcade and pendulum-hypnosis theme curation', () => {
  const recipes = buildCatalog();
  const classical = pickCompilationRecipeBatch(recipes, 6, {
    themeId: 'classical-arcade',
  });
  assert.equal(classical.picks.length, 6);
  assert.equal(classical.themeId, 'classical-arcade');
  assert.match(classical.recommendedTitle, /Classical Masterpieces/i);
  const classicalAllowed = new Set(['hop', 'rain', 'ring', 'canon', 'multiply']);
  for (const p of classical.picks) {
    assert.ok(classicalAllowed.has(p.spec.engine), `Unexpected engine ${p.spec.engine} in classical theme`);
  }

  const pendulum = pickCompilationRecipeBatch(recipes, 6, {
    themeId: 'pendulum-hypnosis',
  });
  assert.equal(pendulum.picks.length, 6);
  assert.equal(pendulum.themeId, 'pendulum-hypnosis');
  const pendAllowed = new Set(['pendwave', 'orbits', 'dpend', 'lissa', 'spiro', 'epicycle']);
  for (const p of pendulum.picks) {
    assert.ok(pendAllowed.has(p.spec.engine), `Unexpected engine ${p.spec.engine} in pendulum theme`);
  }
});



