import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScene } from './index';
import { LANDSCAPE_LAYOUT, PORTRAIT_LAYOUT, type VideoSpec } from '../engine/types';
import { drawFrame } from '../engine/frame';
import { THEMES } from '../engine/util';

function makeRecordingCtx() {
  let drawOps = 0;
  let alpha = 1;
  const stack: number[] = [];
  const gradStub = { addColorStop() {} };
  const ctx = {
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowColor: '',
    shadowBlur: 0,
    get globalAlpha() { return alpha; },
    set globalAlpha(v: number) { alpha = v; },
    save() { stack.push(alpha); },
    restore() { alpha = stack.pop() ?? 1; },
    createLinearGradient() { return gradStub; },
    createRadialGradient() { return gradStub; },
    measureText(s: string) { return { width: s.length * 16 }; },
    fillRect() { drawOps++; },
    strokeRect() { drawOps++; },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    arcTo() {},
    roundRect() {},
    ellipse() {},
    closePath() {},
    fill() { drawOps++; },
    stroke() { drawOps++; },
    fillText() { drawOps++; },
    strokeText() { drawOps++; },
    translate() {},
    rotate() {},
    scale() {},
    clip() {},
    setLineDash() {},
  } as unknown as CanvasRenderingContext2D;
  return { ctx, getOps: () => drawOps };
}

function makeSpec(engine: string, params: Record<string, unknown>, seed = 4242): VideoSpec {
  return {
    id: `test-${engine}`,
    engine,
    params,
    seed,
    theme: 1,
    category: 'phys',
    catLabel: 'Test',
    title: `Test ${engine}`,
    hook: `Watch ${engine}`,
    description: 'Simulated with custom code, no real footage.',
    tags: [engine],
    filename: `test-${engine}`,
  };
}

test('new engines (sortrace, canon, rps) and upgraded loops (pendwave Mk2, times loop) run deterministically across portrait and landscape', () => {
  const specs: VideoSpec[] = [
    makeSpec('sortrace', { left: 'bubble', right: 'quick', n: 400, dur: 24, voice: 'marimba' }),
    makeSpec('canon', { preset: 'pachelbel', voices: 3, dur: 26, tempoScale: 1, voice: 'rhodes' }),
    makeSpec('rps', { total: 75, dur: 28, voice: 'marimba' }),
    makeSpec('pendwave', { n: 16, T: 28, K: 12, loopFade: true, dur: 28, view: 'wave', voice: 'marimba' }),
    makeSpec('times', { n: 200, k1: 8, dur: 28, loop: true, voice: 'celesta' }),
  ];

  for (const spec of specs) {
    const p1 = buildScene(spec, PORTRAIT_LAYOUT);
    const p2 = buildScene(spec, PORTRAIT_LAYOUT);
    assert.equal(p1.audio.length, p2.audio.length, `${spec.engine} should be deterministic by seed`);
    assert.equal(p1.duration, p2.duration);
    assert.ok(p1.duration >= 22 && p1.duration <= 30.5, `${spec.engine} duration ${p1.duration} out of 22-30s`);
    const firstT = Math.min(...p1.audio.map((e) => e.t));
    assert.ok(firstT <= 0.35, `${spec.engine} audio onset too late: ${firstT}`);

    const recPortrait = makeRecordingCtx();
    drawFrame(recPortrait.ctx, p1, THEMES[1], spec.hook, p1.duration * 0.45, PORTRAIT_LAYOUT);
    assert.ok(recPortrait.getOps() > 15, `${spec.engine} portrait drew too few ops`);

    const landScene = buildScene(spec, LANDSCAPE_LAYOUT);
    const recLand = makeRecordingCtx();
    drawFrame(recLand.ctx, landScene, THEMES[1], spec.hook, landScene.duration * 0.45, LANDSCAPE_LAYOUT);
    assert.ok(recLand.getOps() > 15, `${spec.engine} landscape drew too few ops`);
  }
});

test('rps arena converges to a deterministic winner highlight and plays completion chord before end', () => {
  const spec = makeSpec('rps', { total: 75, dur: 28, voice: 'marimba' }, 777);
  const scene = buildScene(spec, PORTRAIT_LAYOUT);
  assert.ok(scene.audio.length >= 20);
  const lastAudioT = Math.max(...scene.audio.map((e) => e.t));
  assert.ok(lastAudioT < scene.duration, 'RPS win chord must play before scene ends');

  const recEnd = makeRecordingCtx();
  drawFrame(recEnd.ctx, scene, THEMES[0], spec.hook, scene.duration - 0.1, PORTRAIT_LAYOUT);
  assert.ok(recEnd.getOps() > 10);
});

test('new engines (chladni, gravity, polyrhythm, torus3d) run deterministically across portrait and landscape with rich frames and early audio', () => {
  const specs: VideoSpec[] = [
    makeSpec('chladni', {
      modes: [[2, 3, 1, 1], [3, 5, 1, -1], [4, 7, 1, 1], [5, 8, 1, -1]],
      freqs: [220, 329.63, 440, 587.33],
      grains: 1100,
      dur: 24,
      voice: 'celesta',
    }),
    makeSpec('gravity', { preset: 'figure8', dur: 24, voice: 'rhodes' }),
    makeSpec('polyrhythm', { ratios: [3, 4, 5, 6, 7, 8], T: 22, voice: 'marimba' }),
    makeSpec('torus3d', { pq: [3, 5], beads: 7, dur: 23, voice: 'pluck' }),
  ];

  for (const spec of specs) {
    const p1 = buildScene(spec, PORTRAIT_LAYOUT);
    const p2 = buildScene(spec, PORTRAIT_LAYOUT);
    assert.equal(p1.audio.length, p2.audio.length, `${spec.engine} should be deterministic by seed`);
    assert.equal(p1.duration, p2.duration);
    assert.ok(p1.duration >= 20 && p1.duration <= 28, `${spec.engine} duration ${p1.duration} out of 20-28s`);
    assert.ok(p1.audio.length >= 10, `${spec.engine} should have >= 10 audio notes, got ${p1.audio.length}`);
    const firstT = Math.min(...p1.audio.map((e) => e.t));
    assert.ok(firstT <= 0.35, `${spec.engine} audio onset too late: ${firstT}`);

    const landScene = buildScene(spec, LANDSCAPE_LAYOUT);
    for (const frac of [0.15, 0.5, 0.9]) {
      const recPortrait = makeRecordingCtx();
      drawFrame(recPortrait.ctx, p1, THEMES[2], spec.hook, p1.duration * frac, PORTRAIT_LAYOUT);
      assert.ok(recPortrait.getOps() > 20, `${spec.engine} portrait at ${frac} drew too few ops`);

      const recLand = makeRecordingCtx();
      drawFrame(recLand.ctx, landScene, THEMES[2], spec.hook, landScene.duration * frac, LANDSCAPE_LAYOUT);
      assert.ok(recLand.getOps() > 20, `${spec.engine} landscape at ${frac} drew too few ops`);
    }
  }
});

