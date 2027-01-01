import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog } from '../catalog/catalog';
import { buildScene } from './index';
import { LANDSCAPE_LAYOUT, PORTRAIT_LAYOUT } from '../engine/types';
import { THEMES } from '../engine/util';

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

test('all 4 chamfer recipes (3,4,5,6 sides) use distinct themes, 19-24s pacing, fast audio onset, cliff reveal, and seamless loop', () => {
  const recipes = buildCatalog().filter((r) => r.engine === 'chamfer');
  assert.equal(recipes.length, 4);

  const startSet = new Set<number>();
  const themeSet = new Set<number>();
  const durSet = new Set<number>();

  for (const r of recipes) {
    const spec = r.spec(0);
    const startNum = (spec.params as { startSides: number }).startSides;
    startSet.add(startNum);
    themeSet.add(spec.theme);

    const scene = buildScene(spec, PORTRAIT_LAYOUT);
    durSet.add(scene.duration);
    assert.ok(scene.duration >= 19 && scene.duration <= 24, `${r.id} dur ${scene.duration}s out of 19-24s range`);
    assert.equal(scene.hideHudBar, true, `${r.id} should hide default HUD bar for minimalist look`);
    assert.equal(scene.hideHook, true, `${r.id} should render custom 2-line hook without double-drawing`);
    assert.ok(scene.audio.length >= 16, `${r.id} too few audio events: ${scene.audio.length}`);
    const firstT = Math.min(...scene.audio.map((e) => e.t));
    assert.ok(firstT <= 0.35, `${r.id} audio onset too late: ${firstT}s`);

    const start = makeRecordingCtx();
    scene.draw(start.ctx, 0.05);
    const startSides = String(startNum);
    assert.ok(start.texts.includes(startSides), `${r.id} should show starting side count ${startSides} inside polygon`);
    assert.ok(start.texts.includes('360'), `${r.id} should show 360 reference sphere at start`);
    assert.ok(start.texts.includes('1 corner'), `${r.id} should render '1 corner' hook accent`);

    const cliff = makeRecordingCtx();
    scene.draw(cliff.ctx, scene.duration - 2.0);
    assert.ok(cliff.texts.includes('360'), `${r.id} should reach 360 sides at cliff reveal`);

    const loopEnd = makeRecordingCtx();
    scene.draw(loopEnd.ctx, scene.duration);
    assert.ok(loopEnd.texts.includes('360'), `${r.id} loop end frame should carry 360 sphere back to opening spot`);
    assert.ok(loopEnd.texts.includes(startSides), `${r.id} loop end frame should settle next ${startSides}-gon into opening ledge`);
  }

  assert.deepEqual([...startSet].sort((a, b) => a - b), [3, 4, 5, 6]);
  assert.equal(themeSet.size, 4, 'All 4 chamfer recipes should use distinct themes');
  assert.equal(durSet.size, 4, 'All 4 chamfer recipes should have varied durations');
});

test('chamfer engine draws cleanly in both portrait and landscape across all 8 themes', () => {
  const spec = buildCatalog().find((r) => r.id === 'chamfer-tri-360')!.spec(0);
  for (const layout of [PORTRAIT_LAYOUT, LANDSCAPE_LAYOUT]) {
    const scene = buildScene(spec, layout);
    const { ctx, texts } = makeRecordingCtx();
    scene.draw(ctx, 0.4);
    scene.draw(ctx, scene.duration * 0.5);
    scene.draw(ctx, scene.duration - 0.4);
    assert.ok(texts.includes('360'), `Missing 360 readout in ${layout.kind}`);
  }
  for (let ti = 0; ti < THEMES.length; ti++) {
    const scene = buildScene({ ...spec, theme: ti }, PORTRAIT_LAYOUT);
    const { ctx } = makeRecordingCtx();
    scene.draw(ctx, 8);
  }
});
