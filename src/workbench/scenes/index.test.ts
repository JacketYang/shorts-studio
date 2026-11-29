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

test('all 215 catalog recipes across 19 engines and 11 sorting algos deliver immediate audio onset (<=0.35s) and Shorts sweet-spot duration', () => {
  const recipes = buildCatalog();
  const checkedEngines = new Set<string>();
  assert.equal(recipes.length, 215);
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
      scene.duration >= minDur && scene.duration <= 27.5,
      `Engine ${r.engine} (${r.id}) duration out of Shorts sweet spot: ${scene.duration.toFixed(1)}s`
    );
  }
  assert.equal(checkedEngines.size, 19);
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

