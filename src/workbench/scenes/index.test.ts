import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScene } from './index';
import type { VideoSpec } from '../engine/types';

test('buildScene scales duration, audio timestamps, echo, and draw timeline for tempoScale', () => {
  const baseSpec: VideoSpec = {
    id: 'test-hop-1',
    engine: 'hop',
    params: { song: 'canon', tempoScale: 1, echo: true },
    seed: 12345,
    theme: 0,
    category: 'music',
    catLabel: '🎵 旋律弹跳',
    title: 'Test Hop',
    hook: 'Test Hook',
    description: 'Test',
    tags: [],
    filename: 'test-hop-1',
  };

  const base = buildScene(baseSpec);
  const fast = buildScene({
    ...baseSpec,
    params: { song: 'turkish', tempoScale: 2, echo: false, voice: 'celesta' },
  });

  assert.equal(fast.echo, false);
  assert.ok(base.duration > 10);
  assert.ok(Math.abs(fast.duration - Math.max(4, base.duration / 2)) < 0.05);

  const sameSongFast = buildScene({
    ...baseSpec,
    params: { song: 'canon', tempoScale: 2, echo: false },
  });
  assert.equal(sameSongFast.audio.length, base.audio.length);
  for (let i = 0; i < Math.min(8, base.audio.length); i++) {
    assert.ok(Math.abs(sameSongFast.audio[i].t - base.audio[i].t / 2) < 1e-6);
  }
});

test('buildScene transposes non-melody audio frequencies by semitones without altering melody count', () => {
  const baseLorenz: VideoSpec = {
    id: 'test-lorenz-1',
    engine: 'lorenz',
    params: { tempoScale: 1, transpose: 0 },
    seed: 999,
    theme: 1,
    category: 'math',
    catLabel: '📐 数学图形',
    title: 'Test Lorenz',
    hook: 'Chaos',
    description: 'Test',
    tags: [],
    filename: 'test-lorenz-1',
  };

  const base = buildScene(baseLorenz);
  const octaveUp = buildScene({
    ...baseLorenz,
    params: { tempoScale: 1, transpose: 12 },
  });

  assert.equal(octaveUp.audio.length, base.audio.length);
  assert.ok(base.audio.length > 0);
  for (let i = 0; i < Math.min(5, base.audio.length); i++) {
    assert.ok(Math.abs(octaveUp.audio[i].f - base.audio[i].f * 2) < 1e-5);
  }
});

import { buildCatalog } from '../catalog/catalog';
import { synth } from '../engine/audio';
import { drawFrame } from '../engine/frame';
import { THEMES } from '../engine/util';
import { ALGOS } from './sorting';

test('all 91 curated catalog recipes across 27 engines and 11 sorting algos deliver immediate audio onset (<=0.35s) and Shorts sweet-spot duration', () => {
  const recipes = buildCatalog();
  const checkedEngines = new Set<string>();
  assert.equal(recipes.length, 91);
  assert.equal(Object.keys(ALGOS).length, 11);

  for (const r of recipes) {
    checkedEngines.add(r.engine);
    const spec = r.spec(0);
    const scene = buildScene(spec);
    assert.ok(scene.audio.length > 0, `Engine ${r.engine} (${r.id}) produced no audio events`);
    const firstNoteT = Math.min(...scene.audio.map((e) => e.t));
    assert.ok(
      firstNoteT <= 0.35,
      `Engine ${r.engine} (${r.id}) first audio onset too late: ${firstNoteT.toFixed(3)}s`
    );
    const minDur = r.engine === 'pi' ? 6 : 9.0;
    assert.ok(
      scene.duration >= minDur && scene.duration <= 30.5,
      `Engine ${r.engine} (${r.id}) duration out of Shorts sweet spot: ${scene.duration.toFixed(1)}s`
    );
  }
  assert.equal(checkedEngines.size, 27);
});

test('audio synth soft-limiter maintains headroom (<=0.92) while keeping solo intro loud beside chord bursts', () => {
  const events = [
    { t: 0.1, f: 440, voice: 'marimba' as const, v: 0.7 },
    ...Array.from({ length: 24 }, (_, i) => ({
      t: 2.0,
      f: 261.63 + i * 25,
      voice: 'celesta' as const,
      v: 0.85,
    })),
  ];
  const { L, R } = synth(events, 3.2, false);
  let peak = 0;
  let introSq = 0;
  const introSamples = Math.floor(0.5 * 44100);
  for (let i = 0; i < L.length; i++) {
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
    if (i >= Math.floor(0.1 * 44100) && i < introSamples) {
      introSq += L[i] * L[i];
    }
  }
  const introRms = Math.sqrt(introSq / (introSamples - Math.floor(0.1 * 44100)));
  assert.ok(peak <= 0.92, `Peak exceeded soft-limiter ceiling: ${peak}`);
  assert.ok(introRms >= 0.04, `Solo intro RMS too quiet next to chord burst: ${introRms}`);
});

test('drawFrame renders hook immediately visible at t=0 (alpha >= 0.85) and draws progress bar', () => {
  const textCalls: Array<{ text: string; alpha: number; y: number }> = [];
  const rectCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
  let curAlpha = 1;
  const stack: number[] = [];
  const gradStub = { addColorStop() {} };
  const fakeCtx = {
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    shadowColor: '',
    shadowBlur: 0,
    get globalAlpha() { return curAlpha; },
    set globalAlpha(v: number) { curAlpha = v; },
    save() { stack.push(curAlpha); },
    restore() { curAlpha = stack.pop() ?? 1; },
    createLinearGradient() { return gradStub; },
    createRadialGradient() { return gradStub; },
    measureText(s: string) { return { width: s.length * 32 }; },
    fillRect(x: number, y: number, w: number, h: number) { rectCalls.push({ x, y, w, h }); },
    strokeRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    arcTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    fillText(text: string, _x: number, y: number) { textCalls.push({ text, alpha: curAlpha, y }); },
  } as unknown as CanvasRenderingContext2D;

  drawFrame(fakeCtx, { duration: 22, audio: [], draw() {} }, THEMES[1], 'Watch till 22s', 0);
  const hookDraw = textCalls.find((c) => c.text.includes('Watch'));
  assert.ok(hookDraw, 'Hook text should be drawn at t=0');
  assert.ok(hookDraw.alpha >= 0.85, `Frame 0 hook alpha should be >= 0.85, got ${hookDraw.alpha}`);
  assert.ok(hookDraw.y >= 200 && hookDraw.y <= 300, `Hook y should sit cleanly in safe zone, got ${hookDraw.y}`);
  const progressBg = rectCalls.find((r) => r.h === 5 && r.w === 540);
  assert.ok(progressBg, 'Anticipation progress bar track should be drawn');
});

import { BALL_SKINS, ballSkinColor, getActiveBallSkin, normalizeBallSkin, withBallSkin } from '../engine/util';

test('normalizeBallSkin and withBallSkin handle valid/invalid skins, unique slots, and restore cleanly on throw', () => {
  assert.equal(normalizeBallSkin('billiard'), 'billiard');
  assert.equal(normalizeBallSkin('tennis'), 'tennis');
  assert.equal(normalizeBallSkin('pingpong'), 'pingpong');
  assert.equal(normalizeBallSkin('marble'), 'marble');
  assert.equal(normalizeBallSkin('unknown-skin'), 'classic');
  assert.equal(normalizeBallSkin(null), 'classic');

  assert.equal(getActiveBallSkin(), 'classic');
  withBallSkin('billiard', () => {
    assert.equal(getActiveBallSkin(), 'billiard');
    // Distinct colors map sequentially to unique billiard palette slots (no collisions in 0..7)
    const billiardCols = new Set(Array.from({ length: 8 }, (_, i) => ballSkinColor(`hsl(${i * 30},80%,60%)`)));
    assert.equal(billiardCols.size, 8);
    withBallSkin('tennis', () => {
      assert.equal(getActiveBallSkin(), 'tennis');
      assert.equal(ballSkinColor('#ff0000'), '#C8E61E');
    });
    assert.equal(getActiveBallSkin(), 'billiard');
  });
  withBallSkin('pingpong', () => {
    const pp = Array.from({ length: 4 }, (_, i) => ballSkinColor(`c${i}`));
    assert.equal(pp[0], '#F97316');
    assert.equal(pp[1], '#ECE6DA');
    assert.equal(pp[2], '#F97316');
    assert.equal(pp[3], '#ECE6DA');
  });
  assert.equal(getActiveBallSkin(), 'classic');

  assert.throws(() => {
    withBallSkin('pingpong', () => {
      assert.equal(getActiveBallSkin(), 'pingpong');
      throw new Error('boom');
    });
  });
  assert.equal(getActiveBallSkin(), 'classic');
});

test('buildScene draws every tactile ballSkin cleanly without leaking active skin', () => {
  const gradStub = { addColorStop() {} };
  const fakeCtx = {
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    shadowColor: '',
    shadowBlur: 0,
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    clip() {},
    createLinearGradient() { return gradStub; },
    createRadialGradient() { return gradStub; },
    measureText(s: string) { return { width: s.length * 10 }; },
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    arcTo() {},
    ellipse() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    fillText() {},
    setLineDash() {},
  } as unknown as CanvasRenderingContext2D;

  for (const skin of BALL_SKINS) {
    const spec: VideoSpec = {
      id: `skin-${skin.id}`,
      engine: 'pendwave',
      params: { n: 12, dur: 18, ballSkin: skin.id },
      seed: 42,
      theme: 0,
      category: 'music',
      catLabel: 'Wave',
      title: `Test ${skin.id}`,
      hook: 'Watch',
      description: 'Test',
      tags: [],
      filename: `skin-${skin.id}`,
    };
    const scene = buildScene(spec);
    scene.draw(fakeCtx, 2.5);
    assert.equal(getActiveBallSkin(), 'classic', `Skin ${skin.id} leaked after draw`);
  }
});

test('tactile sports foley voices (billiard, pingpong, tennis) synthesize cleanly within limiter ceiling', () => {
  for (const voice of ['billiard', 'pingpong', 'tennis'] as const) {
    const { L, R } = synth(
      [
        { t: 0.05, f: 440, voice, v: 0.8 },
        { t: 0.35, f: 660, voice, v: 0.9 },
        { t: 0.7, f: 880, voice, v: 0.7 },
      ],
      1.4,
      true
    );
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < L.length; i++) {
      peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
      sumSq += L[i] * L[i];
    }
    const rms = Math.sqrt(sumSq / L.length);
    assert.ok(Number.isFinite(peak) && peak <= 0.92, `${voice} peak out of range: ${peak}`);
    assert.ok(rms > 0.02, `${voice} produced too quiet audio: ${rms}`);
  }
});


