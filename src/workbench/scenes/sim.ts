import type { AudioEvent, Builder, Ctx, Voice } from '../engine/types.ts';
import { PORTRAIT_LAYOUT } from '../engine/types.ts';
import { TAU, ambient, ball, clamp, drawHudCard, halo, hsl, lastLE, lerp, pal, rrect, scaleFreqs, seriesColor, text } from '../engine/util.ts';

/* ---------- Double pendulums with nearly identical starts ---------- */
export const buildDPend: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const cx = isLand ? 610 : 540;
  const PY = isLand ? 485 : 790;
  const L = isLand ? 168 : 235;
  const N: number = p.n ?? 40;
  const dur: number = p.dur ?? 30;
  const mode: 'lines' | 'tips' = p.mode ?? 'lines';
  const eps: number = p.eps ?? 1e-5;
  const g = 9.81;
  const th1 = Array.from({ length: N }, (_, i) => 2.3 + i * eps);
  const th2 = Array.from({ length: N }, () => 2.5);
  const w1 = new Array(N).fill(0), w2 = new Array(N).fill(0);
  const acc = (a: number, b: number, o1: number, o2: number): [number, number] => {
    const d = a - b;
    const den = 3 - Math.cos(2 * d);
    const a1 = (-3 * g * Math.sin(a) - g * Math.sin(a - 2 * b) - 2 * Math.sin(d) * (o2 * o2 + o1 * o1 * Math.cos(d))) / den;
    const a2 = (2 * Math.sin(d) * (2 * o1 * o1 + 2 * g * Math.cos(a) + o2 * o2 * Math.cos(d))) / den;
    return [a1, a2];
  };
  const dt = 1 / 480;
  const frames: Float32Array[] = [];
  const steps = Math.floor(dur * 480);
  for (let s = 0; s <= steps; s++) {
    if (s % 8 === 0) {
      const f = new Float32Array(N * 4);
      for (let i = 0; i < N; i++) {
        const x1 = cx + L * Math.sin(th1[i]), y1 = PY + L * Math.cos(th1[i]);
        f[i * 4] = x1; f[i * 4 + 1] = y1;
        f[i * 4 + 2] = x1 + L * Math.sin(th2[i]); f[i * 4 + 3] = y1 + L * Math.cos(th2[i]);
      }
      frames.push(f);
    }
    for (let i = 0; i < N; i++) {
      const k1 = acc(th1[i], th2[i], w1[i], w2[i]);
      const a2 = th1[i] + 0.5 * dt * w1[i], b2 = th2[i] + 0.5 * dt * w2[i], o12 = w1[i] + 0.5 * dt * k1[0], o22 = w2[i] + 0.5 * dt * k1[1];
      const k2 = acc(a2, b2, o12, o22);
      const a3 = th1[i] + 0.5 * dt * o12, b3 = th2[i] + 0.5 * dt * o22, o13 = w1[i] + 0.5 * dt * k2[0], o23 = w2[i] + 0.5 * dt * k2[1];
      const k3 = acc(a3, b3, o13, o23);
      const a4 = th1[i] + dt * o13, b4 = th2[i] + dt * o23, o14 = w1[i] + dt * k3[0], o24 = w2[i] + dt * k3[1];
      const k4 = acc(a4, b4, o14, o24);
      th1[i] += (dt / 6) * (w1[i] + 2 * o12 + 2 * o13 + o14);
      th2[i] += (dt / 6) * (w2[i] + 2 * o22 + 2 * o23 + o24);
      w1[i] += (dt / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
      w2[i] += (dt / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    }
  }
  const voice: AudioEvent['voice'] = p.voice ?? 'rhodes';
  const audio = ambient(c.rng, dur + 0.8, 2.2, 220, voice, p.scale ?? 3);
  const spreadPx = new Float32Array(frames.length);
  let tSplit = -1;
  let maxSpread = 1;
  for (let fi = 0; fi < frames.length; fi++) {
    const cur = frames[fi];
    let minX = cur[2], maxX = cur[2], minY = cur[3], maxY = cur[3];
    for (let i = 1; i < N; i++) {
      const tx = cur[i * 4 + 2], ty = cur[i * 4 + 3];
      if (tx < minX) minX = tx; if (tx > maxX) maxX = tx;
      if (ty < minY) minY = ty; if (ty > maxY) maxY = ty;
    }
    const sp = Math.hypot(maxX - minX, maxY - minY);
    spreadPx[fi] = sp;
    if (sp > maxSpread) maxSpread = sp;
    if (tSplit < 0 && sp >= (isLand ? 34 : 48)) tSplit = fi / 60;
  }
  if (tSplit > 0) {
    const sc = scaleFreqs(p.scale ?? 3, 440, 6);
    audio.push({ t: tSplit, f: sc[0], voice: 'celesta', v: 0.65, pan: -0.25 });
    audio.push({ t: tSplit + 0.04, f: sc[2], voice: 'celesta', v: 0.62, pan: 0.25 });
  }
  const deg = (eps * 180) / Math.PI;
  return {
    duration: dur + 0.8,
    audio,
    draw(ctx, t) {
      const f = clamp(Math.floor(t * 60), 0, frames.length - 1);
      const cur = frames[f];
      if (isLand) {
        ctx.save();
        ctx.strokeStyle = theme.muted;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([8, 10]);
        ctx.beginPath();
        ctx.arc(cx, PY, L * 2, 0, TAU);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (mode === 'lines') {
        ctx.lineWidth = isLand ? 3.2 : 4;
        for (let i = 0; i < N; i++) {
          ctx.save();
          ctx.globalAlpha = theme.isLight ? 0.48 : 0.4;
          ctx.strokeStyle = seriesColor(theme, i, N);
          ctx.beginPath();
          ctx.moveTo(cx, PY);
          ctx.lineTo(cur[i * 4], cur[i * 4 + 1]);
          ctx.lineTo(cur[i * 4 + 2], cur[i * 4 + 3]);
          ctx.stroke();
          ctx.restore();
        }
      }
      const tl = mode === 'tips' ? 70 : 26;
      for (let i = 0; i < N; i++) {
        const col = seriesColor(theme, i, N);
        ctx.save();
        ctx.globalAlpha = mode === 'tips' ? 0.65 : 0.45;
        ctx.strokeStyle = col;
        ctx.lineWidth = mode === 'tips' ? (isLand ? 3.2 : 4) : (isLand ? 2.4 : 3);
        ctx.beginPath();
        const f0 = Math.max(0, f - tl);
        for (let k = f0; k <= f; k++) {
          const x = frames[k][i * 4 + 2], y = frames[k][i * 4 + 3];
          if (k === f0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
        ball(ctx, cur[i * 4 + 2], cur[i * 4 + 3], mode === 'tips' ? (isLand ? 8 : 10) : (isLand ? 6.5 : 8), col, 1.4, theme.isLight);
      }
      ctx.fillStyle = theme.ink;
      ctx.beginPath();
      ctx.arc(cx, PY, isLand ? 8 : 9, 0, TAU);
      ctx.fill();

      const splitDone = tSplit > 0 && t >= tSplit;
      const offsetStr = deg < 0.001 ? deg.toExponential(1) : deg.toFixed(4);
      if (isLand) {
        const hx = 1120, hy = 205, hw = 700, hh = 720;
        drawHudCard(ctx, theme, hx, hy, hw, hh, 'DOUBLE PENDULUM CHAOS');
        text(ctx, `${N} PENDULUMS`, hx + 36, hy + 130, 52, theme.ink, { align: 'left' });
        text(ctx, `Initial offset: Δθ₀ = ${offsetStr}°`, hx + 36, hy + 195, 28, theme.subInk, { align: 'left', weight: 600 });
        text(
          ctx,
          splitDone ? `CHAOS SPLIT AT ${tSplit.toFixed(1)}s!` : 'Divergence building…',
          hx + 36,
          hy + 280,
          34,
          splitDone ? theme.successInk : theme.accentInk,
          { align: 'left', weight: 800 }
        );
        const curSpread = spreadPx[f];
        const frac = clamp(curSpread / Math.max(48, maxSpread * 0.9), 0, 1);
        text(ctx, `TIP DIVERGENCE · ${Math.round(curSpread)} px`, hx + 36, hy + 368, 22, theme.subInk, { align: 'left', weight: 700 });
        ctx.fillStyle = theme.muted;
        rrect(ctx, hx + 36, hy + 402, hw - 72, 24, 12);
        ctx.fill();
        ctx.fillStyle = splitDone ? theme.successInk : theme.accentInk;
        rrect(ctx, hx + 36, hy + 402, Math.max(18, (hw - 72) * frac), 24, 12);
        ctx.fill();
        text(ctx, `ELAPSED TIME`, hx + 36, hy + 505, 22, theme.subInk, { align: 'left', weight: 700 });
        text(ctx, `${t.toFixed(1)} s`, hx + 36, hy + 568, 56, theme.ink, { align: 'left' });
        text(ctx, `Mode: ${mode === 'tips' ? 'Tip trails only' : 'Full articulated arms'}`, hx + 36, hy + 655, 24, theme.subInk, { align: 'left', weight: 600 });
      } else {
        text(ctx, `${N} double pendulums`, 540, 1520, 60, theme.ink);
        text(
          ctx,
          splitDone ? `CHAOS SPLIT AT ${tSplit.toFixed(1)}s!` : `offset ${offsetStr}° · watch for split`,
          540,
          1612,
          40,
          splitDone ? theme.successInk : theme.accentInk,
          { weight: 700 }
        );
        text(ctx, `${t.toFixed(1)} s`, 540, 1700, 52, theme.subInk);
      }
    },
  };
};

/* ---------- Lorenz attractor butterflies ---------- */
export const buildLorenz: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const cx = isLand ? 610 : 540;
  const N: number = p.n ?? 10;
  const dur: number = p.dur ?? 23;
  const eps: number = p.eps ?? 2e-4;
  const sps = 240;
  const warmup = 220;
  const total = Math.floor(dur * sps) + 2 + warmup;
  const sig = 10, rho = 28, beta = 8 / 3, dt = 0.005;
  const X: Float32Array[] = [], Y: Float32Array[] = [], Z: Float32Array[] = [];
  const f = (x: number, y: number, z: number): [number, number, number] => [sig * (y - x), x * (rho - z) - y, x * y - beta * z];
  const sc = scaleFreqs(p.scale ?? 1, 220, 15);
  const voice: AudioEvent['voice'] = p.voice ?? 'kalimba';
  const audio: AudioEvent[] = [
    { t: 0.08, f: sc[4], voice, v: 0.72, pan: 0 },
    { t: 0.1, f: 110, voice: 'pad', d: dur, v: 0.42 },
  ];
  for (let i = 0; i < N; i++) {
    let x = 1 + i * eps, y = 1, z = 1;
    const xa = new Float32Array(total), ya = new Float32Array(total), za = new Float32Array(total);
    for (let s = 0; s < total; s++) {
      xa[s] = x; ya[s] = y; za[s] = z;
      const a = f(x, y, z);
      const b = f(x + 0.5 * dt * a[0], y + 0.5 * dt * a[1], z + 0.5 * dt * a[2]);
      const cc = f(x + 0.5 * dt * b[0], y + 0.5 * dt * b[1], z + 0.5 * dt * b[2]);
      const d = f(x + dt * cc[0], y + dt * cc[1], z + dt * cc[2]);
      x += (dt / 6) * (a[0] + 2 * b[0] + 2 * cc[0] + d[0]);
      y += (dt / 6) * (a[1] + 2 * b[1] + 2 * cc[1] + d[1]);
      z += (dt / 6) * (a[2] + 2 * b[2] + 2 * cc[2] + d[2]);
      if (i === 0 && s > warmup && Math.sign(xa[s]) !== Math.sign(xa[s - 1]))
        audio.push({ t: (s - warmup) / sps, f: sc[clamp(Math.floor(za[s] / 4), 0, sc.length - 1)], voice, v: 0.78, pan: xa[s] / 40 });
    }
    X.push(xa); Y.push(ya); Z.push(za);
  }
  return {
    duration: dur,
    audio,
    draw(ctx, t) {
      const idx = clamp(warmup + Math.floor(t * sps), warmup, total - 1);
      const ph = 0.22 * t;
      const cs = Math.cos(ph), sn = Math.sin(ph);
      const proj = (x: number, y: number, z: number): [number, number] =>
        isLand
          ? [cx + (x * cs - y * sn) * 16.5, 920 - z * 13.8]
          : [cx + (x * cs - y * sn) * 19.5, 1420 - z * 18.5];
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const tl = 420;
      for (let i = 0; i < N; i++) {
        const col = seriesColor(theme, i, N);
        const s0 = Math.max(0, idx - tl);
        for (let seg = 0; seg < 6; seg++) {
          const a = s0 + Math.floor(((idx - s0) * seg) / 6), b = s0 + Math.floor(((idx - s0) * (seg + 1)) / 6);
          ctx.save();
          ctx.globalAlpha = (theme.isLight ? 0.22 : 0.14) + 0.72 * ((seg + 1) / 6);
          ctx.strokeStyle = col;
          ctx.lineWidth = 2 + seg * 0.7;
          ctx.beginPath();
          for (let s = a; s <= b; s += 2) {
            const [px, py] = proj(X[i][s], Y[i][s], Z[i][s]);
            if (s === a) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          }
          ctx.stroke();
          ctx.restore();
        }
        const [hx, hy] = proj(X[i][idx], Y[i][idx], Z[i][idx]);
        ball(ctx, hx, hy, isLand ? 8 : 9, col, 1.6, theme.isLight);
      }
      if (isLand) {
        const hx = 1120, hy = 205, hw = 700, hh = 720;
        drawHudCard(ctx, theme, hx, hy, hw, hh, 'LORENZ STRANGE ATTRACTOR');
        text(ctx, `${N} BUTTERFLY ORBITS`, hx + 36, hy + 130, 48, theme.ink, { align: 'left' });
        text(ctx, `Start Δx₀ = ${eps} · σ=10 ρ=28 β=8/3`, hx + 36, hy + 190, 26, theme.subInk, { align: 'left', weight: 600 });

        const x0 = X[0][idx], y0 = Y[0][idx], z0 = Z[0][idx];
        const lobe = x0 >= 0 ? 'RIGHT LOBE (+X)' : 'LEFT LOBE (-X)';
        text(ctx, lobe, hx + 36, hy + 266, 30, theme.accentInk, { align: 'left', weight: 800 });

        const coords: Array<{ k: string; val: number; norm: number }> = [
          { k: 'X(t)', val: x0, norm: (x0 + 25) / 50 },
          { k: 'Y(t)', val: y0, norm: (y0 + 30) / 60 },
          { k: 'Z(t)', val: z0, norm: z0 / 52 },
        ];
        coords.forEach((row, ri) => {
          const ry = hy + 340 + ri * 78;
          text(ctx, `${row.k}`, hx + 36, ry, 24, theme.subInk, { align: 'left', weight: 700 });
          text(ctx, row.val.toFixed(1), hx + hw - 36, ry, 24, theme.ink, { align: 'right', weight: 800 });
          ctx.fillStyle = theme.muted;
          rrect(ctx, hx + 130, ry - 9, hw - 260, 18, 9);
          ctx.fill();
          ctx.fillStyle = pal(theme, ri);
          rrect(ctx, hx + 130, ry - 9, Math.max(14, (hw - 260) * clamp(row.norm, 0, 1)), 18, 9);
          ctx.fill();
        });

        const dist = N > 1
          ? Math.hypot(X[N - 1][idx] - x0, Y[N - 1][idx] - y0, Z[N - 1][idx] - z0)
          : 0;
        text(ctx, `ORBIT SPREAD (1 vs ${N})`, hx + 36, hy + 595, 22, theme.subInk, { align: 'left', weight: 700 });
        text(ctx, `${dist.toFixed(1)} units`, hx + 36, hy + 650, 44, dist > 8 ? theme.successInk : theme.ink, { align: 'left' });
      } else {
        text(ctx, `${N} copies · start apart by ${eps}`, 540, 1560, 46, theme.ink);
        text(ctx, 'the Lorenz attractor · chaos', 540, 1650, 38, theme.accentInk, { weight: 600 });
      }
    },
  };
};

/* ---------- Galton board ---------- */
export const buildGalton: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const cx = isLand ? 610 : 540;
  const rows: number = p.rows ?? 12;
  const B: number = p.balls ?? 250;
  const rng = c.rng;
  const dx = isLand ? 44 : 60;
  const pegY0 = isLand ? 245 : 520;
  const rowH = isLand ? 38 : 55;
  const pr = isLand ? 5.5 : 7;
  const rad = isLand ? 6 : 8;
  const floorY = isLand ? 935 : 1430;
  const binDivH = isLand ? 225 : 330;
  const stackStepY = isLand ? 11 : 15;
  const stackSpreadX = isLand ? 12 : 17;
  const requestedDur = typeof p.dur === 'number' && Number.isFinite(p.dur) ? clamp(p.dur, 10, 45) : null;
  const pegX = (r: number, j: number) => cx + (j - r / 2) * dx;
  const pegY = (r: number) => pegY0 + r * rowH;
  const binX = (bin: number) => cx + (bin - rows / 2) * dx;
  const sc = scaleFreqs(p.scale ?? 0, 261.63, rows + 8);
  const voice: Voice = (p.voice as Voice) ?? 'click';
  type Ball = { tRel: number; js: number[]; bin: number; tLand: number; ex: number; ey: number; hit0: number };
  const cnt = new Array<number>(rows + 1).fill(0);
  const balls: Ball[] = [];
  const audio: AudioEvent[] = [];

  let tRel = 0.02;
  const relSteps: number[] = [];
  for (let i = 0; i < B; i++) {
    relSteps.push(tRel);
    tRel += Math.max(0.028, 0.25 * Math.pow(0.955, i));
  }
  const baseSpan = Math.max(1, relSteps[relSteps.length - 1] - 0.02);
  const timeScale = requestedDur !== null ? clamp((requestedDur - 4.2) / baseSpan, 0.45, 2.5) : 1;
  const ballTau = 0.12 * clamp(timeScale, 0.6, 1.5);

  for (let i = 0; i < B; i++) {
    const curRel = 0.02 + (relSteps[i] - 0.02) * timeScale;
    const js: number[] = [];
    let j = 0;
    for (let r = 0; r < rows; r++) {
      js.push(j);
      if (rng() < 0.5) j++;
    }
    const bin = j;
    const n = cnt[bin]++;
    const ex = binX(bin) + ((n % 3) - 1) * stackSpreadX;
    const ey = floorY - rad - Math.floor(n / 3) * stackStepY;
    const hit0 = curRel + 0.14;
    const lastHit = hit0 + (rows - 1) * ballTau;
    const lastY = pegY(rows - 1) - pr - rad;
    const tLand = lastHit + Math.sqrt((2 * Math.max(10, ey - lastY)) / 3500) + 0.04;
    balls.push({ tRel: curRel, js, bin, tLand, ex, ey, hit0 });
    for (let r = 0; r < rows; r += 2) audio.push({ t: hit0 + r * ballTau, f: sc[(js[r] + r) % sc.length], voice, v: 0.12, pan: (pegX(r, js[r]) - cx) / 500 });
    audio.push({ t: tLand, f: 520 + bin * 40, voice, v: 0.16 });
  }
  const tEnd = Math.max(...balls.map((b) => b.tLand));
  audio.push({ t: 0.08, f: 98, voice: 'pad', d: tEnd + 2.0, v: 0.35 });
  const binom = (n: number, k: number) => { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r; };
  const landedT = balls.map((b) => b.tLand).sort((a, b) => a - b);
  const maxTheoreticalBin = (B * binom(rows, Math.floor(rows / 2))) / Math.pow(2, rows);
  const pos = (b: Ball, t: number): [number, number] => {
    const topX = cx, topY = isLand ? 185 : 450;
    const p0y = pegY(0) - pr - rad;
    if (t < b.hit0) { const s = clamp((t - b.tRel) / 0.14, 0, 1); return [topX, lerp(topY, p0y, s * s)]; }
    const r = Math.floor((t - b.hit0) / ballTau);
    if (r < rows - 1) {
      const s = (t - b.hit0 - r * ballTau) / ballTau;
      const ax = pegX(r, b.js[r]), ay = pegY(r) - pr - rad;
      const bx = pegX(r + 1, b.js[r + 1]), by = pegY(r + 1) - pr - rad;
      return [lerp(ax, bx, s), lerp(ay, by, s) - (isLand ? 10 : 14) * 4 * s * (1 - s)];
    }
    const lastHit = b.hit0 + (rows - 1) * ballTau;
    const ax = pegX(rows - 1, b.js[rows - 1]), ay = pegY(rows - 1) - pr - rad;
    const s = clamp((t - lastHit) / (b.tLand - lastHit), 0, 1);
    return [lerp(ax, b.ex, Math.min(1, s * 1.6)), lerp(ay, b.ey, s * s)];
  };
  return {
    duration: tEnd + 2.5,
    audio,
    echo: false,
    draw(ctx, t) {
      ctx.save();
      ctx.globalAlpha = 0.72;
      ctx.fillStyle = theme.ink;
      for (let r = 0; r < rows; r++) for (let j = 0; j <= r; j++) { ctx.beginPath(); ctx.arc(pegX(r, j), pegY(r), pr, 0, TAU); ctx.fill(); }
      ctx.restore();
      ctx.strokeStyle = theme.muted;
      ctx.lineWidth = isLand ? 2.5 : 3;
      for (let k = 0; k <= rows + 1; k++) {
        const x = cx + (k - 0.5 - rows / 2) * dx;
        ctx.beginPath();
        ctx.moveTo(x, floorY - binDivH);
        ctx.lineTo(x, floorY);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(cx + (-0.5 - rows / 2) * dx, floorY);
      ctx.lineTo(cx + (rows + 0.5 - rows / 2) * dx, floorY);
      ctx.stroke();
      let released = 0;
      const liveBins = new Array(rows + 1).fill(0);
      for (const b of balls) {
        if (t < b.tRel) continue;
        released++;
        if (t >= b.tLand) liveBins[b.bin]++;
        const [x, y] = pos(b, t);
        ctx.fillStyle = seriesColor(theme, b.bin, rows + 1);
        ctx.beginPath();
        ctx.arc(x, y, rad, 0, TAU);
        ctx.fill();
      }
      const a = clamp((t - (tEnd - 0.5)) / 1.5, 0, 1);
      if (a > 0) {
        ctx.save();
        ctx.globalAlpha = 0.85 * a;
        ctx.setLineDash([12, 10]);
        ctx.strokeStyle = theme.ink;
        ctx.lineWidth = isLand ? 4 : 5;
        ctx.beginPath();
        for (let k = 0; k <= rows; k++) {
          const e = (B * binom(rows, k)) / Math.pow(2, rows);
          const h = (e / 3) * stackStepY + rad * 2;
          const x = binX(k), y = floorY - h;
          if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      const landed = lastLE(landedT, t) + 1;
      if (isLand) {
        const hx = 1120, hy = 205, hw = 700, hh = 720;
        drawHudCard(ctx, theme, hx, hy, hw, hh, 'BINOMIAL DISTRIBUTION');
        text(ctx, `${Math.min(released, B)}`, hx + 36, hy + 138, 72, theme.ink, { align: 'left' });
        text(ctx, `/ ${B} BALLS`, hx + 185, hy + 148, 28, theme.subInk, { align: 'left', weight: 700 });
        text(
          ctx,
          a > 0.6 ? 'THE BELL CURVE EMERGES' : `${landed} landed · ${rows} peg rows`,
          hx + 36,
          hy + 220,
          30,
          a > 0.6 ? theme.successInk : theme.accentInk,
          { align: 'left', weight: 800 }
        );

        // Live Histogram Chart inside HUD Card
        const chartX = hx + 44, chartY = hy + 300, chartW = hw - 88, chartH = 310;
        const binW = chartW / (rows + 1);
        const yMax = Math.max(maxTheoreticalBin * 1.15, ...liveBins, 1);
        for (let k = 0; k <= rows; k++) {
          const bh = (liveBins[k] / yMax) * chartH;
          ctx.fillStyle = seriesColor(theme, k, rows + 1);
          rrect(ctx, chartX + k * binW + 3, chartY + chartH - bh, Math.max(4, binW - 6), Math.max(2, bh), 6);
          ctx.fill();
        }
        // Ideal Binomial overlay curve
        ctx.save();
        ctx.setLineDash([8, 6]);
        ctx.strokeStyle = theme.ink;
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let k = 0; k <= rows; k++) {
          const e = (B * binom(rows, k)) / Math.pow(2, rows);
          const tx = chartX + (k + 0.5) * binW;
          const ty = chartY + chartH - (e / yMax) * chartH;
          if (k === 0) ctx.moveTo(tx, ty); else ctx.lineTo(tx, ty);
        }
        ctx.stroke();
        ctx.restore();
        text(ctx, `LIVE BIN COUNTS VS IDEAL B(${rows}, 0.5)`, hx + 36, hy + 658, 22, theme.subInk, { align: 'left', weight: 700 });
      } else {
        text(ctx, String(Math.min(released, B)), 540, 1560, 96, theme.ink);
        text(ctx, a > 0.6 ? 'THE BELL CURVE EMERGES' : `${landed} landed · ${rows} rows of pegs`, 540, 1670, a > 0.6 ? 50 : 38, a > 0.6 ? theme.successInk : theme.accentInk);
      }
    },
  };
};

/* ---------- Races: brachistochrone & tautochrone ---------- */
const CURVE_NAMES: Record<string, string> = { line: 'Straight line', cycloid: 'Cycloid', steep: 'Steep, then flat', sag: 'Flat, then steep', arc: 'Circular dip', parab: 'Parabola' };

function solveCycloid(ratio: number) {
  let lo = 0.01, hi = TAU;
  for (let i = 0; i < 80; i++) {
    const m = (lo + hi) / 2;
    const f = (1 - Math.cos(m)) / (m - Math.sin(m));
    if (f > ratio) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function raceBrachi(c: Parameters<Builder>[0], p: any) {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const A: [number, number] = isLand ? [130, 260] : [130, 680];
  const dx = isLand ? 900 : 820;
  const dy = isLand ? Math.min(540, (p.drop ?? 0.5) * dx) : (p.drop ?? 0.45) * dx;
  const Bp: [number, number] = [A[0] + dx, A[1] + dy];
  const M = 600;
  const curves: string[] =
    Array.isArray(p.curves) && p.curves.length > 0 ? p.curves : ['line', 'cycloid', 'parab', 'steep'];
  const thB = solveCycloid(dy / dx);
  const rC = dx / (thB - Math.sin(thB));
  const gen = (name: string, u: number): [number, number] => {
    switch (name) {
      case 'line': return [A[0] + dx * u, A[1] + dy * u];
      case 'cycloid': { const th = thB * u; return [A[0] + rC * (th - Math.sin(th)), A[1] + rC * (1 - Math.cos(th))]; }
      case 'steep': return [A[0] + dx * u, A[1] + dy * (1 - Math.pow(1 - u, 3))];
      case 'sag': return [A[0] + dx * u, A[1] + dy * Math.pow(u, 3)];
      case 'parab': return [A[0] + dx * u, A[1] + dy * (1 - Math.pow(1 - u, 2))];
      default: return [A[0] + dx * u, A[1] + dy * u + (isLand ? 130 : 150) * Math.sin(Math.PI * u)];
    }
  };
  const raw = curves.map((nm) => {
    const xs: number[] = [], ys: number[] = [], T: number[] = [0];
    for (let i = 0; i <= M; i++) { const [x, y] = gen(nm, i / M); xs.push(x); ys.push(y); }
    for (let i = 0; i < M; i++) {
      const ds = Math.hypot(xs[i + 1] - xs[i], ys[i + 1] - ys[i]);
      const ym = Math.max(0.5, (ys[i] + ys[i + 1]) / 2 - A[1]);
      T.push(T[i] + ds / Math.sqrt(2 * ym));
    }
    return { xs, ys, T };
  });
  const cyc = raw[curves.indexOf('cycloid')] ?? raw[0];
  let scale = (p.tCyc ?? 8.5) / cyc.T[M];
  if (typeof p.dur === 'number' && Number.isFinite(p.dur)) {
    const maxRawT = Math.max(...raw.map((r) => r.T[M]));
    const targetRaceSpan = Math.max(4, clamp(p.dur, 10, 45) - 2.42);
    scale = targetRaceSpan / Math.max(0.001, maxRawT);
  }
  raw.forEach((r) => { r.T = r.T.map((v) => v * scale); });
  const tStart = 0.22;
  const fin = raw.map((r) => r.T[M] + tStart);
  const rank = fin.map((f, i) => fin.filter((g) => g < f).length + 0 * i);
  const audio: AudioEvent[] = [
    { t: 0.12, f: 196, voice: 'thud', v: 0.65 },
    { t: 0.2, f: 392, voice: 'marimba', v: 0.58 },
  ];
  const nt = [523.25, 440, 392, 329.63, 293.66, 261.63];
  const voice: AudioEvent['voice'] = p.voice ?? 'celesta';
  fin.forEach((f, i) => audio.push({ t: f, f: nt[rank[i]] ?? 261.63, voice, v: 0.8 }));
  const endT = Math.max(...fin) + 2.2;
  const colOf = (i: number) => pal(theme, i);
  return {
    duration: endT,
    audio,
    draw(ctx: Ctx, t: number) {
      curves.forEach((_nm, i) => {
        const r = raw[i];
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.strokeStyle = colOf(i);
        ctx.lineWidth = 7;
        ctx.lineCap = 'round';
        ctx.beginPath();
        r.xs.forEach((x, k) => (k ? ctx.lineTo(x, r.ys[k]) : ctx.moveTo(x, r.ys[k])));
        ctx.stroke();
        ctx.restore();
      });
      ctx.strokeStyle = theme.ink;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(Bp[0] + 30, Bp[1] - 80);
      ctx.lineTo(Bp[0] + 30, Bp[1] + 40);
      ctx.stroke();
      text(ctx, 'START', A[0] + 20, A[1] - 46, 26, theme.subInk);
      text(ctx, 'FINISH', Bp[0] + 20, Bp[1] - 104, 26, theme.subInk);
      const ts = t - tStart;
      curves.forEach((_nm, i) => {
        const r = raw[i];
        const k = ts <= 0 ? 0 : Math.min(M, lastLE(r.T, ts));
        const s = k >= M ? 0 : (ts - r.T[k]) / (r.T[k + 1] - r.T[k]);
        const x = lerp(r.xs[k], r.xs[Math.min(M, k + 1)], clamp(s, 0, 1));
        const y = lerp(r.ys[k], r.ys[Math.min(M, k + 1)], clamp(s, 0, 1));
        ball(ctx, x, y - (isLand ? 18 : 22), isLand ? 18 : 22, colOf(i), 1.8, theme.isLight);
      });
      const order = curves.map((_, i) => i).sort((a, b) => fin[a] - fin[b]);
      if (isLand) {
        const hx = 1140, hy = 205, hw = 690, hh = 720;
        drawHudCard(ctx, theme, hx, hy, hw, hh, 'BRACHISTOCHRONE LEADERBOARD');
        const maxFin = Math.max(...fin) - tStart;
        order.forEach((i, row) => {
          const ry = hy + 135 + row * 98;
          const done = t >= fin[i];
          const frac = done ? (fin[i] - tStart) / Math.max(0.1, maxFin) : clamp(ts / Math.max(0.1, fin[i] - tStart), 0, 1);
          ctx.fillStyle = colOf(i);
          ctx.beginPath();
          ctx.arc(hx + 46, ry, 14, 0, TAU);
          ctx.fill();
          text(ctx, CURVE_NAMES[curves[i]] ?? curves[i], hx + 76, ry, 30, theme.ink, { align: 'left', alpha: done ? 1 : 0.65, weight: 700 });
          text(ctx, done ? `#${rank[i] + 1}  ${(fin[i] - tStart).toFixed(2)}s` : 'racing…', hx + hw - 36, ry, 28, done && rank[i] === 0 ? theme.successInk : done ? theme.accentInk : theme.subInk, { align: 'right', weight: 800 });
          ctx.fillStyle = theme.muted;
          rrect(ctx, hx + 76, ry + 24, hw - 112, 10, 5);
          ctx.fill();
          ctx.fillStyle = colOf(i);
          rrect(ctx, hx + 76, ry + 24, Math.max(10, (hw - 112) * frac), 10, 5);
          ctx.fill();
        });
        text(ctx, 'Fastest descent between A and B', hx + 36, hy + hh - 42, 24, theme.subInk, { align: 'left', weight: 600 });
      } else {
        order.forEach((i, row) => {
          const y = 1420 + row * 56;
          const done = t >= fin[i];
          ctx.fillStyle = colOf(i);
          ctx.beginPath();
          ctx.arc(190, y, 15, 0, TAU);
          ctx.fill();
          text(ctx, CURVE_NAMES[curves[i]], 225, y, 36, theme.ink, { align: 'left', alpha: done ? 1 : 0.45, weight: 700 });
          text(ctx, done ? `#${rank[i] + 1}  ${(fin[i] - tStart).toFixed(2)} s` : 'racing…', 900, y, 36, done ? theme.accentInk : theme.subInk, { align: 'right', alpha: done ? 1 : 0.55 });
        });
      }
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function raceTauto(c: Parameters<Builder>[0], p: any) {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const N = p.n ?? 8;
  const t0 = 0.22;
  const Tp =
    typeof p.dur === 'number' && Number.isFinite(p.dur)
      ? clamp((clamp(p.dur, 10, 45) - t0 - 1.0) / 3.5, 2.2, 11.5)
      : 3.6;
  const cycCX = isLand ? 520 : 540;
  const arcCX = isLand ? 1400 : 540;
  const rC = isLand ? 116 : 140;
  const topC = isLand ? 315 : 520;
  const Lc = isLand ? 460 : 600;
  const arcCY = isLand ? 115 : 680;
  const arcSpanX = isLand ? 355 : 440;
  const dur = t0 + Tp * 3.5 + 1.0;
  const fr = Array.from({ length: N }, (_, i) => ((i - (N - 1) / 2) / (N / 2)) * 0.9);
  const w0 = TAU / Tp;
  const phi0 = fr.map((f) => f * 0.78);
  const dt = 1 / 480;
  const arc: Float32Array[] = [];
  const th = phi0.slice();
  const om = new Array(N).fill(0);
  const steps = Math.floor((dur - t0) * 480);
  const accf = (a: number) => -w0 * w0 * Math.sin(a);
  for (let s = 0; s <= steps; s++) {
    if (s % 8 === 0) arc.push(Float32Array.from(th));
    for (let i = 0; i < N; i++) {
      const k1 = accf(th[i]), a2 = th[i] + 0.5 * dt * om[i], o2 = om[i] + 0.5 * dt * k1;
      const k2 = accf(a2), a3 = th[i] + 0.5 * dt * o2, o3 = om[i] + 0.5 * dt * k2;
      const k3 = accf(a3), a4 = th[i] + dt * o3, o4 = om[i] + dt * k3;
      const k4 = accf(a4);
      th[i] += (dt / 6) * (om[i] + 2 * o2 + 2 * o3 + o4);
      om[i] += (dt / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
    }
  }
  const sc = scaleFreqs(p.scale ?? 0, 261.63, 5);
  const voice: AudioEvent['voice'] = p.voice ?? 'celesta';
  const audio: AudioEvent[] = [
    { t: 0.14, f: sc[0], voice, v: 0.5, pan: 0 },
    { t: 0.08, f: 98, voice: 'pad', d: dur, v: 0.35 },
  ];
  for (let k = 0; k < 7; k++) {
    const t = t0 + Tp / 4 + k * (Tp / 2);
    sc.forEach((f, j) => audio.push({ t: t + j * 0.015, f: f * (j < 3 ? 1 : 0.5), voice, v: 0.48, pan: (j - 2) / 4 }));
  }
  const cycPos = (i: number, ts: number): [number, number] => {
    const s0 = fr[i] * 4 * rC * 0.99;
    const s = s0 * Math.cos(w0 * Math.max(0, ts));
    const th2 = 2 * Math.asin(clamp(s / (4 * rC), -1, 1));
    return [cycCX + rC * (th2 + Math.sin(th2)), topC + rC * (1 + Math.cos(th2))];
  };
  const cycTrackCol = theme.accent[0];
  const arcTrackCol = theme.accent[1] ?? theme.accent[2];
  return {
    duration: dur,
    audio,
    draw(ctx: Ctx, t: number) {
      const ts = t - t0;
      ctx.lineCap = 'round';
      ctx.save();
      ctx.globalAlpha = 0.72;
      ctx.strokeStyle = cycTrackCol;
      ctx.lineWidth = 8;
      ctx.beginPath();
      for (let i = -100; i <= 100; i++) {
        const th2 = (i / 100) * Math.PI;
        const x = cycCX + rC * (th2 + Math.sin(th2)), y = topC + rC * (1 + Math.cos(th2));
        if (i === -100) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.strokeStyle = arcTrackCol;
      ctx.beginPath();
      const pm = Math.asin(arcSpanX / Lc);
      for (let i = -100; i <= 100; i++) {
        const a = (i / 100) * pm;
        const x = arcCX + Lc * Math.sin(a), y = arcCY + Lc * Math.cos(a);
        if (i === -100) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
      const flash = (kk: number) => clamp(1 - Math.abs(ts - (Tp / 4 + kk * (Tp / 2))) / 0.25, 0, 1);
      let fl = 0;
      for (let k = 0; k < 6; k++) fl = Math.max(fl, flash(k));
      if (fl > 0) {
        ctx.save();
        ctx.globalAlpha = 0.75 * fl;
        ctx.strokeStyle = theme.successInk;
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(cycCX, topC + 2 * rC + 30);
        ctx.lineTo(cycCX, topC - 30);
        ctx.stroke();
        ctx.restore();
      }
      const af = clamp(Math.floor(Math.max(0, ts) * 60), 0, arc.length - 1);
      for (let i = 0; i < N; i++) {
        const col = seriesColor(theme, i, N);
        const [x, y] = cycPos(i, ts);
        ball(ctx, x, y - (isLand ? 16 : 20), isLand ? 16 : 20, col, 1.8, theme.isLight);
        const a = ts <= 0 ? phi0[i] : arc[af][i];
        ball(ctx, arcCX + Lc * Math.sin(a), arcCY + Lc * Math.cos(a) - (isLand ? 16 : 20), isLand ? 16 : 20, col, 1.8, theme.isLight);
      }
      if (isLand) {
        drawHudCard(ctx, theme, 130, 660, 780, 200, 'LEFT · CYCLOID BOWL');
        text(ctx, 'All spheres arrive together', 520, 765, 36, theme.accentInk, { weight: 800 });
        text(ctx, `Period T = ${Tp.toFixed(1)}s (independent of height)`, 520, 818, 24, theme.subInk, { weight: 600 });

        drawHudCard(ctx, theme, 1010, 660, 780, 200, 'RIGHT · CIRCULAR BOWL');
        text(ctx, 'Outer spheres lag behind', 1400, 765, 36, theme.ink, { weight: 800 });
        text(ctx, 'Period increases with drop amplitude', 1400, 818, 24, theme.subInk, { weight: 600 });

        text(ctx, ts < 0 ? 'Release from different heights…' : 'Same arrival time from ANY height', layout.w / 2, 950, 40, theme.ink, { alpha: 0.92 });
      } else {
        text(ctx, 'CYCLOID BOWL · all arrive together', 540, 880, 38, theme.accentInk);
        text(ctx, 'CIRCULAR BOWL · they drift apart', 540, 1385, 38, theme.subInk);
        text(ctx, ts < 0 ? 'release from different heights…' : 'same time, any height', 540, 1520, 50, theme.ink, { alpha: 0.9 });
      }
    },
  };
}

export const buildRace: Builder = (c, p) => (p.mode === 'tauto' ? raceTauto(c, p) : raceBrachi(c, p));

/* ---------- Sieve of Eratosthenes ---------- */
export const buildSieve: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const N: number = p.n ?? 100;
  const cols: number = p.cols ?? 10;
  const rows = Math.ceil(N / cols);
  const cell = isLand ? Math.min(78, 760 / rows, 880 / cols) : Math.min(96, 900 / rows, 960 / cols);
  const gx = (isLand ? 580 : 540) - (cols * cell) / 2;
  const gy = (isLand ? 575 : 860) - (rows * cell) / 2;
  const crossedAt = new Array(N + 1).fill(Infinity);
  const crossBy = new Array(N + 1).fill(0);
  const comp = new Array(N + 1).fill(false);
  const audio: AudioEvent[] = [];
  const steps: { p: number; t: number; idx: number }[] = [];
  const primeList: number[] = [];
  for (let i = 2; i <= N; i++) { let ok = true; for (let d = 2; d * d <= i; d++) if (i % d === 0) { ok = false; break; } if (ok) primeList.push(i); }
  const sc = scaleFreqs(p.scale ?? 2, 196, 40);
  const voice: AudioEvent['voice'] = p.voice ?? 'marimba';
  let ops = 0;
  let stepHeads = 0;
  for (let q = 2; q * q <= N; q++) {
    if (primeList.includes(q)) {
      ops += Math.floor((N - q * q) / q) + 1;
      stepHeads++;
    }
  }
  const fixedSpan = 0.28 + stepHeads * (0.48 + 0.22) + 0.35 + primeList.length * 0.07 + 2.0;
  const requestedSieveDur = typeof p.dur === 'number' && Number.isFinite(p.dur) ? clamp(p.dur, 10, 45) : null;
  const dm =
    requestedSieveDur !== null
      ? clamp((requestedSieveDur - fixedSpan) / Math.max(1, ops), 0.012, 0.24)
      : clamp(10 / Math.max(1, ops), 0.045, 0.095);
  let t = 0.28;
  crossedAt[1] = 0.12;
  audio.push({ t: 0.12, f: 200, voice: 'thud', v: 0.55 });
  let pi = 0;
  for (let q = 2; q * q <= N; q++) {
    if (comp[q]) continue;
    steps.push({ p: q, t, idx: pi });
    audio.push({ t, f: sc[pi * 2 + 5], voice: 'celesta', v: 0.85 });
    t += 0.48;
    for (let m = q * q; m <= N; m += q) {
      if (!comp[m]) { comp[m] = true; crossedAt[m] = t; crossBy[m] = pi; }
      audio.push({ t, f: sc[pi * 2 + 7 + ((m / q) % 3)], voice, v: 0.35, pan: ((m % cols) / cols - 0.5) });
      t += dm;
    }
    t += 0.22;
    pi++;
  }
  const tReveal = t + 0.35;
  primeList.forEach((q, i) => audio.push({ t: tReveal + i * 0.07, f: sc[Math.min(39, i + 6)], voice, v: 0.72, pan: ((q % cols) / cols - 0.5) }));
  const tEnd = tReveal + primeList.length * 0.07 + 2.0;
  const stepT = steps.map((s) => s.t);
  const cellXY = (n: number): [number, number] => [gx + ((n - 1) % cols) * cell, gy + Math.floor((n - 1) / cols) * cell];
  const uncrossedTile = theme.isLight ? 'rgba(18,18,18,0.06)' : 'rgba(255,255,255,0.08)';
  return {
    duration: tEnd,
    audio,
    echo: true,
    draw(ctx, tm) {
      const sk = lastLE(stepT, tm);
      const cur = sk >= 0 && tm < tReveal ? steps[sk] : null;
      let crossedCount = 0;
      for (let n = 1; n <= N; n++) {
        const [x, y] = cellXY(n);
        const ca = crossedAt[n];
        const isCrossed = ca <= tm;
        if (isCrossed && n > 1) crossedCount++;
        const isPrime = n > 1 && !comp[n];
        const pop = isCrossed ? clamp((tm - ca) / 0.18, 0, 1) : 0;
        let fill = uncrossedTile;
        let col = theme.ink;
        let alpha = 1;
        if (isCrossed) {
          fill = n === 1
            ? (theme.isLight ? 'rgba(18,18,18,0.12)' : 'rgba(255,255,255,0.14)')
            : hsl(crossBy[n] * 67 + 10, theme.isLight ? 52 : 70, theme.isLight ? 72 : 42, 0.55 - 0.32 * pop);
          alpha = 1 - 0.65 * pop;
        }
        if (isPrime && tm >= tReveal) {
          const pr = primeList.indexOf(n);
          const k = clamp((tm - (tReveal + pr * 0.075)) / 0.3, 0, 1);
          if (k > 0) {
            fill = theme.accentInk;
            col = theme.isLight ? '#ffffff' : '#0f172a';
            alpha = 0.25 + 0.75 * k;
          }
        }
        if (cur && n === cur.p) {
          fill = theme.accent[cur.idx % theme.accent.length];
          col = theme.isLight ? '#ffffff' : '#0f172a';
          alpha = 1;
        }
        ctx.fillStyle = fill;
        rrect(ctx, x + 3, y + 3, cell - 6, cell - 6, isLand ? 8 : 10);
        ctx.fill();
        text(ctx, String(n), x + cell / 2, y + cell / 2, cell * 0.38, col, { alpha });
        if (!theme.isLight && isCrossed && pop < 1 && n > 1) halo(ctx, x + cell / 2, y + cell / 2, cell * 0.85, theme.ink, 0.45 * (1 - pop));
      }
      const label = tm >= tReveal ? `${primeList.length} PRIMES UNDER ${N}` : cur ? `Eliminating multiples of ${cur.p}` : 'Sieve of Eratosthenes';
      if (isLand) {
        const hx = 1100, hy = 195, hw = 730, hh = 760;
        drawHudCard(ctx, theme, hx, hy, hw, hh, 'SIEVE OF ERATOSTHENES');
        text(ctx, cur ? `ACTIVE FACTOR: ${cur.p}` : tm >= tReveal ? `${primeList.length} PRIMES FOUND` : 'INITIALIZING GRID', hx + 36, hy + 130, 44, tm >= tReveal ? theme.successInk : theme.accentInk, { align: 'left' });
        text(ctx, label, hx + 36, hy + 188, 26, theme.subInk, { align: 'left', weight: 600 });

        const compTotal = Math.max(1, N - 1 - primeList.length);
        const pct = clamp(crossedCount / compTotal, 0, 1);
        text(ctx, `COMPOSITES CROSSED: ${crossedCount} / ${compTotal}`, hx + 36, hy + 258, 22, theme.subInk, { align: 'left', weight: 700 });
        ctx.fillStyle = theme.muted;
        rrect(ctx, hx + 36, hy + 288, hw - 72, 20, 10);
        ctx.fill();
        ctx.fillStyle = tm >= tReveal ? theme.successInk : theme.accentInk;
        rrect(ctx, hx + 36, hy + 288, Math.max(16, (hw - 72) * pct), 20, 10);
        ctx.fill();

        text(ctx, 'REVEALED PRIMES', hx + 36, hy + 362, 22, theme.subInk, { align: 'left', weight: 700 });
        const maxShow = Math.min(primeList.length, 30);
        const pillCols = 6;
        const pw = (hw - 72 - (pillCols - 1) * 10) / pillCols;
        const ph = 46;
        for (let i = 0; i < maxShow; i++) {
          const pn = primeList[i];
          const revealed = tm >= tReveal + i * 0.075 || (cur ? pn <= cur.p : false);
          const colIdx = i % pillCols;
          const rowIdx = Math.floor(i / pillCols);
          const px = hx + 36 + colIdx * (pw + 10);
          const py = hy + 392 + rowIdx * (ph + 10);
          ctx.fillStyle = revealed ? theme.accentInk : theme.muted;
          rrect(ctx, px, py, pw, ph, 10);
          ctx.fill();
          text(ctx, String(pn), px + pw / 2, py + ph / 2, 22, revealed ? (theme.isLight ? '#ffffff' : '#0f172a') : theme.subInk, { weight: 800, alpha: revealed ? 1 : 0.45 });
        }
        if (primeList.length > maxShow) {
          text(ctx, `+ ${primeList.length - maxShow} more primes up to ${primeList[primeList.length - 1]}`, hx + 36, hy + 706, 22, theme.subInk, { align: 'left', weight: 600 });
        }
      } else {
        text(ctx, label, 540, gy + rows * cell + 90, 50, tm >= tReveal ? theme.accentInk : theme.ink);
      }
    },
  };
};
