import type { AudioEvent, Builder, Ctx, Theme } from '../engine/types.ts';
import { PORTRAIT_LAYOUT } from '../engine/types.ts';
import { planNotes } from '../engine/music.ts';
import type { Plan } from '../engine/music.ts';
import { TAU, ball, clamp, drawHudCard, easeOut, halo, hash, hsl, lastLE, lerp, pal, ribbonTrail, rrect, shockwave, text } from '../engine/util.ts';

function ranks(plan: Plan) {
  const fs = [...new Set(plan.notes.map((n) => Math.round(n.f * 100)))].sort((a, b) => a - b);
  return { n: fs.length, rankOf: (f: number) => fs.indexOf(Math.round(f * 100)) };
}

function noteColor(theme: Theme, i: number, total: number, glow = 0): string {
  if (theme.style === 'bauhaus' || theme.style === 'paper') {
    return pal(theme, i);
  }
  const k = total > 1 ? i / (total - 1) : 0.5;
  const hue = (k * 290 + (theme.style === 'blueprint' ? 165 : theme.style === 'oscilloscope' ? 115 : 0)) % 360;
  return hsl(hue, theme.isLight ? 74 : 82, theme.isLight ? 44 + glow * 12 : 48 + glow * 22);
}

function labels(
  ctx: Ctx,
  plan: Plan,
  name: string,
  t: number,
  tt: number[],
  theme: Theme,
  isLand = false
) {
  const k = Math.max(0, lastLE(tt, t));
  const hitCount = tt.length > 0 && tt[0] <= t ? k + 1 : 0;
  const speedText =
    plan.rounds > 1 && plan.notes[plan.notes.length - 1].speed !== 1
      ? `ROUND ${plan.notes[k].round + 1}/${plan.rounds} · ${plan.notes[k].speed.toFixed(1)}× SPEED`
      : `${hitCount} / ${plan.notes.length} NOTES`;

  if (isLand) {
    drawHudCard(ctx, theme, 120, 916, 1680, 96);
    text(ctx, '♪ ' + name, 160, 964, 34, theme.ink, { align: 'left', alpha: 0.92, weight: 800 });
    text(ctx, speedText, 1760, 964, 32, theme.accentInk, { align: 'right', weight: 800 });
    // Mini horizontal progress meter inside bottom bar
    const p = plan.notes.length > 0 ? clamp(hitCount / plan.notes.length, 0, 1) : 0;
    ctx.save();
    ctx.fillStyle = theme.muted;
    rrect(ctx, 810, 958, 300, 12, 6);
    ctx.fill();
    ctx.fillStyle = theme.accentInk;
    rrect(ctx, 810, 958, Math.max(12, 300 * p), 12, 6);
    ctx.fill();
    ctx.restore();
    return;
  }

  text(ctx, '♪ ' + name, 540, 1650, 50, theme.ink, { alpha: 0.88, weight: 700 });
  text(ctx, speedText, 540, 1575, plan.rounds > 1 ? 42 : 38, theme.accentInk, { alpha: 0.92 });
}

/* ---------- 1. Ball hops across xylophone bars ---------- */
export const buildHop: Builder = (c, p) => {
  const theme = c.theme;
  const layoutSpec = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layoutSpec.kind === 'landscape';
  const targetDur = clamp(Number(p.dur ?? p.target ?? 21.5), 10, 45);
  const plan = planNotes(p.song, { target: targetDur, rounds: p.rounds, speedup: p.speedup, transpose: p.transpose ?? 0 });
  const { notes } = plan;
  const { n, rankOf } = ranks(plan);
  const R = p.ballR ?? (isLand ? 26 : 30);
  const layout = (p.layout ?? 'flat') as 'flat' | 'stairs' | 'arc' | 'wave';
  const cxStage = layoutSpec.w / 2;
  interface Bar { x: number; y: number; a: number; len: number; w: number; col: string; cx: number; cy: number }
  const bars: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const k = n > 1 ? i / (n - 1) : 0.5;
    let x = 0, y = 0, a = 0, len = 0, w = 0;
    if (layout === 'arc') {
      a = ((-72 + 144 * k) * Math.PI) / 180;
      const radArc = isLand ? 540 : 470;
      const cyArc = isLand ? 785 : 1250;
      x = cxStage + radArc * Math.sin(a);
      y = cyArc - radArc * Math.cos(a);
      len = isLand ? 205 : 300;
      w = Math.min(isLand ? 88 : 78, (2 * Math.PI * radArc * 0.4) / n - 8);
    } else {
      const xLeft = isLand ? 140 : 80;
      const spanW = isLand ? 1640 : 920;
      const sp = spanW / n;
      x = xLeft + sp * (i + 0.5);
      w = Math.min(isLand ? 105 : 90, sp - 10);
      if (isLand) {
        if (layout === 'flat') { y = 485; len = 375 - k * 225; }
        else if (layout === 'wave') { y = 550 - Math.sin(k * Math.PI * 1.8) * 140; len = 875 - y; }
        else { y = 740 - k * 330; len = 880 - y; }
      } else {
        if (layout === 'flat') { y = 820; len = 640 - k * 400; }
        else if (layout === 'wave') { y = 960 - Math.sin(k * Math.PI * 1.8) * 260; len = 1480 - y; }
        else { y = 1330 - k * 640; len = 1500 - y; }
      }
    }
    bars.push({ x, y, a, len, w, col: noteColor(theme, i, n), cx: x + Math.sin(a) * R, cy: y - Math.cos(a) * R });
  }
  const tt = notes.map((x) => x.t);
  const ctr = notes.map((x) => bars[rankOf(x.f)]);
  const ballAt = (t: number): [number, number] => {
    if (t <= tt[0]) {
      const s = clamp(t / tt[0], 0, 1);
      const startX = lerp(cxStage, ctr[0].cx, 0.45);
      return [lerp(startX, ctr[0].cx, s), lerp(isLand ? 210 : 420, ctr[0].cy, s * s)];
    }
    const k = lastLE(tt, t);
    if (k >= notes.length - 1) return [ctr[k].cx, ctr[k].cy];
    const T = tt[k + 1] - tt[k];
    const s = (t - tt[k]) / T;
    const lift = clamp(65 + (isLand ? 390 : 520) * T, 65, isLand ? 280 : 420);
    return [lerp(ctr[k].cx, ctr[k + 1].cx, s), lerp(ctr[k].cy, ctr[k + 1].cy, s) - lift * 4 * s * (1 - s)];
  };
  const voice = p.voice ?? 'marimba';
  const panHalf = isLand ? 960 : 700;
  const audio: AudioEvent[] = notes.map((x) => ({ t: x.t, f: x.f, voice, v: 0.9, pan: clamp((ctr[x.idx].x - cxStage) / panHalf, -0.85, 0.85) }));
  const duration = plan.end + 1.0;
  return {
    duration,
    audio,
    draw(ctx, t) {
      const k = lastLE(tt, t);
      const glow = new Float32Array(n);
      const dep = new Float32Array(n);
      for (let j = k; j >= 0 && j > k - 30; j--) {
        const dt = t - tt[j];
        if (dt > 0.7) break;
        const b = rankOf(notes[j].f);
        glow[b] = Math.max(glow[b], 1 - dt / 0.7);
        dep[b] = Math.max(dep[b], Math.max(0, 1 - dt / 0.15));
      }
      for (let i = 0; i < n; i++) {
        const b = bars[i];
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.a);
        ctx.translate(0, dep[i] * 12);
        if (!theme.isLight && glow[i] > 0.05) halo(ctx, 0, 20, b.w * 1.4, b.col, glow[i] * 0.45);
        ctx.fillStyle = glow[i] > 0.1 ? noteColor(theme, i, n, glow[i]) : b.col;
        rrect(ctx, -b.w / 2, 0, b.w, b.len, 14);
        ctx.fill();
        if (theme.isLight) {
          ctx.strokeStyle = theme.muted;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.32)';
        rrect(ctx, -b.w / 2 + 4, 4, b.w - 8, 12, 6);
        ctx.fill();
        ctx.restore();
      }
      for (let j = k; j >= 0 && j > k - 10; j--) {
        const dt = t - tt[j];
        if (dt > 0.52) break;
        const b = ctr[j];
        shockwave(ctx, b.x, b.y, dt / 0.52, isLand ? 84 : 104, b.col, 3.5);
      }
      for (let j = k; j >= 0 && j > k - 30; j--) {
        const dt = t - tt[j];
        if (dt > 0.6) break;
        const b = ctr[j];
        for (let s = 0; s < 7; s++) {
          const ang = -Math.PI / 2 + b.a + (hash(j, s) - 0.5) * 2.6;
          const d = easeOut(dt / 0.6) * (70 + hash(j, s + 9) * 90);
          const px = b.x + Math.cos(ang) * d;
          const py = b.y + Math.sin(ang) * d;
          ctx.save();
          ctx.globalAlpha = 1 - dt / 0.6;
          ctx.fillStyle = b.col;
          ctx.beginPath();
          ctx.arc(px, py, 5 * (1 - dt / 0.6) + 1.5, 0, TAU);
          ctx.fill();
          ctx.restore();
        }
      }
      const ballCol = ctr[Math.max(0, k)].col;
      const trailPts: Array<[number, number]> = [];
      for (let j = 11; j >= 0; j--) {
        trailPts.push(ballAt(Math.max(0, t - j * 0.018)));
      }
      ribbonTrail(ctx, trailPts, R * 1.15, ballCol, theme.isLight);
      const [bx, by] = ballAt(t);
      const sq = k >= 0 ? Math.max(0, 1 - (t - tt[k]) / 0.09) : 0;
      ctx.save();
      ctx.translate(bx, by + R * 0.2 * sq);
      ctx.scale(1 + 0.22 * sq, 1 - 0.22 * sq);
      ball(ctx, 0, 0, R, ballCol, 1.8, theme.isLight);
      ctx.restore();
      labels(ctx, plan, p.song.name, t, tt, theme, isLand);
    },
  };
};

/* ---------- 2. Rain of balls on piano-like keys ---------- */
export const buildRain: Builder = (c, p) => {
  const theme = c.theme;
  const layoutSpec = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layoutSpec.kind === 'landscape';
  const targetDur = clamp(Number(p.dur ?? p.target ?? 21.5), 10, 45);
  const plan = planNotes(p.song, { target: targetDur, rounds: p.rounds, speedup: p.speedup, transpose: p.transpose ?? 0 });
  const { notes } = plan;
  const { n, rankOf } = ranks(plan);
  const xLeft = isLand ? 140 : 80;
  const spanW = isLand ? 1640 : 920;
  const sp = spanW / n;
  const kw = Math.min(isLand ? 96 : 80, sp - 8);
  const R = Math.min(isLand ? 24 : 28, kw / 2 - 2);
  const xs = Array.from({ length: n }, (_, i) => xLeft + sp * (i + 0.5));
  const tt = notes.map((x) => x.t);
  const Tf = Math.min(p.fall ?? 0.68, 0.72);
  const hitY = isLand ? 715 : 1240;
  const top = isLand ? 165 : 340;
  const keyH = isLand ? 168 : 268;
  const voice = p.voice ?? 'celesta';
  const cxStage = layoutSpec.w / 2;
  const audio: AudioEvent[] = notes.map((x) => ({
    t: x.t,
    f: x.f,
    voice,
    v: 0.85,
    pan: clamp((xs[rankOf(x.f)] - cxStage) / (isLand ? 960 : 700), -0.85, 0.85),
  }));
  return {
    duration: plan.end + 1.0,
    audio,
    draw(ctx, t) {
      const k = lastLE(tt, t + Tf);
      const glow = new Float32Array(n);
      const dep = new Float32Array(n);
      for (let j = k; j >= 0; j--) {
        const dt = t - tt[j];
        if (dt > 0.9) break;
        if (dt >= 0) {
          const b = rankOf(notes[j].f);
          glow[b] = Math.max(glow[b], 1 - dt / 0.6);
          dep[b] = Math.max(dep[b], Math.max(0, 1 - dt / 0.14));
        }
      }
      for (let i = 0; i < n; i++) {
        const baseCol = noteColor(theme, i, n, glow[i]);
        ctx.save();
        ctx.globalAlpha = theme.isLight ? 0.08 : 0.15;
        ctx.fillStyle = baseCol;
        ctx.fillRect(xs[i] - kw / 2, top, kw, hitY - top);
        ctx.restore();

        const ky = hitY + 6 + dep[i] * 10;
        if (!theme.isLight && glow[i] > 0) halo(ctx, xs[i], hitY, kw * 1.25, baseCol, glow[i] * 0.65);
        ctx.fillStyle = baseCol;
        rrect(ctx, xs[i] - kw / 2, ky, kw, keyH, 16);
        ctx.fill();
        if (theme.isLight) {
          ctx.strokeStyle = theme.muted;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(255,255,255,0.46)';
        rrect(ctx, xs[i] - kw / 2 + 4, ky + 4, kw - 8, 12, 6);
        ctx.fill();
      }
      for (let j = k; j >= 0; j--) {
        const dt = t - tt[j];
        if (dt > 0.85) break;
        const r = rankOf(notes[j].f);
        const col = noteColor(theme, r, n);
        let y: number;
        let alpha = 1;
        if (dt < 0) {
          const s = clamp((t - (tt[j] - Tf)) / Tf, 0, 1);
          y = lerp(top, hitY - R, s * s);
          ctx.save();
          ctx.globalAlpha = theme.isLight ? 0.18 : 0.3;
          ctx.fillStyle = col;
          ctx.fillRect(xs[r] - R * 0.55, y - 90 * s, R * 1.1, 90 * s);
          ctx.restore();
        } else {
          const u = clamp(dt / 0.4, 0, 1);
          y = hitY - R - 4 * 52 * u * (1 - u);
          alpha = 1 - clamp((dt - 0.35) / 0.45, 0, 1);
          if (dt < 0.28) {
            const rp = dt / 0.28;
            ctx.save();
            ctx.globalAlpha = (1 - rp) * 0.72;
            ctx.strokeStyle = col;
            ctx.lineWidth = 4 * (1 - rp) + 1.5;
            ctx.beginPath();
            ctx.arc(xs[r], hitY, R + 52 * easeOut(rp), Math.PI, TAU);
            ctx.stroke();
            ctx.restore();
          }
        }
        ctx.globalAlpha = alpha;
        ball(ctx, xs[r], y, R, col, 1.8, theme.isLight);
        ctx.globalAlpha = 1;
      }
      labels(ctx, plan, p.song.name, t, tt, theme, isLand);
    },
  };
};

/* ---------- 3. Ball inside a ring draws a star while playing ---------- */
export const buildRing: Builder = (c, p) => {
  const theme = c.theme;
  const layoutSpec = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layoutSpec.kind === 'landscape';
  const targetDur = clamp(Number(p.dur ?? p.target ?? 21.5), 10, 45);
  const plan = planNotes(p.song, { target: targetDur, rounds: p.rounds, speedup: p.speedup, transpose: p.transpose ?? 0 });
  const { notes } = plan;
  const CX = isLand ? 620 : 540;
  const CY = isLand ? 565 : 900;
  const RR = isLand ? 360 : 420;
  const step = (TAU * p.k) / p.m + (p.drift ?? 0);
  const tt = notes.map((x) => x.t);
  const P = notes.map((_, j) => {
    const a = -Math.PI / 2 + j * step;
    return { x: CX + RR * Math.cos(a), y: CY + RR * Math.sin(a), a };
  });
  const startX = CX + (isLand ? 140 : 170) * Math.cos(P[0].a + 1.25);
  const startY = CY + (isLand ? 140 : 170) * Math.sin(P[0].a + 1.25);
  const pos = (t: number): [number, number] => {
    if (t <= tt[0]) { const s = clamp(t / tt[0], 0, 1); return [lerp(startX, P[0].x, s), lerp(startY, P[0].y, s)]; }
    const k = lastLE(tt, t);
    if (k >= notes.length - 1) return [P[k].x, P[k].y];
    const s = (t - tt[k]) / (tt[k + 1] - tt[k]);
    return [lerp(P[k].x, P[k + 1].x, s), lerp(P[k].y, P[k + 1].y, s)];
  };
  const voice = p.voice ?? 'kalimba';
  const audio: AudioEvent[] = notes.map((x, j) => ({ t: x.t, f: x.f, voice, v: 0.85, pan: (P[j].x - CX) / 600 }));
  const { n: rankCount, rankOf } = ranks(plan);
  return {
    duration: plan.end + 1.1,
    audio,
    draw(ctx, t) {
      const k = lastLE(tt, t);
      if (!theme.isLight) halo(ctx, CX, CY, RR * 1.1, theme.ink, 0.04);
      ctx.lineCap = 'round';
      ctx.lineWidth = 3.5;
      for (let j = 0; j < k; j++) {
        ctx.save();
        ctx.globalAlpha = theme.isLight ? 0.6 : 0.5;
        ctx.strokeStyle = noteColor(theme, j, Math.max(12, notes.length % 24 || 12));
        ctx.beginPath();
        ctx.moveTo(P[j].x, P[j].y);
        ctx.lineTo(P[j + 1].x, P[j + 1].y);
        ctx.stroke();
        ctx.restore();
      }
      const [bx, by] = pos(t);
      if (k >= 0) {
        ctx.strokeStyle = noteColor(theme, k, 12);
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(P[k].x, P[k].y);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
      ctx.strokeStyle = theme.muted;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(CX, CY, RR + 12, 0, TAU);
      ctx.stroke();
      for (let j = k; j >= 0 && j > k - 14; j--) {
        const dt = t - tt[j];
        if (dt > 0.55) break;
        const f = 1 - dt / 0.55;
        const col = noteColor(theme, j, 12);
        ctx.save();
        ctx.globalAlpha = f;
        ctx.strokeStyle = col;
        ctx.lineWidth = 8 + 14 * f;
        ctx.beginPath();
        ctx.arc(CX, CY, RR + 12, P[j].a - 0.13, P[j].a + 0.13);
        ctx.stroke();
        ctx.globalAlpha = f * 0.65;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(P[j].x, P[j].y, 20 + 68 * easeOut(dt / 0.55), 0, TAU);
        ctx.stroke();
        ctx.restore();
      }
      ball(ctx, bx, by, isLand ? 22 : 26, noteColor(theme, Math.max(0, k), 12), 1.8, theme.isLight);

      if (isLand) {
        const rx = 1130, ry = 205, rw = 690, rh = 720, rcx = rx + rw / 2;
        drawHudCard(ctx, theme, rx, ry, rw, rh, 'POLYGON STAR CAVITY');
        const hitCount = tt[0] <= t ? Math.max(0, k) + 1 : 0;
        text(ctx, `${hitCount} / ${notes.length}`, rcx, ry + 180, 96, theme.ink, { weight: 800 });
        text(ctx, 'CHORD IMPACTS', rcx, ry + 255, 28, theme.accentInk, { weight: 800 });
        text(ctx, `Step Ratio: ${p.k} / ${p.m}${p.drift ? ' + drift' : ''}`, rcx, ry + 325, 30, theme.subInk, { weight: 600 });
        // Mini pitch resonance bars
        const barCount = Math.min(14, rankCount);
        const bw = (rw - 120) / Math.max(1, barCount);
        const curRank = k >= 0 ? rankOf(notes[k].f) : -1;
        for (let bi = 0; bi < barCount; bi++) {
          const active = bi === curRank;
          const bh = active ? 110 : 32 + ((bi * 19 + hitCount) % 45);
          ctx.fillStyle = active ? noteColor(theme, bi, barCount, 0.8) : theme.muted;
          rrect(ctx, rx + 60 + bi * bw + 4, ry + 515 - bh, Math.max(8, bw - 8), bh, 6);
          ctx.fill();
        }
        text(ctx, '♪ ' + p.song.name, rcx, ry + 595, 38, theme.ink, { weight: 800 });
        const statusStr =
          plan.rounds > 1 && plan.notes[plan.notes.length - 1].speed !== 1 && k >= 0
            ? `ROUND ${notes[k].round + 1}/${plan.rounds} · ${notes[k].speed.toFixed(1)}× SPEED`
            : `Voice: ${voice.toUpperCase()}`;
        text(ctx, statusStr, rcx, ry + 655, 26, theme.subInk, { weight: 700 });
      } else {
        labels(ctx, plan, p.song.name, t, tt, theme, false);
      }
    },
  };
};

/* ---------- 4. Every bounce adds a ball (and a note) ---------- */
export const buildMultiply: Builder = (c, p) => {
  const theme = c.theme;
  const layoutSpec = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layoutSpec.kind === 'landscape';
  const D: number = clamp(Number(p.dur ?? p.duration ?? 22), 10, 45);
  const cap: number = p.cap ?? 70;
  const g: number = p.gravity ?? 0;
  const R0 = isLand ? 360 : 430;
  const CX = isLand ? 620 : 540;
  const CY = isLand ? 565 : 900;
  const br: number = p.ballR ?? (isLand ? 16 : 19);
  const speed: number = (p.speed ?? 680) * (isLand ? 0.86 : 1);
  const plan = planNotes(p.song, { target: Math.max(8, D - 0.5), rounds: 1, transpose: p.transpose ?? 0 });
  const fs = plan.notes.map((n) => n.f);
  const rng = c.rng;
  const dt = 1 / 240;
  const steps = Math.floor(D * 240);
  const bx: number[] = [], by: number[] = [], vx: number[] = [], vy: number[] = [];
  const spawn = (x: number, y: number, a: number) => {
    bx.push(x); by.push(y); vx.push(Math.cos(a) * speed); vy.push(Math.sin(a) * speed);
  };
  spawn(CX + R0 * 0.48, CY - R0 * 0.54, -0.55 + (rng() - 0.5) * 0.45);
  const frames: Float32Array[] = [];
  const hitsT: number[] = [];
  const hitsA: number[] = [];
  const audio: AudioEvent[] = [];
  const voice = p.voice ?? 'rhodes';
  const gap = (D * 0.82) / (cap - 1);
  let lastSpawn = -1, lastSound = -1, hi = 0;
  for (let i = 0; i <= steps; i++) {
    const t = i * dt;
    if (i % 4 === 0) {
      const arr = new Float32Array(bx.length * 2);
      for (let b = 0; b < bx.length; b++) { arr[b * 2] = bx[b]; arr[b * 2 + 1] = by[b]; }
      frames.push(arr);
    }
    const nb = bx.length;
    for (let b = 0; b < nb; b++) {
      vy[b] += g * dt;
      bx[b] += vx[b] * dt;
      by[b] += vy[b] * dt;
      const dx = bx[b] - CX, dy = by[b] - CY;
      const d = Math.hypot(dx, dy);
      if (d > R0 - br) {
        const nx = dx / d, ny = dy / d;
        bx[b] = CX + nx * (R0 - br);
        by[b] = CY + ny * (R0 - br);
        const vn = vx[b] * nx + vy[b] * ny;
        if (vn > 0) {
          vx[b] -= 2 * vn * nx;
          vy[b] -= 2 * vn * ny;
          const rot = (rng() - 0.5) * 0.12;
          const cs = Math.cos(rot), sn = Math.sin(rot);
          const ux = vx[b] * cs - vy[b] * sn;
          vy[b] = vx[b] * sn + vy[b] * cs;
          vx[b] = ux;
          hitsT.push(t);
          hitsA.push(Math.atan2(ny, nx));
          if (t - lastSound >= 0.05) {
            audio.push({ t, f: fs[hi % fs.length], voice, v: 0.72, pan: nx * 0.6 });
            hi++;
            lastSound = t;
          }
          if (bx.length < cap && t - lastSpawn >= gap) {
            lastSpawn = t;
            spawn(bx[b], by[b], Math.atan2(-ny, -nx) + (rng() - 0.5) * 1.6);
          }
        }
      }
    }
  }
  return {
    duration: D + 1,
    audio,
    draw(ctx, t) {
      const f = clamp(Math.floor(t * 60), 0, frames.length - 1);
      const cur = frames[f];
      const count = cur.length / 2;
      const hk = lastLE(hitsT, t);
      ctx.lineWidth = 6;
      ctx.strokeStyle = theme.muted;
      ctx.beginPath();
      ctx.arc(CX, CY, R0 + 8, 0, TAU);
      ctx.stroke();
      for (let j = hk; j >= 0 && j > hk - 64; j--) {
        const age = t - hitsT[j];
        if (age > 0.38) break;
        const fa = 1 - age / 0.38;
        const hitCol = noteColor(theme, Math.round((hitsA[j] + Math.PI) * 3), 12);
        ctx.save();
        ctx.globalAlpha = fa;
        ctx.strokeStyle = hitCol;
        ctx.lineWidth = 6 + 10 * fa;
        ctx.beginPath();
        ctx.arc(CX, CY, R0 + 8, hitsA[j] - 0.06, hitsA[j] + 0.06);
        ctx.stroke();
        ctx.restore();
        if (j > hk - 14) {
          shockwave(
            ctx,
            CX + Math.cos(hitsA[j]) * R0,
            CY + Math.sin(hitsA[j]) * R0,
            age / 0.38,
            isLand ? 58 : 72,
            hitCol,
            3
          );
        }
      }
      ctx.lineCap = 'round';
      for (let tr = 1; tr <= 4; tr++) {
        const pf = frames[Math.max(0, f - tr)];
        ctx.lineWidth = br * 1.15 * (1 - tr / 5);
        for (let b = 0; b < Math.min(count, pf.length / 2); b++) {
          ctx.save();
          ctx.globalAlpha = theme.isLight ? 0.14 : 0.2;
          ctx.strokeStyle = noteColor(theme, b, 12);
          ctx.beginPath();
          ctx.moveTo(pf[b * 2], pf[b * 2 + 1]);
          ctx.lineTo(cur[b * 2], cur[b * 2 + 1]);
          ctx.stroke();
          ctx.restore();
        }
      }
      for (let b = 0; b < count; b++) ball(ctx, cur[b * 2], cur[b * 2 + 1], br, noteColor(theme, b, 12), 1.6, theme.isLight);
      if (isLand) {
        const rx = 1130, ry = 205, rw = 690, rh = 720, rcx = rx + rw / 2;
        drawHudCard(ctx, theme, rx, ry, rw, rh, 'CHAIN MULTIPLIER');
        text(ctx, '×' + count, rcx, ry + 205, 148, theme.ink, { alpha: 0.96 });
        text(ctx, `ACTIVE BALLS  (CAP ${cap})`, rcx, ry + 320, 32, theme.accentInk, { weight: 800 });
        ctx.save();
        ctx.fillStyle = theme.muted;
        rrect(ctx, rx + 70, ry + 380, rw - 140, 18, 9);
        ctx.fill();
        ctx.fillStyle = count >= cap ? theme.successInk : theme.accentInk;
        rrect(ctx, rx + 70, ry + 380, Math.max(18, (rw - 140) * clamp(count / cap, 0, 1)), 18, 9);
        ctx.fill();
        ctx.restore();
        text(ctx, `${Math.max(0, hk + 1)} wall impacts`, rcx, ry + 465, 32, theme.subInk, { weight: 700 });
        text(ctx, '♪ ' + p.song.name, rcx, ry + 575, 40, theme.ink, { weight: 800 });
        text(ctx, g > 0 ? `Gravity g = ${g} · ${voice}` : `Zero-gravity cavity · ${voice}`, rcx, ry + 645, 26, theme.subInk, { weight: 600 });
      } else {
        text(ctx, '×' + count, 540, 1470, 165, theme.ink, { alpha: 0.95 });
        text(ctx, 'BALLS', 540, 1590, 44, theme.accentInk);
        text(ctx, '♪ ' + p.song.name, 540, 1690, 42, theme.subInk, { weight: 600 });
      }
    },
  };
};

