import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScene } from './index';
import { buildCatalog } from '../catalog/catalog';
import { drawFrame } from '../engine/frame';
import { LAYOUT_ENGINES } from '../engine/presets';
import { LANDSCAPE_LAYOUT, type VideoSpec } from '../engine/types';
import { THEMES } from '../engine/util';

function makeBoundsTrackingCtx() {
  let alpha = 1;
  let mat: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
  const stack: Array<{ alpha: number; mat: [number, number, number, number, number, number] }> = [];
  const gradStub = { addColorStop() {} };
  let drawOps = 0;
  let fgMinX = Infinity;
  let fgMaxX = -Infinity;
  let fgMinY = Infinity;
  let fgMaxY = -Infinity;
  const textCoords: Array<{ text: string; x: number; y: number }> = [];
  const allBad: string[] = [];

  let recordingForeground = false;

  const xform = (x: number, y: number): [number, number] => [
    mat[0] * x + mat[2] * y + mat[4],
    mat[1] * x + mat[3] * y + mat[5],
  ];

  const trackPt = (x: number, y: number, kind: string) => {
    const [tx, ty] = xform(x, y);
    if (!Number.isFinite(tx) || !Number.isFinite(ty)) {
      allBad.push(`${kind}: non-finite (${tx}, ${ty})`);
      return;
    }
    if (!recordingForeground) return;
    if (tx < fgMinX) fgMinX = tx;
    if (tx > fgMaxX) fgMaxX = tx;
    if (ty < fgMinY) fgMinY = ty;
    if (ty > fgMaxY) fgMaxY = ty;
  };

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
    save() { stack.push({ alpha, mat: [...mat] }); },
    restore() {
      const prev = stack.pop();
      alpha = prev?.alpha ?? 1;
      mat = prev?.mat ?? [1, 0, 0, 1, 0, 0];
    },
    createLinearGradient() { return gradStub; },
    createRadialGradient() { return gradStub; },
    measureText(s: string) { return { width: s.length * 14 }; },
    fillRect(x: number, y: number, w: number, h: number) {
      drawOps++;
      // Stage background fills 1920x1080 full screen before foreground starts
      if (!recordingForeground && x === 0 && y === 0 && w >= 1900 && h >= 1070) {
        return;
      }
      recordingForeground = true;
      trackPt(x, y, 'fillRect');
      trackPt(x + w, y + h, 'fillRect2');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      drawOps++;
      recordingForeground = true;
      trackPt(x, y, 'strokeRect');
      trackPt(x + w, y + h, 'strokeRect2');
    },
    beginPath() {},
    moveTo(x: number, y: number) {
      if (recordingForeground) trackPt(x, y, 'moveTo');
    },
    lineTo(x: number, y: number) {
      if (recordingForeground) trackPt(x, y, 'lineTo');
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      if (recordingForeground) {
        trackPt(cpx, cpy, 'qcp');
        trackPt(x, y, 'qend');
      }
    },
    bezierCurveTo(_cp1x: number, _cp1y: number, _cp2x: number, _cp2y: number, x: number, y: number) {
      if (recordingForeground) trackPt(x, y, 'bezier');
    },
    arc(x: number, y: number, r: number) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(r)) {
        allBad.push(`arc non-finite (${x},${y},${r})`);
        return;
      }
      if (recordingForeground) {
        trackPt(x, y, 'arc');
      }
    },
    arcTo(x1: number, y1: number, x2: number, y2: number) {
      if (recordingForeground) {
        trackPt(x1, y1, 'arcTo1');
        trackPt(x2, y2, 'arcTo2');
      }
    },
    roundRect(x: number, y: number, w: number, h: number) {
      if (recordingForeground) {
        trackPt(x, y, 'rrect1');
        trackPt(x + w, y + h, 'rrect2');
      }
    },
    ellipse(x: number, y: number) {
      if (recordingForeground) trackPt(x, y, 'ellipse');
    },
    closePath() {},
    fill() {
      drawOps++;
      recordingForeground = true;
    },
    stroke() {
      drawOps++;
      recordingForeground = true;
    },
    fillText(text: string, x: number, y: number) {
      drawOps++;
      recordingForeground = true;
      trackPt(x, y, 'fillText');
      const [tx, ty] = xform(x, y);
      textCoords.push({ text, x: tx, y: ty });
    },
    strokeText(text: string, x: number, y: number) {
      drawOps++;
      recordingForeground = true;
      trackPt(x, y, 'strokeText');
      const [tx, ty] = xform(x, y);
      textCoords.push({ text, x: tx, y: ty });
    },
    translate(tx: number, ty: number) {
      mat = [
        mat[0],
        mat[1],
        mat[2],
        mat[3],
        mat[0] * tx + mat[2] * ty + mat[4],
        mat[1] * tx + mat[3] * ty + mat[5],
      ];
    },
    rotate(ang: number) {
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      mat = [
        mat[0] * c + mat[2] * s,
        mat[1] * c + mat[3] * s,
        mat[0] * -s + mat[2] * c,
        mat[1] * -s + mat[3] * c,
        mat[4],
        mat[5],
      ];
    },
    scale(sx: number, sy = sx) {
      mat = [mat[0] * sx, mat[1] * sx, mat[2] * sy, mat[3] * sy, mat[4], mat[5]];
    },
    clip() {},
    setLineDash() {},
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    summary() {
      return { drawOps, fgMinX, fgMaxX, fgMinY, fgMaxY, textCoords, allBad };
    },
  };
}

test('LAYOUT_ENGINES covers all 27 active engines in the catalog', () => {
  const catalogEngines = new Set(buildCatalog().map((r) => r.engine));
  assert.equal(catalogEngines.size, 27);
  for (const eng of catalogEngines) {
    assert.ok(LAYOUT_ENGINES.has(eng), `LAYOUT_ENGINES missing engine: ${eng}`);
  }
});

test('all 27 active engines compose safely within 1920x1080 landscape canvas without portrait clipping', () => {
  const recipes = buildCatalog();
  const sampleSpecs: Array<{ label: string; spec: VideoSpec }> = [];
  const seenEngines = new Set<string>();

  for (const r of recipes) {
    if (!seenEngines.has(r.engine)) {
      seenEngines.add(r.engine);
      sampleSpecs.push({ label: `${r.engine}:${r.id}`, spec: r.spec(0) });
    }
  }

  // Also test extra sub-variants (race tauto, sorting circle, hop stairs, pendwave rails)
  const raceTauto = recipes.find((r) => r.engine === 'race' && r.id.includes('tauto'));
  if (raceTauto) sampleSpecs.push({ label: 'race:tauto', spec: raceTauto.spec(0) });
  const sortCircle = recipes.find((r) => r.engine === 'sorting' && r.id.includes('circle'));
  if (sortCircle) sampleSpecs.push({ label: 'sorting:circle', spec: sortCircle.spec(0) });
  const pendRails = recipes.find((r) => r.engine === 'pendwave' && r.id.includes('rails'));
  if (pendRails) sampleSpecs.push({ label: 'pendwave:rails', spec: pendRails.spec(0) });

  assert.equal(seenEngines.size, 27);

  for (const { label, spec } of sampleSpecs) {
    const scene = buildScene(spec, LANDSCAPE_LAYOUT);
    const theme = THEMES[spec.theme % THEMES.length];
    for (const frac of [0.04, 0.5, 0.92]) {
      const t = scene.duration * frac;
      const tracker = makeBoundsTrackingCtx();
      drawFrame(tracker.ctx, scene, theme, spec.hook, t, LANDSCAPE_LAYOUT, { index: 1, total: 8 });
      const s = tracker.summary();

      assert.equal(s.allBad.length, 0, `${label} @ ${frac}: non-finite coords ${s.allBad.join(', ')}`);
      assert.ok(s.drawOps > 20, `${label} @ ${frac}: drew too few ops (${s.drawOps})`);
      assert.ok(
        s.fgMaxX > 1250,
        `${label} @ ${frac}: content crammed into left portrait half (maxX=${s.fgMaxX.toFixed(1)})`
      );
      assert.ok(
        s.fgMaxY <= 1085,
        `${label} @ ${frac}: content overflowed below 1080p bottom edge (maxY=${s.fgMaxY.toFixed(1)})`
      );
      assert.ok(
        s.fgMinX >= -80 && s.fgMinY >= -80,
        `${label} @ ${frac}: content drew far offscreen (${s.fgMinX.toFixed(1)}, ${s.fgMinY.toFixed(1)})`
      );
      for (const tc of s.textCoords) {
        assert.ok(
          tc.y >= 10 && tc.y <= 1068,
          `${label} @ ${frac}: text "${tc.text}" clipped at y=${tc.y.toFixed(1)}`
        );
        assert.ok(
          tc.x >= 20 && tc.x <= 1900,
          `${label} @ ${frac}: text "${tc.text}" clipped at x=${tc.x.toFixed(1)}`
        );
      }
    }
  }
});
