import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog } from '../catalog/catalog.ts';
import { buildScene } from './index.ts';

function maxAudioEndSec(audio: Array<{ t: number; dur?: number }>): number {
  let maxEnd = 0;
  for (const ev of audio) {
    const end = ev.t + (ev.dur ?? 0);
    if (end > maxEnd) maxEnd = end;
  }
  return maxEnd;
}

test('rps scene with 2BB0 params eliminates dead-air tail after winner settles', () => {
  const built = buildScene({
    id: 'rps-arena-60',
    engine: 'rps',
    theme: 0,
    seed: 1898079907,
    params: { perFaction: 20, dur: 28, scale: 1, voice: 'marimba' },
    category: 'battle',
    catLabel: '⚔️ 三方阵营混战',
    title: '60 RPS Agents Battle for Total Dominance',
    hook: '20 each',
    description: 'rps battle test',
    tags: ['rps'],
    filename: 'rps-arena-60',
  });

  assert.ok(built.audio.length >= 20, `Expected >= 20 audio events, got ${built.audio.length}`);
  const endSec = maxAudioEndSec(built.audio);
  const gap = built.duration - endSec;
  assert.ok(
    gap <= 1.8,
    `Expected trailing gap <= 1.8s after battle finishes, got gap=${gap.toFixed(2)}s (dur=${built.duration}, audioEnd=${endSec.toFixed(2)})`,
  );
  assert.ok(
    built.audio.every((ev) => ev.t <= built.duration - 0.04),
    'All audio note start timestamps should occur before scene ends',
  );
});

test('sortrace scene finishes sweep & victory chord tightly within 1.8s of scene duration', () => {
  for (const dur of [16, 28]) {
    const built = buildScene({
      id: `sortrace-dur-${dur}`,
      engine: 'sortrace',
      theme: 1,
      seed: 424242,
      params: { leftAlgo: 'bubble', rightAlgo: 'quick', n: 36, dur, scale: 0, voice: 'blip' },
      category: 'sort',
      catLabel: '📊 排序竞技',
      title: 'Bubble Sort vs Quick Sort',
      hook: 'Race',
      description: 'sortrace test',
      tags: ['sort'],
      filename: `sortrace-dur-${dur}`,
    });

    assert.ok(built.audio.length > 30);
    const endSec = maxAudioEndSec(built.audio);
    const gap = built.duration - endSec;
    assert.ok(
      gap <= 1.8,
      `Expected sortrace(dur=${dur}) trailing gap <= 1.8s, got ${gap.toFixed(2)}s (dur=${built.duration}, audioEnd=${endSec.toFixed(2)})`,
    );
  }
});

test('all catalog recipes keep audio coverage tight without 4+ second dead tails', () => {
  const recipes = buildCatalog();
  assert.ok(recipes.length > 50);

  for (const recipe of recipes) {
    const spec = recipe.spec(0);
    const built = buildScene(spec);
    assert.ok(built.duration > 0, `Recipe ${recipe.id} should have positive duration`);
    assert.ok(built.audio.length > 0, `Recipe ${recipe.id} should produce audio events`);
    const endSec = maxAudioEndSec(built.audio);
    const gap = built.duration - endSec;
    const maxAllowedGap = spec.engine === 'rps' || spec.engine === 'sortrace' ? 1.8 : 2.5;
    assert.ok(
      gap <= maxAllowedGap,
      `Recipe ${recipe.id} (${spec.engine}) has excessive trailing audio gap ${gap.toFixed(2)}s (dur=${built.duration}, audioEnd=${endSec.toFixed(2)})`,
    );
  }
});
