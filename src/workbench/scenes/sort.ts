import type { AudioEvent, BuildCtx, Builder, Scene } from '../engine/types.ts';
import { PORTRAIT_LAYOUT } from '../engine/types.ts';
import { TAU, ball, clamp, drawHudCard, halo, lastLE, mulberry32, pal, rrect, scaleFreqs, text } from '../engine/util.ts';

type PegLayout = 'grid' | 'stagger' | 'funnel' | 'diamond';

/* Plinko-style ball sorter with real peg physics + colour-guided beams */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function plinkoOnce(c: BuildCtx, p: any): { scene: Scene; ok: boolean } {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const cx = isLand ? 580 : 540;
  const boardW = isLand ? 840 : 880;
  const boardLeft = cx - boardW / 2;
  const boardRight = cx + boardW / 2;
  const n: number = p.balls ?? 16;
  const nb: number = p.bins ?? 4;
  const rng = c.rng;
  const R = clamp(boardW / n / 2 - 1, isLand ? 11 : 14, isLand ? 21 : 26);
  const pr = isLand ? 7 : 9;
  const G = isLand ? 1850 : 2000;
  const gap: number = p.gap ?? 0.42;
  const startY = isLand ? 195 : 430;
  const pegY0 = isLand ? 255 : 495;
  const rowStepY = isLand ? 68 : 95;
  const steerY = isLand ? 310 : 560;
  const bTop = isLand ? 745 : 1300;
  const floorY = isLand ? 945 : 1500;
  const landThresholdY = bTop + (floorY - bTop) * 0.45;
  const bw = boardW / nb;
  const pegs: [number, number][] = [];
  const rows = p.rows ?? 7;
  const pegLayout = (p.pegLayout ?? 'stagger') as PegLayout;
  const dxPeg = isLand ? 96 : 110;
  const pegMinX = isLand ? boardLeft + 12 : 90;
  const pegMaxX = isLand ? boardRight - 12 : 990;

  for (let r = 0; r < rows; r++) {
    const y = pegY0 + r * rowStepY;
    if (pegLayout === 'grid') {
      for (let x = isLand ? pegMinX + 22 : 115; x <= (isLand ? pegMaxX - 22 : 965); x += dxPeg) pegs.push([x, y]);
    } else if (pegLayout === 'funnel') {
      const margin = Math.abs(r - (rows - 1) / 2) * (isLand ? 48 : 58);
      for (let x = pegMinX + margin; x <= pegMaxX - margin; x += dxPeg) pegs.push([x, y]);
    } else if (pegLayout === 'diamond') {
      const halfSpan = (isLand ? 140 : 160) + (rows / 2 - Math.abs(r - (rows - 1) / 2)) * (isLand ? 80 : 92);
      for (let x = Math.max(isLand ? pegMinX : 95, cx - halfSpan); x <= Math.min(isLand ? pegMaxX : 985, cx + halfSpan); x += dxPeg - 2) pegs.push([x, y]);
    } else {
      const off = r % 2 ? dxPeg / 2 : 0;
      for (let x = pegMinX + off; x <= pegMaxX; x += dxPeg) pegs.push([x, y]);
    }
  }

  const binCols = Array.from({ length: nb }, (_, b) => pal(theme, b));
  const colors = Array.from({ length: n }, (_, i) => i % nb);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [colors[i], colors[j]] = [colors[j], colors[i]]; }
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const keys = colors.map((cl) => cl + (rng() - 0.5) * nb * 1.1);
  const slotOrder = keys.map((_, i) => i).sort((a, b) => keys[a] - keys[b]);
  const slotOf = new Array(n).fill(0);
  slotOrder.forEach((bIdx, k) => { slotOf[bIdx] = k; });
  const x = Array.from({ length: n }, (_, i) => (isLand ? boardLeft : 90) + (slotOf[i] + 0.5) * ((isLand ? boardW : 900) / n));
  // Ensure the very first ball dropped hits a row-0 peg directly for instant <0.25s audio/visual hook
  const row0Pegs = pegs.filter(([, py]) => py < pegY0 + 18);
  if (row0Pegs.length > 0) {
    let bestBall = 0;
    let bestDist = Infinity;
    for (let i = 0; i < n; i++) {
      for (const [px] of row0Pegs) {
        const dist = Math.abs(x[i] - px);
        if (dist < bestDist) {
          bestDist = dist;
          bestBall = i;
        }
      }
    }
    const zeroIdx = order.indexOf(0);
    if (zeroIdx !== -1 && bestBall !== zeroIdx) {
      [order[zeroIdx], order[bestBall]] = [order[bestBall], order[zeroIdx]];
    }
  }
  const tr = order.map((o) => 0.03 + o * gap);
  const y = new Array(n).fill(startY);
  const vx = new Array(n).fill(0), vy = new Array(n).fill(300);
  const landed = new Array(n).fill(false);
  const scaleIdx: number = p.scale ?? 0;
  const voice: AudioEvent['voice'] = p.voice ?? 'marimba';
  const scale = scaleFreqs(scaleIdx, 293.66, 14);
  const audio: AudioEvent[] = [];
  const frames: Float32Array[] = [];
  const landedAt: number[] = [];
  const total = 0.03 + n * gap + 4.8;
  const dt = 1 / 240;
  const lastHit = new Array(n).fill(-1);
  let tAll = -1;
  let cnt = 0;
  const binX = (b: number) => boardLeft + (b + 0.5) * bw;
  const wallLeft = isLand ? boardLeft - 24 : 70;
  const wallRight = isLand ? boardRight + 24 : 1010;
  for (let s = 0; s <= total * 240; s++) {
    const t = s * dt;
    if (s % 4 === 0) {
      const arr = new Float32Array(n * 2 + 1);
      for (let i = 0; i < n; i++) { arr[i * 2] = x[i]; arr[i * 2 + 1] = y[i]; }
      arr[n * 2] = cnt;
      frames.push(arr);
    }
    for (let i = 0; i < n; i++) {
      if (t < tr[i]) continue;
      vy[i] += G * dt;
      if (y[i] > steerY && !landed[i]) {
        const w = clamp((y[i] - steerY) / (isLand ? 160 : 200), 0, 1) * (y[i] > bTop ? 0.6 : 1);
        const des = clamp((binX(colors[i]) - x[i]) * 7, -1100, 1100);
        vx[i] += (des - vx[i]) * Math.min(1, w * 14 * dt);
      }
      if (y[i] < bTop && Math.abs(vx[i]) + Math.abs(vy[i]) < 30 && t > tr[i] + 0.4) vx[i] += (rng() - 0.5) * 400;
      x[i] += vx[i] * dt;
      y[i] += vy[i] * dt;
      for (const [px, py] of pegs) {
        const dy = y[i] - py;
        if (dy > R + pr || dy < -(R + pr)) continue;
        const dx = x[i] - px;
        const d = Math.hypot(dx, dy);
        if (d < R + pr && d > 0) {
          const nx = dx / d, ny = dy / d;
          x[i] = px + nx * (R + pr);
          y[i] = py + ny * (R + pr);
          const vn = vx[i] * nx + vy[i] * ny;
          if (vn < 0) {
            vx[i] -= 1.55 * vn * nx;
            vy[i] -= 1.55 * vn * ny;
            vx[i] += (rng() - 0.5) * 50;
            if (-vn > 140 && t - lastHit[i] > 0.04) {
              lastHit[i] = t;
              const col = Math.round((px - pegMinX) / (dxPeg / 2));
              audio.push({ t, f: scale[clamp(col, 0, scale.length - 1)], voice, v: clamp(-vn / 900, 0.12, 0.6), pan: (px - cx) / 600 });
            }
          }
        }
      }
      if (x[i] < wallLeft + R) { x[i] = wallLeft + R; vx[i] = Math.abs(vx[i]) * 0.5; }
      if (x[i] > wallRight - R) { x[i] = wallRight - R; vx[i] = -Math.abs(vx[i]) * 0.5; }
      if (y[i] > bTop - R) {
        for (let k = 0; k <= nb; k++) {
          const xd = boardLeft + k * bw;
          const cy = clamp(y[i], bTop, floorY);
          const dx = x[i] - xd, dy = y[i] - cy;
          const d = Math.hypot(dx, dy);
          if (d < R + 4 && d > 0) {
            const nx = dx / d, ny = dy / d;
            x[i] = xd + nx * (R + 4);
            y[i] = cy + ny * (R + 4);
            const vn = vx[i] * nx + vy[i] * ny;
            if (vn < 0) { vx[i] -= 1.3 * vn * nx; vy[i] -= 1.3 * vn * ny; }
          }
        }
      }
      if (y[i] > floorY - R) {
        y[i] = floorY - R;
        vy[i] = Math.abs(vy[i]) < 80 ? 0 : -vy[i] * 0.25;
        vx[i] *= 0.88;
      }
      if (!landed[i] && y[i] > landThresholdY) {
        landed[i] = true;
        cnt++;
        landedAt.push(t);
        audio.push({ t, f: scale[(colors[i] * 2 + 2) % scale.length], voice: 'celesta', v: 0.7, pan: (x[i] - cx) / 600 });
        audio.push({ t, f: 110, voice: 'thud', v: 0.45 });
        if (cnt === n) tAll = t;
      }
    }
    for (let i = 0; i < n; i++) {
      if (t < tr[i]) continue;
      for (let j = i + 1; j < n; j++) {
        if (t < tr[j]) continue;
        const dx = x[j] - x[i], dy = y[j] - y[i];
        const d = Math.hypot(dx, dy);
        if (d < 2 * R && d > 0) {
          const nx = dx / d, ny = dy / d;
          const o = (2 * R - d) / 2;
          x[i] -= nx * o; y[i] -= ny * o; x[j] += nx * o; y[j] += ny * o;
          const vn = (vx[i] - vx[j]) * nx + (vy[i] - vy[j]) * ny;
          if (vn > 0) {
            const imp = (1.4 * vn) / 2;
            vx[i] -= imp * nx; vy[i] -= imp * ny; vx[j] += imp * nx; vy[j] += imp * ny;
          }
        }
      }
    }
  }
  const ok = cnt === n && colors.every((cl, i) => Math.floor((x[i] - boardLeft) / bw) === cl && y[i] > bTop);
  const duration = tAll > 0 ? Math.min(total, tAll + 1.6) : total;
  const chord = [0, 2, 4, 6].map((k) => scale[k + 2] * 2);
  chord.forEach((f, k) => audio.push({ t: (tAll > 0 ? tAll : total - 1.5) + 0.35 + k * 0.08, f, voice: 'celesta', v: 0.55 }));
  const scene: Scene = {
    duration,
    audio,
    draw(ctx, t) {
      const f = clamp(Math.floor(t * 60), 0, frames.length - 1);
      const cur = frames[f];
      for (let b = 0; b < nb; b++) {
        ctx.save();
        ctx.globalAlpha = theme.isLight ? 0.14 : 0.2;
        ctx.strokeStyle = binCols[b];
        ctx.lineWidth = isLand ? 12 : 14;
        ctx.beginPath();
        ctx.moveTo(cx, isLand ? 390 : 640);
        ctx.bezierCurveTo(cx, isLand ? 580 : 1000, binX(b), isLand ? 580 : 1000, binX(b), bTop);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = theme.ink;
      ctx.save();
      ctx.globalAlpha = theme.isLight ? 0.72 : 0.8;
      for (const [px, py] of pegs) { ctx.beginPath(); ctx.arc(px, py, pr, 0, TAU); ctx.fill(); }
      ctx.restore();
      ctx.fillStyle = theme.muted;
      rrect(ctx, wallLeft, startY + R + 4, wallRight - wallLeft, 9, 4.5);
      ctx.fill();
      for (let b = 0; b < nb; b++) {
        ctx.save();
        ctx.globalAlpha = theme.isLight ? 0.12 : 0.18;
        ctx.fillStyle = binCols[b];
        rrect(ctx, boardLeft + b * bw + 6, bTop, bw - 12, floorY - bTop + 6, 14);
        ctx.fill();
        ctx.restore();
        ctx.strokeStyle = binCols[b];
        ctx.lineWidth = 4.5;
        rrect(ctx, boardLeft + b * bw + 6, bTop, bw - 12, floorY - bTop + 6, 14);
        ctx.stroke();
      }
      const lk = lastLE(landedAt, t);
      if (!theme.isLight && lk >= 0 && t - landedAt[lk] < 0.4) {
        halo(ctx, cx, (bTop + floorY) / 2, isLand ? 340 : 460, theme.ink, 0.1 * (1 - (t - landedAt[lk]) / 0.4));
      }
      const binCounts = new Array(nb).fill(0);
      for (let i = 0; i < n; i++) {
        const bx = cur[i * 2], by = cur[i * 2 + 1];
        if (by > landThresholdY) {
          const bi = clamp(Math.floor((bx - boardLeft) / bw), 0, nb - 1);
          binCounts[bi]++;
        }
        ball(ctx, bx, by, R, binCols[colors[i]], 1.4, theme.isLight);
      }
      const done = cur[n * 2];
      const allDone = done === n && tAll > 0 && t > tAll + 0.5;
      if (isLand) {
        const hx = 1100, hy = 195, hw = 730, hh = 760;
        drawHudCard(ctx, theme, hx, hy, hw, hh, 'PLINKO COLOR SORTER');
        text(ctx, allDone ? '✓ ALL SORTED' : `${done} / ${n} SORTED`, hx + 36, hy + 135, 52, allDone ? theme.successInk : theme.ink, { align: 'left' });
        text(ctx, `${n} spheres · ${nb} target bins · ${pegLayout} pegs`, hx + 36, hy + 195, 26, theme.subInk, { align: 'left', weight: 600 });

        const perBinTarget = Math.max(1, Math.ceil(n / nb));
        for (let b = 0; b < nb; b++) {
          const ry = hy + 285 + b * Math.min(92, Math.floor(380 / nb));
          const frac = clamp(binCounts[b] / perBinTarget, 0, 1);
          ctx.fillStyle = binCols[b];
          rrect(ctx, hx + 36, ry - 14, 28, 28, 8);
          ctx.fill();
          text(ctx, `BIN ${b + 1}`, hx + 80, ry, 26, theme.ink, { align: 'left', weight: 800 });
          text(ctx, `${binCounts[b]} / ${perBinTarget}`, hx + hw - 36, ry, 26, binCounts[b] >= perBinTarget ? theme.successInk : theme.subInk, { align: 'right', weight: 800 });
          ctx.fillStyle = theme.muted;
          rrect(ctx, hx + 190, ry - 11, hw - 330, 22, 11);
          ctx.fill();
          ctx.fillStyle = binCols[b];
          rrect(ctx, hx + 190, ry - 11, Math.max(12, (hw - 330) * frac), 22, 11);
          ctx.fill();
        }

        const totalPct = clamp(done / n, 0, 1);
        text(ctx, `COMPLETION`, hx + 36, hy + 675, 22, theme.subInk, { align: 'left', weight: 700 });
        ctx.fillStyle = theme.muted;
        rrect(ctx, hx + 36, hy + 704, hw - 72, 18, 9);
        ctx.fill();
        ctx.fillStyle = allDone ? theme.successInk : theme.accentInk;
        rrect(ctx, hx + 36, hy + 704, Math.max(12, (hw - 72) * totalPct), 18, 9);
        ctx.fill();
      } else {
        text(ctx, allDone ? '✓ ALL SORTED' : `${done} / ${n} SORTED`, 540, 1620, 62, allDone ? theme.successInk : theme.ink);
        text(ctx, `${n} spheres · ${nb} bins · ${pegLayout} matrix`, 540, 1700, 36, theme.subInk, { weight: 600 });
      }
    },
  };
  return { scene, ok };
}

export const buildPlinko: Builder = (c, p) => {
  let last = plinkoOnce(c, p);
  for (let a = 1; a < 10 && !last.ok; a++) last = plinkoOnce({ ...c, rng: mulberry32(c.seed * 131 + a * 7919) }, p);
  return last.scene;
};
