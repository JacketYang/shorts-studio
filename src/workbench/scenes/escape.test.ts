import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog } from '../catalog/catalog';
import { buildScene } from './index';
import { LANDSCAPE_LAYOUT, PORTRAIT_LAYOUT } from '../engine/types';
import { BALL_SKINS, THEMES, getActiveBallSkin } from '../engine/util';

function makeRecordingCtx() {
  const texts: string[] = [];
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
    fillText(s: string) { texts.push(s); },
    setLineDash() {},
  } as unknown as CanvasRenderingContext2D;
  return { ctx, texts };
}

test('all 3 escape recipes hit 22-28s target, immediate audio onset, escalating events, and final ESCAPED payoff', () => {
  const escapeRecipes = buildCatalog().filter((r) => r.engine === 'escape');
  assert.equal(escapeRecipes.length, 3);

  for (const r of escapeRecipes) {
    const spec = r.spec(0);
    const scene = buildScene(spec, PORTRAIT_LAYOUT);
    assert.ok(scene.duration >= 22 && scene.duration <= 28, `${r.id} duration ${scene.duration}s out of 22-28s sweet spot`);
    assert.ok(scene.audio.length >= 25, `${r.id} too few audio events: ${scene.audio.length}`);
    const firstT = Math.min(...scene.audio.map((e) => e.t));
    assert.ok(firstT <= 0.35, `${r.id} first audio onset too late: ${firstT}s`);
    const thuds = scene.audio.filter((e) => e.voice === 'thud');
    const expectedRings = (spec.params as { rings: number }).rings;
    assert.equal(thuds.length, expectedRings, `${r.id} expected ${expectedRings} ring shatter thuds, got ${thuds.length}`);

    const early = makeRecordingCtx();
    scene.draw(early.ctx, 0.5);
    assert.ok(
      early.texts.some((t) => t.includes('RINGS LEFT')),
      `${r.id} missing RINGS LEFT HUD at t=0.5s: ${early.texts.join(' | ')}`
    );

    const late = makeRecordingCtx();
    scene.draw(late.ctx, scene.duration - 0.3);
    assert.ok(
      late.texts.some((t) => t.includes('ESCAPED!')),
      `${r.id} missing ESCAPED! victory banner near end: ${late.texts.join(' | ')}`
    );
    assert.equal(getActiveBallSkin(), 'classic');
  }
});

test('escape engine renders cleanly in both portrait and landscape across all skins and themes', () => {
  const base = buildCatalog().find((r) => r.id === 'escape-pingpong-5')!;
  const spec = base.spec(0);

  for (const layout of [PORTRAIT_LAYOUT, LANDSCAPE_LAYOUT]) {
    const scene = buildScene(spec, layout);
    const { ctx, texts } = makeRecordingCtx();
    scene.draw(ctx, 1.0);
    scene.draw(ctx, scene.duration * 0.52);
    scene.draw(ctx, scene.duration - 0.4);
    assert.ok(texts.some((t) => t.includes('ESCAPED!')), `Missing victory banner in ${layout.kind}`);
  }

  for (const skin of BALL_SKINS) {
    for (let ti = 0; ti < THEMES.length; ti++) {
      const s = {
        ...spec,
        theme: ti,
        params: { ...(spec.params as Record<string, unknown>), ballSkin: skin.id },
      };
      const scene = buildScene(s, PORTRAIT_LAYOUT);
      const { ctx } = makeRecordingCtx();
      scene.draw(ctx, 12.5);
      assert.equal(getActiveBallSkin(), 'classic', `Skin ${skin.id} leaked on theme ${ti}`);
    }
  }
});
