import type { AudioEvent, Builder } from '../engine/types.ts';
import { PORTRAIT_LAYOUT } from '../engine/types.ts';
import { TAU, ball, ballSkinColor, clamp, drawHudCard, fmtInt, halo, rrect, scaleFreqs, seriesColor, shockwave, text } from '../engine/util.ts';

/* ---------- Pendulum wave ---------- */
export const buildPendWave: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const N: number = p.n ?? 20;
  const T: number = clamp(Number(p.dur ?? p.T ?? 22), 10, 45);
  const K: number = p.K ?? 15;
  const loopFade = Boolean(p.loopFade);
  const view: 'rails' | 'wave' = p.view ?? 'rails';
  const f = Array.from({ length: N }, (_, i) => (K + i) / T);
  const sc = scaleFreqs(p.scale ?? 0, 392, N);
  const voice: AudioEvent['voice'] = p.voice ?? 'kalimba';
  const audio: AudioEvent[] = [];
  const dur = loopFade ? T : T + 1.4;

  if (loopFade) {
    audio.push({ t: 0.04, f: 261.63, voice: 'bell', v: 0.36, pan: -0.25 });
    audio.push({ t: 0.05, f: 329.63, voice: 'bell', v: 0.34, pan: 0 });
    audio.push({ t: 0.06, f: 392.0, voice: 'bell', v: 0.34, pan: 0.25 });
  }

  for (let i = 0; i < N; i++) {
    for (let k = 0; ; k++) {
      const t = (0.25 + 0.5 * k) / f[i];
      if (t > dur - (loopFade ? 0.25 : 0.5)) break;
      audio.push({ t: t + 0.05, f: sc[i], voice, v: 0.24, pan: (i / (N - 1) - 0.5) * 1.2 });
    }
  }
  const chordT = loopFade ? Math.max(0.5, T - 0.14) : T;
  audio.push({ t: chordT, f: sc[0], voice: 'celesta', v: 0.45, pan: 0 });
  audio.push({ t: chordT + 0.03, f: sc[Math.min(N - 1, 4)], voice: 'celesta', v: 0.42, pan: -0.25 });
  audio.push({ t: chordT + 0.06, f: sc[Math.min(N - 1, 7)], voice: 'celesta', v: 0.42, pan: 0.25 });

  const pos = (i: number, t: number) => Math.sin(TAU * f[i] * t);
  const span = view === 'rails' ? (isLand ? 630 : 1050) : (isLand ? 1540 : 880);
  const sp = span / Math.max(1, N - 1);
  const r = clamp(sp * 0.38, 6, isLand ? 20 : 22);
  const centerX = layout.w / 2;
  const xy = (i: number, t: number): [number, number] => {
    const s = pos(i, t);
    if (view === 'rails') {
      return isLand
        ? [centerX + 680 * s, 185 + i * sp]
        : [centerX + 420 * s, 420 + i * sp];
    }
    return isLand
      ? [190 + i * sp, 505 + 255 * s]
      : [100 + i * sp, 900 + 470 * s];
  };

  return {
    duration: dur,
    audio,
    echo: true,
    draw(ctx, t) {
      ctx.lineCap = 'round';
      for (let i = 0; i < N; i++) {
        ctx.strokeStyle = theme.muted;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        if (view === 'rails') {
          const yLine = (isLand ? 185 : 420) + i * sp;
          const xHalf = isLand ? 680 : 420;
          ctx.moveTo(centerX - xHalf, yLine);
          ctx.lineTo(centerX + xHalf, yLine);
        } else {
          const xLine = (isLand ? 190 : 100) + i * sp;
          const yMid = isLand ? 505 : 900;
          const yAmp = isLand ? 255 : 470;
          ctx.moveTo(xLine, yMid - yAmp);
          ctx.lineTo(xLine, yMid + yAmp);
        }
        ctx.stroke();
      }
      if (view === 'wave') {
        ctx.save();
        ctx.globalAlpha = 0.55;
        ctx.strokeStyle = theme.subInk;
        ctx.lineWidth = 4;
        ctx.beginPath();
        for (let i = 0; i < N; i++) {
          const [x, y] = xy(i, t);
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }
      for (let i = 0; i < N; i++) {
        const baseCol = seriesColor(theme, i, N);
        const col = ballSkinColor(baseCol);
        for (let j = 7; j >= 1; j--) {
          const [x, y] = xy(i, Math.max(0, t - j * 0.035));
          ctx.save();
          ctx.globalAlpha = (theme.isLight ? 0.16 : 0.24) * (1 - j / 8);
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(x, y, r * (1 - j / 12), 0, TAU);
          ctx.fill();
          ctx.restore();
        }
        const k = Math.floor((f[i] * t - 0.25) / 0.5);
        const fl = k >= 0 ? Math.max(0, 1 - (t - (0.25 + 0.5 * k) / f[i]) / 0.2) : 0;
        const [x, y] = xy(i, t);
        if (fl > 0.08) shockwave(ctx, x, y, 1 - fl, r * 2.6, col, 2.6);
        if (!theme.isLight && fl > 0) halo(ctx, x, y, r * 2.4, col, fl * 0.65);
        ball(ctx, x, y, r * (1 + 0.22 * fl), baseCol, 1.5, theme.isLight);
      }
      if (t >= T - 0.15 && t <= T + 0.85) {
        shockwave(ctx, centerX, isLand ? 505 : 900, (t - (T - 0.15)) / 1.0, isLand ? 520 : 480, theme.successInk, 5);
      }

      const alignNearEnd = clamp(1 - Math.abs(t - T) / 0.65, 0, 1);
      const alignAtStart = loopFade ? clamp(1 - t / 0.45, 0, 1) : 0;
      const a = Math.max(alignNearEnd, alignAtStart);
      if (loopFade && alignAtStart > 0.05) {
        ctx.save();
        ctx.globalAlpha = alignAtStart * 0.14;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, layout.w, layout.h);
        ctx.restore();
      }
      const rem = Math.max(0, T - t);
      if (isLand) {
        drawHudCard(ctx, theme, 120, 884, 1680, 126);
        text(ctx, `${Math.min(t, T).toFixed(1)} s`, 170, 947, 64, theme.ink, { align: 'left', alpha: 0.96 });
        if (a > 0.05) {
          text(ctx, '✓ ALIGNED!', centerX, 947, 52, theme.successInk, { alpha: a });
        } else if (loopFade && t >= T - 3.4 && t < T - 0.35) {
          text(ctx, 'WATCH THE LINE…', centerX, 947, 42, theme.accentInk, { weight: 800 });
        } else {
          text(ctx, `${N} PENDULUMS · WAVE PHASE`, centerX, 947, 30, theme.subInk, { weight: 700 });
        }
        text(
          ctx,
          rem > 0.15 ? `SYNC IN ${rem.toFixed(1)} s` : 'FULL ALIGNMENT',
          1750,
          947,
          32,
          rem > 0.15 ? theme.accentInk : theme.successInk,
          { align: 'right', weight: 800 }
        );
      } else {
        const labelY = view === 'rails' ? 1520 : 1470;
        if (a > 0.05) {
          text(ctx, '✓ ALIGNED!', centerX, labelY, 84, theme.successInk, { alpha: a });
        } else if (loopFade && t >= T - 3.4 && t < T - 0.35) {
          text(ctx, 'WATCH THE LINE...', centerX, labelY, 62, theme.accentInk, { weight: 800 });
        }
        text(ctx, `${Math.min(t, T).toFixed(1)} s`, centerX, 1600, 108, theme.ink, { alpha: 0.95 });
        text(
          ctx,
          rem > 0.15 ? `${N} pendulums · sync in ${rem.toFixed(1)} s` : `${N} pendulums · full alignment`,
          centerX,
          1700,
          38,
          rem > 0.15 ? theme.accentInk : theme.successInk,
          { weight: 600 }
        );
      }
    },
  };
};

/* ---------- Orbits that realign ---------- */
export const buildOrbits: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const N: number = p.n ?? 14;
  const T: number = clamp(Number(p.dur ?? p.T ?? 22), 10, 45);
  const K: number = p.K ?? 3;
  const connect: boolean = p.connect ?? true;
  const CX = isLand ? 620 : 540;
  const CY = isLand ? 565 : 880;
  const rInner = isLand ? 84 : 110;
  const rSpan = isLand ? 276 : 330;
  const rad = (i: number) => rInner + (i * rSpan) / (N - 1);
  const revs = (i: number) => K + (N - 1 - i);
  const sc = scaleFreqs(p.scale ?? 2, 329.63, N);
  const voice: AudioEvent['voice'] = p.voice ?? 'celesta';
  const audio: AudioEvent[] = [];
  const dur = T + 1.6;
  for (let i = 0; i < N; i++)
    for (let k = 0; ; k++) {
      const t = (k * T) / revs(i);
      if (t > dur - 0.6) break;
      audio.push({ t: t + 0.05, f: sc[N - 1 - i], voice, v: 0.48, pan: (i / (N - 1) - 0.5) * 0.7 });
    }
  audio.push({ t: T, f: sc[0], voice: 'celesta', v: 0.44, pan: 0 });
  audio.push({ t: T + 0.03, f: sc[Math.min(N - 1, 4)], voice: 'celesta', v: 0.4, pan: -0.2 });
  const ang = (i: number, t: number) => -Math.PI / 2 + (TAU * revs(i) * t) / T;
  return {
    duration: dur,
    audio,
    draw(ctx, t) {
      const flashT = clamp(1 - Math.abs(t - T) / 0.8, 0, 1);
      ctx.lineWidth = 2;
      for (let i = 0; i < N; i++) {
        ctx.strokeStyle = theme.muted;
        ctx.beginPath();
        ctx.arc(CX, CY, rad(i), 0, TAU);
        ctx.stroke();
      }
      ctx.save();
      ctx.globalAlpha = 0.28 + 0.65 * flashT;
      ctx.strokeStyle = flashT > 0.4 ? theme.successInk : theme.ink;
      ctx.lineWidth = 3 + 5 * flashT;
      ctx.beginPath();
      ctx.moveTo(CX, CY);
      ctx.lineTo(CX, CY - rad(N - 1) - 20);
      ctx.stroke();
      ctx.restore();
      if (connect) {
        ctx.save();
        ctx.globalAlpha = 0.48;
        ctx.strokeStyle = theme.subInk;
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let i = 0; i < N; i++) {
          const a = ang(i, t);
          const x = CX + rad(i) * Math.cos(a), y = CY + rad(i) * Math.sin(a);
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }
      for (let i = 0; i < N; i++) {
        const col = seriesColor(theme, i, N);
        const a = ang(i, t);
        const w = (TAU * revs(i)) / T;
        ctx.lineWidth = isLand ? 6 : 7;
        ctx.lineCap = 'round';
        const seg = 14;
        const len = Math.min(0.9, 0.35 * w * 0.5 + 0.2);
        for (let s = 0; s < seg; s++) {
          ctx.save();
          ctx.globalAlpha = (theme.isLight ? 0.38 : 0.48) * (1 - s / seg);
          ctx.strokeStyle = col;
          ctx.beginPath();
          ctx.arc(CX, CY, rad(i), a - (len * (s + 1)) / seg, a - (len * s) / seg);
          ctx.stroke();
          ctx.restore();
        }
        const x = CX + rad(i) * Math.cos(a), y = CY + rad(i) * Math.sin(a);
        const k = Math.floor((revs(i) * t) / T);
        const fl = Math.max(0, 1 - (t - (k * T) / revs(i)) / 0.25);
        if (fl > 0.12) shockwave(ctx, x, y, 1 - fl, isLand ? 38 : 44, col, 2.4);
        ball(ctx, x, y, (isLand ? 9.5 : 11) + 4 * fl, col, 1.6 + fl * 0.6, theme.isLight);
      }
      if (t >= T - 0.12 && t <= T + 0.95) {
        shockwave(ctx, CX, CY, (t - (T - 0.12)) / 1.07, rad(N - 1) + 90, theme.successInk, 5);
      }
      const rem = Math.max(0, T - t);
      if (isLand) {
        const rx = 1130, ry = 205, rw = 690, rh = 720, rcx = rx + rw / 2;
        drawHudCard(ctx, theme, rx, ry, rw, rh, 'RESONANT ORBITAL PHASE');
        text(ctx, `${Math.min(t, T).toFixed(1)} s`, rcx, ry + 185, 112, theme.ink, { alpha: 0.96 });
        text(
          ctx,
          flashT > 0.4 ? '✓ ALL ALIGNED!' : `${N} orbits · sync in ${rem.toFixed(1)} s`,
          rcx,
          ry + 280,
          flashT > 0.4 ? 48 : 34,
          flashT > 0.4 ? theme.successInk : theme.accentInk,
          { weight: 800 }
        );
        // Live orbital phase progress strip per body
        const rowH = Math.min(20, 260 / N);
        const barMaxW = rw - 170;
        for (let i = 0; i < N; i++) {
          const frac = ((revs(i) * Math.min(t, T)) / T) % 1;
          const by = ry + 350 + i * (rowH + 3);
          ctx.fillStyle = theme.muted;
          rrect(ctx, rx + 96, by, barMaxW, Math.max(6, rowH - 4), 4);
          ctx.fill();
          ctx.fillStyle = seriesColor(theme, i, N);
          rrect(ctx, rx + 96, by, Math.max(8, barMaxW * (flashT > 0.4 ? 1 : frac)), Math.max(6, rowH - 4), 4);
          ctx.fill();
        }
        text(ctx, `Period T = ${T}s · Base Revs K = ${K}`, rcx, ry + 665, 24, theme.subInk, { weight: 600 });
      } else {
        text(ctx, `${Math.min(t, T).toFixed(1)} s`, 540, 1480, 125, theme.ink, { alpha: 0.95 });
        text(ctx, flashT > 0.4 ? 'ALL ALIGNED!' : `${N} orbits · sync in ${rem.toFixed(1)} s`, 540, 1600, flashT > 0.4 ? 74 : 44, flashT > 0.4 ? theme.successInk : theme.accentInk);
      }
    },
  };
};

/* ---------- Pi hidden in colliding blocks ---------- */
interface PiRes { x1: Float64Array; x2: Float64Array; wall: Uint8Array; n: number; v1: number; v2: number }

export function simPi(d: number, h1: number, h2: number, x1i: number, x2i: number): PiRes {
  const m1 = 1, m2 = Math.pow(100, d);
  let x1 = x1i, x2 = x2i, v1 = 0, v2 = -1;
  const X1 = [x1], X2 = [x2], W: number[] = [0];
  for (let guard = 0; guard < 20000; guard++) {
    if (v1 >= 0 && v2 >= v1) break;
    const tw = v1 < 0 ? (x1 - h1) / -v1 : Infinity;
    const gap = Math.max(0, x2 - h2 - (x1 + h1));
    const tb = v1 > v2 ? gap / (v1 - v2) : Infinity;
    const dt = Math.min(tw, tb);
    if (!isFinite(dt)) break;
    x1 += v1 * dt;
    x2 += v2 * dt;
    if (tw <= tb) { v1 = -v1; W.push(1); }
    else {
      const u1 = ((m1 - m2) * v1 + 2 * m2 * v2) / (m1 + m2);
      const u2 = ((m2 - m1) * v2 + 2 * m1 * v1) / (m1 + m2);
      v1 = u1; v2 = u2; W.push(0);
    }
    X1.push(x1); X2.push(x2);
  }
  return { x1: Float64Array.from(X1), x2: Float64Array.from(X2), wall: Uint8Array.from(W), n: X1.length - 1, v1, v2 };
}

export const buildPi: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const d: number = p.digits;
  const h1 = 45;
  const h2 = 55 + d * 22;
  const res = simPi(d, h1, h2, h1 + 120, h1 + 120 + h1 + h2 + 340);
  const N = res.n;
  const intro = 0.28;
  const holdAfter = N <= 5 ? 2.8 : 2.2;
  const requestedDur = typeof p.dur === 'number' && Number.isFinite(p.dur) ? clamp(p.dur, 10, 45) : null;
  const slot =
    requestedDur !== null
      ? clamp((requestedDur - intro - holdAfter) / Math.max(1, N - 1), 0.005, 3.0)
      : N <= 5
        ? 1.85
        : clamp(17 / N, 0.0066, 0.18);
  const tN = intro + (N - 1) * slot;
  const dur = tN + holdAfter;
  const PXS = 170;
  const piStr = ['3', '3.1', '3.14', '3.141'][d];
  const hitVoice: AudioEvent['voice'] = p.voice ?? 'click';
  const sc = scaleFreqs(p.scale ?? 0, 392, 16);
  const audio: AudioEvent[] = [];
  for (let k = 1; k <= N; k++) {
    const t = intro + (k - 1) * slot;
    if (res.wall[k]) audio.push({ t, f: sc[0] * 0.62, voice: hitVoice, v: 0.78, pan: -0.3 });
    else audio.push({ t, f: sc[clamp(Math.floor((k / Math.max(1, N)) * (sc.length - 1)), 0, sc.length - 1)], voice: hitVoice, v: 0.62, pan: 0.2 });
  }
  audio.push({ t: tN + 0.6, f: sc[0], voice: 'celesta', v: 0.78 });
  audio.push({ t: tN + 0.75, f: sc[Math.min(sc.length - 1, 2)], voice: 'celesta', v: 0.78 });
  audio.push({ t: tN + 0.9, f: sc[Math.min(sc.length - 1, 4)], voice: 'celesta', v: 0.78 });
  const mass = fmtInt(Math.pow(100, d));
  const state = (t: number): { k: number; a: number; b: number } => {
    if (t <= 0) return { k: 0, a: res.x1[0], b: res.x2[0] };
    if (t < intro) { const s = t / intro; return { k: 0, a: res.x1[0] + (res.x1[1] - res.x1[0]) * s, b: res.x2[0] + (res.x2[1] - res.x2[0]) * s }; }
    if (t >= tN) { const e = t - tN; return { k: N, a: res.x1[N] + res.v1 * PXS * e, b: res.x2[N] + res.v2 * PXS * e }; }
    const kk = Math.floor((t - intro) / slot) + 1;
    const k = clamp(kk, 1, N - 1);
    const s = clamp((t - (intro + (k - 1) * slot)) / slot, 0, 1);
    return { k, a: res.x1[k] + (res.x1[k + 1] - res.x1[k]) * s, b: res.x2[k] + (res.x2[k + 1] - res.x2[k]) * s };
  };
  const smallCol = theme.accent[2] ?? theme.accent[0];
  const bigCol = theme.accent[1] ?? theme.accent[0];
  const blockTextCol = theme.isLight ? '#ffffff' : '#0f172a';
  return {
    duration: dur,
    audio,
    echo: false,
    draw(ctx, t) {
      const st = state(t);
      const WX = isLand ? 160 : 110;
      const FY = isLand ? 920 : 1050;
      const trackW = isLand ? 1660 : 960;
      const wallH = isLand ? 380 : 330;
      const k = st.k;
      const sinceHit = k >= 1 && t < tN ? (t - (intro + (k - 1) * slot)) : 1;
      const flash = clamp(1 - sinceHit / 0.15, 0, 1);
      const z = isLand
        ? 1 + 0.55 * clamp((t - intro + 0.3) / 1.6, 0, 1)
        : 1 + 0.9 * clamp((t - intro + 0.3) / 1.6, 0, 1);
      ctx.save();
      ctx.translate(WX, FY);
      ctx.scale(z, z);
      ctx.translate(-WX, -FY);
      ctx.fillStyle = theme.ink;
      ctx.fillRect(WX - 24, FY - wallH, 24, wallH);
      if (!theme.isLight && flash > 0 && res.wall[k]) halo(ctx, WX, FY - 120, 140, theme.ink, flash * 0.7);
      ctx.fillStyle = theme.muted;
      ctx.fillRect(WX - 24, FY, trackW, 8);
      const bx = WX + st.b, ax = WX + st.a;
      ctx.fillStyle = smallCol;
      rrect(ctx, ax - h1, FY - 2 * h1, 2 * h1, 2 * h1, 12);
      ctx.fill();
      text(ctx, '1 kg', ax, FY - h1, 28, blockTextCol);
      ctx.fillStyle = bigCol;
      rrect(ctx, bx - h2, FY - 2 * h2, 2 * h2, 2 * h2, 16);
      ctx.fill();
      text(ctx, mass + ' kg', bx, FY - h2, d >= 3 ? 28 : 34, blockTextCol);
      if (!theme.isLight && flash > 0 && !res.wall[k]) halo(ctx, bx - h2, FY - h2, 120, theme.ink, flash * 0.75);
      ctx.restore();

      const show = t >= tN + 0.2;
      if (isLand) {
        const hx = 1140, hy = 165, hw = 680, hh = 340, hcx = hx + hw / 2;
        drawHudCard(ctx, theme, hx, hy, hw, hh, 'ELASTIC COLLISION COUNTER');
        text(ctx, fmtInt(k), hx + 210, hy + 195, k > 999 ? 118 : 148, theme.ink, { weight: 800 });
        text(ctx, 'COLLISIONS', hx + 210, hy + 292, 26, theme.accentInk, { weight: 800 });
        text(ctx, show ? `π ≈ ${piStr}` : `1 kg vs ${mass} kg`, hx + 515, hy + 175, show ? 68 : 34, show ? theme.successInk : theme.ink, {
          alpha: show ? clamp((t - tN - 0.2) / 0.4, 0, 1) : 0.85,
          weight: 800,
        });
        text(ctx, `mass ratio 100^${d}`, hx + 515, hy + 245, 28, theme.subInk, { weight: 600 });
        void hcx;
      } else {
        text(ctx, fmtInt(k), 540, 1260, k > 999 ? 220 : 270, theme.ink);
        text(ctx, 'COLLISIONS', 540, 1410, 50, theme.accentInk);
        text(ctx, show ? `π ≈ ${piStr}` : `1 kg  vs  ${mass} kg`, 540, 1550, show ? 115 : 50, show ? theme.successInk : theme.ink, { alpha: show ? clamp((t - tN - 0.2) / 0.4, 0, 1) : 0.75 });
        if (show) text(ctx, `mass ratio 100^${d} → ${N} collisions`, 540, 1660, 38, theme.subInk, { weight: 600 });
      }
    },
  };
};

