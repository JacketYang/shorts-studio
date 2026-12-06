import type { AudioEvent, Builder, Ctx, Theme } from '../engine/types.ts';
import { PORTRAIT_LAYOUT } from '../engine/types.ts';
import {
  TAU,
  ball,
  clamp,
  drawHudCard,
  easeOut,
  halo,
  hsl,
  lastLE,
  pal,
  ribbonTrail,
  rrect,
  scaleFreqs,
  seriesColor,
  shockwave,
  text,
} from '../engine/util.ts';

/* ==========================================================================
 * 1. Chladni Acoustic Nodal Resonance Plate (Standing-Wave Sand Patterns)
 * ========================================================================== */
export const buildChladni: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';

  const modes: Array<[number, number, number, number]> = Array.isArray(p.modes) && p.modes.length >= 2
    ? p.modes
    : [
        [2, 3, 1, 1],
        [3, 5, 1, -1],
        [4, 7, 1, 1],
        [5, 8, 1, -1],
      ];
  const freqs: number[] = Array.isArray(p.freqs) && p.freqs.length >= modes.length
    ? p.freqs
    : [220, 329.63, 440, 587.33];

  const dur = clamp(Number(p.dur ?? 24), 16, 28);
  const grainCount = clamp(Math.round(Number(p.grains ?? 860)), 500, 1200);
  const voice: AudioEvent['voice'] = p.voice ?? 'celesta';
  const scaleIdx: number = p.scale ?? 2;
  const sc = scaleFreqs(scaleIdx, 261.63, 12);

  const stageTime = dur / modes.length;
  const simFps = 24;
  const totalFrames = Math.ceil(dur * simFps) + 1;

  // Normalized coordinates in [-0.94, 0.94] x [-0.94, 0.94]
  const px = new Float32Array(grainCount);
  const py = new Float32Array(grainCount);
  const vx = new Float32Array(grainCount);
  const vy = new Float32Array(grainCount);
  for (let i = 0; i < grainCount; i++) {
    px[i] = (c.rng() - 0.5) * 1.82;
    py[i] = (c.rng() - 0.5) * 1.82;
  }

  const framesX = new Float32Array(totalFrames * grainCount);
  const framesY = new Float32Array(totalFrames * grainCount);
  const settlePct = new Float32Array(totalFrames);

  let lastStage = -1;
  const audio: AudioEvent[] = [
    { t: 0.06, f: freqs[0] * 0.5, voice: 'pad', d: dur - 0.3, v: 0.38 },
  ];

  for (let f = 0; f < totalFrames; f++) {
    const t = f / simFps;
    const stageIdx = Math.min(modes.length - 1, Math.floor(t / stageTime));
    const localU = (t - stageIdx * stageTime) / stageTime;
    const [n, m, a, b] = modes[stageIdx];
    const kn = Math.PI * n * 0.5;
    const km = Math.PI * m * 0.5;

    if (stageIdx !== lastStage) {
      lastStage = stageIdx;
      const baseF = freqs[stageIdx % freqs.length];
      audio.push({ t: Math.max(0.06, t + 0.02), f: baseF, voice, v: 0.68, pan: -0.22 });
      audio.push({ t: Math.max(0.08, t + 0.06), f: baseF * 1.5, voice, v: 0.52, pan: 0.22 });
      audio.push({ t: Math.max(0.1, t + 0.1), f: sc[(stageIdx * 2) % sc.length] * 2, voice: 'bell', v: 0.34, pan: 0 });
      for (let i = 0; i < grainCount; i++) {
        const ang = c.rng() * TAU;
        const kick = (stageIdx === 0 ? 0.08 : 0.16) * (0.35 + 0.65 * c.rng());
        vx[i] += Math.cos(ang) * kick;
        vy[i] += Math.sin(ang) * kick;
      }
    }

    if (f > 0 && Math.abs(localU - 0.62) < 0.5 / (stageTime * simFps)) {
      audio.push({
        t,
        f: sc[(stageIdx * 3 + 2) % sc.length] * 2,
        voice: 'celesta',
        v: 0.46,
        pan: stageIdx % 2 === 0 ? -0.3 : 0.3,
      });
    }

    let settled = 0;
    const offset = f * grainCount;
    const ampAgitation = localU < 0.22 ? 0.042 : 0.011;
    const pullGain = localU < 0.15 ? 0.026 : 0.044;

    for (let i = 0; i < grainCount; i++) {
      const x = px[i];
      const y = py[i];
      framesX[offset + i] = x;
      framesY[offset + i] = y;

      // Free-edge square Chladni standing-wave potential on u,v in [0, 1]
      // Z(u,v) = a*cos(pi*n*u)*cos(pi*m*v) + b*cos(pi*m*u)*cos(pi*n*v)
      const u = x + 1;
      const v = y + 1;
      const cnu = Math.cos(kn * u);
      const snu = Math.sin(kn * u);
      const cmv = Math.cos(km * v);
      const smv = Math.sin(km * v);
      const cmu = Math.cos(km * u);
      const smu = Math.sin(km * u);
      const cnv = Math.cos(kn * v);
      const snv = Math.sin(kn * v);

      const z = a * cnu * cmv + b * cmu * cnv;
      const absZ = Math.abs(z);
      if (absZ < 0.22) settled++;

      const dzdx = -a * kn * snu * cmv - b * km * smu * cnv;
      const dzdy = -a * km * cnu * smv - b * kn * cmu * snv;
      let gx = 2 * z * dzdx;
      let gy = 2 * z * dzdy;
      const gMag = Math.hypot(gx, gy);
      if (gMag > 1e-4) {
        const force = clamp(absZ * pullGain, 0, 0.042);
        gx = (gx / gMag) * force;
        gy = (gy / gMag) * force;
      }

      const jitterX = (c.rng() - 0.5) * ampAgitation * (0.12 + absZ);
      const jitterY = (c.rng() - 0.5) * ampAgitation * (0.12 + absZ);

      vx[i] = clamp(vx[i] * 0.64 - gx + jitterX, -0.055, 0.055);
      vy[i] = clamp(vy[i] * 0.64 - gy + jitterY, -0.055, 0.055);

      px[i] += vx[i];
      py[i] += vy[i];
      if (px[i] < -0.94) { px[i] = -0.94; vx[i] = Math.abs(vx[i]) * 0.65; }
      else if (px[i] > 0.94) { px[i] = 0.94; vx[i] = -Math.abs(vx[i]) * 0.65; }
      if (py[i] < -0.94) { py[i] = -0.94; vy[i] = Math.abs(vy[i]) * 0.65; }
      else if (py[i] > 0.94) { py[i] = 0.94; vy[i] = -Math.abs(vy[i]) * 0.65; }
    }
    settlePct[f] = settled / grainCount;
  }

  const plateSize = isLand ? 700 : 880;
  const plateCX = isLand ? 580 : 540;
  const plateCY = isLand ? 560 : 860;
  const half = plateSize / 2;

  return {
    duration: dur,
    audio,
    echo: true,
    draw(ctx, t) {
      const fExact = clamp(t * simFps, 0, totalFrames - 1);
      const f0 = Math.floor(fExact);
      const f1 = Math.min(totalFrames - 1, f0 + 1);
      const frac = fExact - f0;
      const stageIdx = Math.min(modes.length - 1, Math.floor(t / stageTime));
      const localT = t - stageIdx * stageTime;
      const [n, m] = modes[stageIdx];
      const hz = freqs[stageIdx % freqs.length];
      const lockFrac = settlePct[f0] + (settlePct[f1] - settlePct[f0]) * frac;

      // Plate Frame
      ctx.save();
      ctx.fillStyle = theme.isLight ? 'rgba(26,25,23,0.92)' : 'rgba(6,10,20,0.9)';
      rrect(ctx, plateCX - half, plateCY - half, plateSize, plateSize, 24);
      ctx.fill();
      ctx.strokeStyle = lockFrac > 0.68 ? theme.successInk : theme.muted;
      ctx.lineWidth = lockFrac > 0.68 ? 4 : 3;
      ctx.stroke();

      // Subtle standing wave ghost contour lines on the plate
      ctx.strokeStyle = theme.accentInk;
      ctx.globalAlpha = 0.1 + 0.06 * Math.sin(t * 4);
      ctx.lineWidth = 1.5;
      for (let r = 1; r <= 3; r++) {
        ctx.beginPath();
        ctx.arc(plateCX, plateCY, (half * r) / 3.4, 0, TAU);
        ctx.stroke();
      }
      ctx.restore();

      // Mode transition shockwave
      if (localT < 0.75) {
        shockwave(ctx, plateCX, plateCY, localT / 0.75, half * 0.96, theme.accentInk, 4);
      }

      // Draw interpolated acoustic grains in 2 batched fill passes for silky 60fps
      const off0 = f0 * grainCount;
      const off1 = f1 * grainCount;
      const span = half - 20;
      const grainCol = theme.isLight ? '#FDE68A' : theme.accentInk;
      const hotCol = theme.accent[1] ?? '#38BDF8';
      ctx.save();
      ctx.fillStyle = grainCol;
      ctx.globalAlpha = 0.88;
      for (let i = 0; i < grainCount; i++) {
        if (i % 6 === 0) continue;
        const xNorm = framesX[off0 + i] + (framesX[off1 + i] - framesX[off0 + i]) * frac;
        const yNorm = framesY[off0 + i] + (framesY[off1 + i] - framesY[off0 + i]) * frac;
        const gx = plateCX + xNorm * span;
        const gy = plateCY + yNorm * span;
        ctx.fillRect(gx - 2.2, gy - 2.2, 4.4, 4.4);
      }
      ctx.fillStyle = hotCol;
      ctx.globalAlpha = 0.96;
      for (let i = 0; i < grainCount; i += 6) {
        const xNorm = framesX[off0 + i] + (framesX[off1 + i] - framesX[off0 + i]) * frac;
        const yNorm = framesY[off0 + i] + (framesY[off1 + i] - framesY[off0 + i]) * frac;
        const gx = plateCX + xNorm * span;
        const gy = plateCY + yNorm * span;
        ctx.fillRect(gx - 2.9, gy - 2.9, 5.8, 5.8);
      }
      ctx.restore();

      // Center resonance transducer pin
      ball(ctx, plateCX, plateCY, isLand ? 10 : 12, theme.accent[0], 1.8, false);

      if (isLand) {
        const hx = 1090, hy = 205, hw = 740, hh = 710, hcx = hx + hw / 2;
        drawHudCard(ctx, theme, hx, hy, hw, hh, 'CHLADNI ACOUSTIC PLATE');
        text(ctx, `${Math.round(hz)} Hz`, hcx, hy + 165, 118, theme.ink, { weight: 800 });
        text(
          ctx,
          `EIGENMODE (n=${n}, m=${m}) · STAGE ${stageIdx + 1}/${modes.length}`,
          hcx,
          hy + 258,
          28,
          theme.accentInk,
          { weight: 800 }
        );

        // Live resonant waveform preview
        ctx.save();
        ctx.strokeStyle = theme.accentInk;
        ctx.lineWidth = 4;
        ctx.beginPath();
        const wx0 = hx + 72, ww = hw - 144, wy0 = hy + 385;
        for (let k = 0; k <= 80; k++) {
          const u = k / 80;
          const amp = (0.3 + 0.7 * lockFrac) * 58;
          const y = wy0 + Math.sin(u * Math.PI * (n + m) + t * 10) * Math.sin(u * Math.PI) * amp;
          if (k === 0) ctx.moveTo(wx0 + u * ww, y);
          else ctx.lineTo(wx0 + u * ww, y);
        }
        ctx.stroke();
        ctx.restore();

        text(ctx, `NODAL LOCK · ${Math.round(lockFrac * 100)}% SETTLED`, hcx, hy + 498, 24, theme.subInk, { weight: 700 });
        ctx.fillStyle = theme.muted;
        rrect(ctx, hx + 72, hy + 530, hw - 144, 22, 11);
        ctx.fill();
        ctx.fillStyle = lockFrac > 0.7 ? theme.successInk : theme.accentInk;
        rrect(ctx, hx + 72, hy + 530, Math.max(16, (hw - 144) * lockFrac), 22, 11);
        ctx.fill();

        text(ctx, `${grainCount} sand grains · standing-wave interference`, hcx, hy + 628, 26, theme.subInk, { weight: 600 });
      } else {
        text(ctx, `${Math.round(hz)} Hz  ·  MODE (${n}, ${m})`, 540, 1440, 72, theme.ink, { weight: 800 });
        text(
          ctx,
          lockFrac > 0.7 ? `✓ NODAL LOCK (${Math.round(lockFrac * 100)}%)` : `Resonating Stage ${stageIdx + 1}/${modes.length}`,
          540,
          1555,
          42,
          lockFrac > 0.7 ? theme.successInk : theme.accentInk,
          { weight: 800 }
        );
        text(ctx, `${grainCount} acoustic sand grains`, 540, 1650, 34, theme.subInk, { weight: 600 });
      }
    },
  };
};

/* ==========================================================================
 * 2. N-Body / 3-Body Gravitational Dance & Slingshots (Velocity-Verlet)
 * ========================================================================== */
type GravityPreset = 'figure8' | 'lagrange' | 'slingshot' | 'pythagorean';

export const buildGravity: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';

  const preset: GravityPreset = (['figure8', 'lagrange', 'slingshot', 'pythagorean'].includes(p.preset)
    ? p.preset
    : 'figure8') as GravityPreset;
  const dur = clamp(Number(p.dur ?? 24), 18, 28);
  const voice: AudioEvent['voice'] = p.voice ?? 'rhodes';
  const sc = scaleFreqs(p.scale ?? 1, 220, 14);

  const N = preset === 'lagrange' ? 4 : 3;
  const mass = new Float64Array(N);
  const x = new Float64Array(N);
  const y = new Float64Array(N);
  const vx = new Float64Array(N);
  const vy = new Float64Array(N);

  let speedMul = 1.6;
  let soft2 = 0.015;
  let worldScale = 1.35;

  if (preset === 'figure8') {
    // Chenciner & Montgomery Figure-8 Three-Body Choreography
    mass.set([1, 1, 1]);
    x[0] = 0.97000436; y[0] = -0.24308753;
    x[1] = -x[0]; y[1] = -y[0];
    x[2] = 0; y[2] = 0;
    vx[2] = -0.93240737; vy[2] = -0.86473146;
    vx[0] = -vx[2] * 0.5; vy[0] = -vy[2] * 0.5;
    vx[1] = vx[0]; vy[1] = vy[0];
    speedMul = 0.95;
    soft2 = 0.002;
    worldScale = 1.25;
  } else if (preset === 'lagrange') {
    // 3 equal outer co-orbital stars + 1 central light orbiter
    mass.set([0.85, 0.85, 0.85, 0.12]);
    const R = 1.05;
    const vOrb = Math.sqrt((0.85 / Math.sqrt(3) + 0.12) / R) * 0.96;
    for (let i = 0; i < 3; i++) {
      const a = (i * TAU) / 3;
      x[i] = R * Math.cos(a);
      y[i] = R * Math.sin(a);
      vx[i] = -vOrb * Math.sin(a);
      vy[i] = vOrb * Math.cos(a);
    }
    x[3] = 0.18; y[3] = 0;
    vx[3] = 0; vy[3] = 1.15;
    speedMul = 0.88;
    soft2 = 0.02;
    worldScale = 1.45;
  } else if (preset === 'slingshot') {
    // Binary system + close-encounter comet/planet
    mass.set([1.25, 1.25, 0.25]);
    x[0] = -0.58; y[0] = 0; vx[0] = 0; vy[0] = -0.74;
    x[1] = 0.58; y[1] = 0; vx[1] = 0; vy[1] = 0.74;
    x[2] = 0.05; y[2] = 1.45; vx[2] = 0.92; vy[2] = -0.25;
    speedMul = 0.95;
    soft2 = 0.035;
    worldScale = 1.85;
  } else {
    // Softened Pythagorean 3-body dance
    mass.set([1.15, 0.95, 0.78]);
    x[0] = 0.65; y[0] = -0.55; vx[0] = 0.12; vy[0] = 0.35;
    x[1] = -0.82; y[1] = -0.35; vx[1] = 0.22; vy[1] = -0.45;
    x[2] = 0.12; y[2] = 0.88; vx[2] = -0.38; vy[2] = 0.1;
    speedMul = 0.85;
    soft2 = 0.04;
    worldScale = 1.7;
  }

  // Zero momentum drift
  let pxSum = 0, pySum = 0, mSum = 0;
  for (let i = 0; i < N; i++) { pxSum += mass[i] * vx[i]; pySum += mass[i] * vy[i]; mSum += mass[i]; }
  for (let i = 0; i < N; i++) { vx[i] -= pxSum / mSum; vy[i] -= pySum / mSum; }

  const fps = 60;
  const substeps = 12;
  const dt = (1 / (fps * substeps)) * speedMul;
  const totalFrames = Math.ceil(dur * fps) + 1;
  const posFrames = new Float32Array(totalFrames * N * 2);
  const speedNorm = new Float32Array(totalFrames);
  const minDistArr = new Float32Array(totalFrames);
  const slingshotPulses: Array<{ t: number; x: number; y: number; body: number }> = [];

  const ax = new Float64Array(N);
  const ay = new Float64Array(N);
  const computeAcc = () => {
    ax.fill(0);
    ay.fill(0);
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const dx = x[j] - x[i];
        const dy = y[j] - y[i];
        const r2 = dx * dx + dy * dy + soft2;
        const invR3 = 1 / (r2 * Math.sqrt(r2));
        ax[i] += mass[j] * dx * invR3;
        ay[i] += mass[j] * dy * invR3;
        ax[j] -= mass[i] * dx * invR3;
        ay[j] -= mass[i] * dy * invR3;
      }
      // Gentle asymptotic boundary tether if chaotic body drifts past outer halo
      const r2Cen = x[i] * x[i] + y[i] * y[i];
      if (r2Cen > 3.2) {
        ax[i] -= x[i] * 0.16;
        ay[i] -= y[i] * 0.16;
      }
    }
  };

  computeAcc();
  const audio: AudioEvent[] = [
    { t: 0.06, f: sc[0], voice, v: 0.56, pan: -0.2 },
    { t: 0.08, f: 110, voice: 'pad', d: dur - 0.3, v: 0.38 },
  ];
  let prevD = 999;
  let prevPrevD = 999;
  let lastChimeT = -1;
  let noteCycle = 0;

  for (let f = 0; f < totalFrames; f++) {
    const t = f / fps;
    const off = f * N * 2;
    let totalSpd = 0;
    let minD = 999;
    let minBody = 0;
    let midX = 0, midY = 0;

    for (let i = 0; i < N; i++) {
      posFrames[off + i * 2] = x[i];
      posFrames[off + i * 2 + 1] = y[i];
      totalSpd += Math.hypot(vx[i], vy[i]);
      for (let j = i + 1; j < N; j++) {
        const d = Math.hypot(x[j] - x[i], y[j] - y[i]);
        if (d < minD) {
          minD = d;
          minBody = i;
          midX = (x[i] + x[j]) * 0.5;
          midY = (y[i] + y[j]) * 0.5;
        }
      }
    }
    speedNorm[f] = clamp(totalSpd / (N * 2.2), 0, 1);
    minDistArr[f] = minD;

    // Detect close-encounter periapsis local minimum -> trigger chime + slingshot shockwave
    if (f > 4 && prevD < prevPrevD && prevD <= minD && t - lastChimeT >= 0.42) {
      const pitchIdx = clamp(Math.round((1 - clamp(prevD / 1.4, 0, 1)) * (sc.length - 1)), 0, sc.length - 1);
      audio.push({
        t: Math.max(0.1, t),
        f: sc[(pitchIdx + (noteCycle % 3)) % sc.length],
        voice,
        v: 0.62,
        pan: clamp(midX / worldScale, -0.75, 0.75),
      });
      if (prevD < 0.55) {
        audio.push({ t: Math.max(0.12, t + 0.04), f: sc[Math.min(sc.length - 1, pitchIdx + 3)], voice: 'celesta', v: 0.44, pan: clamp(midX / worldScale, -0.75, 0.75) });
      }
      slingshotPulses.push({ t, x: midX, y: midY, body: minBody });
      lastChimeT = t;
      noteCycle++;
    } else if (t - lastChimeT >= 1.35) {
      // Regular harmonic orbital pulse so track stays melodic even on smooth circular phases
      audio.push({
        t: Math.max(0.1, t),
        f: sc[noteCycle % sc.length],
        voice,
        v: 0.38,
        pan: clamp(x[noteCycle % N] / worldScale, -0.65, 0.65),
      });
      lastChimeT = t;
      noteCycle++;
    }
    prevPrevD = prevD;
    prevD = minD;

    // Velocity Verlet substeps
    for (let s = 0; s < substeps; s++) {
      for (let i = 0; i < N; i++) {
        vx[i] += 0.5 * dt * ax[i];
        vy[i] += 0.5 * dt * ay[i];
        x[i] += dt * vx[i];
        y[i] += dt * vy[i];
      }
      computeAcc();
      for (let i = 0; i < N; i++) {
        vx[i] += 0.5 * dt * ax[i];
        vy[i] += 0.5 * dt * ay[i];
      }
    }
  }

  const cx = isLand ? 580 : 540;
  const cy = isLand ? 560 : 870;
  const pxScale = (isLand ? 375 : 445) / worldScale;
  const toScreen = (wx: number, wy: number): [number, number] => [
    clamp(cx + wx * pxScale, cx - (isLand ? 460 : 480), cx + (isLand ? 460 : 480)),
    clamp(cy + wy * pxScale, cy - (isLand ? 390 : 480), cy + (isLand ? 390 : 480)),
  ];

  const PRESET_LABELS: Record<GravityPreset, string> = {
    figure8: 'FIGURE-8 CHOREOGRAPHY',
    lagrange: 'LAGRANGE 4-BODY LOCK',
    slingshot: 'BINARY GRAVITY SLINGSHOT',
    pythagorean: 'PYTHAGOREAN 3-BODY CHAOS',
  };

  return {
    duration: dur,
    audio,
    echo: true,
    draw(ctx, t) {
      const fi = clamp(Math.floor(t * fps), 0, totalFrames - 1);

      // Orbital containment gravity contours
      ctx.save();
      ctx.strokeStyle = theme.muted;
      ctx.lineWidth = 1.5;
      for (const frac of [0.35, 0.68, 1.0]) {
        ctx.beginPath();
        ctx.arc(cx, cy, (isLand ? 370 : 430) * frac, 0, TAU);
        ctx.stroke();
      }
      ctx.restore();

      // Slingshot shockwaves
      for (let pi = slingshotPulses.length - 1; pi >= 0; pi--) {
        const pulse = slingshotPulses[pi];
        const age = t - pulse.t;
        if (age < 0 || age > 0.75) continue;
        const [sx, sy] = toScreen(pulse.x, pulse.y);
        shockwave(ctx, sx, sy, age / 0.75, isLand ? 120 : 145, pal(theme, pulse.body), 3.8);
      }

      // Tapered orbital ribbons (last 110 frames)
      const trailLen = 110;
      const startF = Math.max(0, fi - trailLen);
      for (let i = 0; i < N; i++) {
        const col = seriesColor(theme, i, N, true);
        const pts: Array<[number, number]> = [];
        for (let f = startF; f <= fi; f += 2) {
          const off = f * N * 2;
          pts.push(toScreen(posFrames[off + i * 2], posFrames[off + i * 2 + 1]));
        }
        const curOff = fi * N * 2;
        const [bx, by] = toScreen(posFrames[curOff + i * 2], posFrames[curOff + i * 2 + 1]);
        pts.push([bx, by]);
        ribbonTrail(ctx, pts, isLand ? 11 : 13, col, theme.isLight);
        const r = clamp(12 + mass[i] * 8, 11, isLand ? 24 : 26);
        ball(ctx, bx, by, r, col, 2.0, theme.isLight);
      }

      const minSep = minDistArr[fi];
      const spd = speedNorm[fi];

      if (isLand) {
        const hx = 1090, hy = 205, hw = 740, hh = 710, hcx = hx + hw / 2;
        drawHudCard(ctx, theme, hx, hy, hw, hh, PRESET_LABELS[preset]);
        text(ctx, `${N} BODIES`, hcx, hy + 150, 74, theme.ink, { weight: 800 });
        text(ctx, `SYMPLECTIC VERLET · ${t.toFixed(1)}s`, hcx, hy + 218, 26, theme.accentInk, { weight: 800 });

        // Closest approach & orbital velocity telemetry
        text(ctx, `CLOSEST SEPARATION`, hx + 54, hy + 305, 22, theme.subInk, { align: 'left', weight: 700 });
        text(ctx, `${minSep.toFixed(2)} AU`, hx + hw - 54, hy + 305, 28, minSep < 0.55 ? theme.successInk : theme.ink, { align: 'right', weight: 800 });
        ctx.fillStyle = theme.muted;
        rrect(ctx, hx + 54, hy + 332, hw - 108, 18, 9);
        ctx.fill();
        ctx.fillStyle = minSep < 0.55 ? theme.successInk : theme.accentInk;
        rrect(ctx, hx + 54, hy + 332, Math.max(16, (hw - 108) * clamp(1 - minSep / 2.2, 0.08, 1)), 18, 9);
        ctx.fill();

        text(ctx, `KINETIC SLINGSHOT SPEED`, hx + 54, hy + 425, 22, theme.subInk, { align: 'left', weight: 700 });
        text(ctx, `${Math.round(spd * 100)}%`, hx + hw - 54, hy + 425, 28, theme.ink, { align: 'right', weight: 800 });
        ctx.fillStyle = theme.muted;
        rrect(ctx, hx + 54, hy + 452, hw - 108, 18, 9);
        ctx.fill();
        ctx.fillStyle = theme.accent[1] ?? theme.accentInk;
        rrect(ctx, hx + 54, hy + 452, Math.max(16, (hw - 108) * spd), 18, 9);
        ctx.fill();

        text(ctx, `Periapsis bursts: ${slingshotPulses.filter((s) => s.t <= t).length}`, hcx, hy + 565, 30, theme.ink, { weight: 700 });
        text(ctx, `F = G·m₁·m₂ / r² · zero external damping`, hcx, hy + 630, 24, theme.subInk, { weight: 600 });
      } else {
        text(ctx, PRESET_LABELS[preset], 540, 1435, 52, theme.ink, { weight: 800 });
        text(
          ctx,
          minSep < 0.55 ? `⚡ SLINGSHOT PASS · ${minSep.toFixed(2)} AU` : `${N} coupled bodies · ${t.toFixed(1)} s`,
          540,
          1530,
          40,
          minSep < 0.55 ? theme.successInk : theme.accentInk,
          { weight: 800 }
        );
        text(ctx, `Close approaches: ${slingshotPulses.filter((s) => s.t <= t).length}`, 540, 1620, 34, theme.subInk, { weight: 600 });
      }
    },
  };
};

/* ==========================================================================
 * 3. Euclidean Polyrhythm Mandala & Phase-Lock Polygon Resonator
 * ========================================================================== */
export const buildPolyrhythm: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';

  const ratios: number[] = Array.isArray(p.ratios) && p.ratios.length >= 3
    ? p.ratios
    : [3, 4, 5, 6, 7, 8];
  const T = clamp(Number(p.dur ?? p.T ?? 22), 10, 45);
  const dur = T + 1.4;
  const N = ratios.length;
  const voice: AudioEvent['voice'] = p.voice ?? 'marimba';
  const sc = scaleFreqs(p.scale ?? 0, 261.63, N + 4);

  const audio: AudioEvent[] = [
    { t: 0.06, f: 130.81, voice: 'pad', d: dur - 0.3, v: 0.34 },
  ];
  const hitTimes: number[][] = [];

  for (let i = 0; i < N; i++) {
    const rev = ratios[i];
    const times: number[] = [];
    for (let k = 0; k <= rev; k++) {
      const t = (k * T) / rev;
      if (t > dur - 0.4) break;
      const fireT = Math.max(0.05, t + 0.05);
      times.push(fireT);
      audio.push({
        t: fireT,
        f: sc[i],
        voice,
        v: k === 0 || k === rev ? 0.52 : 0.42,
        pan: (i / Math.max(1, N - 1) - 0.5) * 1.1,
      });
    }
    hitTimes.push(times);
  }
  // Full chord blossom at exact unison lock T
  audio.push({ t: T + 0.05, f: sc[0], voice: 'celesta', v: 0.5, pan: -0.3 });
  audio.push({ t: T + 0.07, f: sc[Math.min(N - 1, 2)], voice: 'celesta', v: 0.48, pan: 0 });
  audio.push({ t: T + 0.09, f: sc[Math.min(N - 1, 4)], voice: 'bell', v: 0.45, pan: 0.3 });

  const CX = isLand ? 590 : 540;
  const CY = isLand ? 560 : 870;
  const rInner = isLand ? 86 : 108;
  const rOuter = isLand ? 355 : 430;
  const radiusOf = (i: number) => rInner + ((i / Math.max(1, N - 1)) * (rOuter - rInner));
  const angOf = (i: number, t: number) => -Math.PI / 2 + (TAU * ratios[i] * clamp(t, 0, dur)) / T;

  return {
    duration: dur,
    audio,
    echo: true,
    draw(ctx, t) {
      const unisonFlash = clamp(1 - Math.abs(t - T) / 0.75, 0, 1);

      // Draw polygon spokes connecting adjacent rings + concentric rings
      ctx.save();
      for (let i = 0; i < N; i++) {
        const rad = radiusOf(i);
        const col = seriesColor(theme, i, N, true);
        const sideCount = clamp(ratios[i], 3, 12);

        // Inscribed polygon frame showing beat geometry
        ctx.strokeStyle = col;
        ctx.globalAlpha = theme.isLight ? 0.16 : 0.2;
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let s = 0; s <= sideCount; s++) {
          const a = -Math.PI / 2 + (s / sideCount) * TAU;
          const px = CX + rad * Math.cos(a);
          const py = CY + rad * Math.sin(a);
          if (s === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();

        // Outer circular track
        ctx.globalAlpha = 0.22;
        ctx.strokeStyle = theme.muted;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(CX, CY, rad, 0, TAU);
        ctx.stroke();
      }
      ctx.restore();

      // Strike gate ray at 12 o'clock
      ctx.save();
      ctx.strokeStyle = unisonFlash > 0.3 ? theme.successInk : theme.ink;
      ctx.globalAlpha = 0.35 + 0.6 * unisonFlash;
      ctx.lineWidth = 4 + 4 * unisonFlash;
      ctx.beginPath();
      ctx.moveTo(CX, CY);
      ctx.lineTo(CX, CY - rOuter - 28);
      ctx.stroke();
      ctx.restore();

      // Connect orbiting nodes into a shifting harmonic web
      ctx.save();
      ctx.strokeStyle = unisonFlash > 0.3 ? theme.successInk : theme.accentInk;
      ctx.globalAlpha = 0.45 + 0.4 * unisonFlash;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const a = angOf(i, t);
        const rad = radiusOf(i);
        const x = CX + rad * Math.cos(a);
        const y = CY + rad * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();

      // Nodes + shockwaves + trails
      for (let i = 0; i < N; i++) {
        const col = seriesColor(theme, i, N, true);
        const rad = radiusOf(i);
        const a = angOf(i, t);
        const x = CX + rad * Math.cos(a);
        const y = CY + rad * Math.sin(a);

        // Arc trail
        const trailLen = 0.62;
        ctx.save();
        ctx.strokeStyle = col;
        ctx.lineWidth = isLand ? 6 : 7;
        ctx.lineCap = 'round';
        ctx.globalAlpha = 0.42;
        ctx.beginPath();
        ctx.arc(CX, CY, rad, a - trailLen, a);
        ctx.stroke();
        ctx.restore();

        // Hit shockwave at top gate
        const ht = hitTimes[i];
        const hk = lastLE(ht, t);
        const dt = hk >= 0 ? t - ht[hk] : 99;
        const fl = dt >= 0 && dt < 0.32 ? 1 - dt / 0.32 : 0;
        if (fl > 0.05) {
          shockwave(ctx, CX, CY - rad, 1 - fl, isLand ? 56 : 68, col, 3.2);
        }
        ball(ctx, x, y, (isLand ? 12 : 14) + fl * 5, col, 1.8 + fl * 0.6, theme.isLight);
      }

      if (unisonFlash > 0.2) {
        shockwave(ctx, CX, CY, 1 - unisonFlash, rOuter + 95, theme.successInk, 5.5);
      }

      const rem = Math.max(0, T - t);
      if (isLand) {
        const hx = 1090, hy = 205, hw = 740, hh = 710, hcx = hx + hw / 2;
        drawHudCard(ctx, theme, hx, hy, hw, hh, 'EUCLIDEAN POLYRHYTHM');
        text(ctx, ratios.join(' : '), hcx, hy + 150, 74, theme.ink, { weight: 800 });
        text(
          ctx,
          unisonFlash > 0.3 ? '✓ FULL UNISON LOCK!' : `SYNC COUNTDOWN · ${rem.toFixed(1)}s`,
          hcx,
          hy + 225,
          30,
          unisonFlash > 0.3 ? theme.successInk : theme.accentInk,
          { weight: 800 }
        );

        // Beat cycle meter rows per ring
        const rowH = Math.min(46, 320 / N);
        for (let i = 0; i < N; i++) {
          const ry = hy + 295 + i * (rowH + 8);
          const col = seriesColor(theme, i, N, true);
          const phase = ((ratios[i] * Math.min(t, T)) / T) % 1;
          text(ctx, `×${ratios[i]}`, hx + 64, ry + rowH / 2, 24, col, { align: 'left', weight: 800 });
          ctx.fillStyle = theme.muted;
          rrect(ctx, hx + 135, ry + 8, hw - 205, rowH - 16, 8);
          ctx.fill();
          ctx.fillStyle = col;
          rrect(ctx, hx + 135, ry + 8, Math.max(12, (hw - 205) * (unisonFlash > 0.3 ? 1 : phase)), rowH - 16, 8);
          ctx.fill();
        }
        text(ctx, `Voice: ${voice.toUpperCase()} · Period ${T}s`, hcx, hy + 655, 24, theme.subInk, { weight: 600 });
      } else {
        text(ctx, ratios.join(' : '), 540, 1445, 76, theme.ink, { weight: 800 });
        text(
          ctx,
          unisonFlash > 0.3 ? '✓ ALL RINGS ALIGNED!' : `${N} polyrhythms · lock in ${rem.toFixed(1)}s`,
          540,
          1555,
          44,
          unisonFlash > 0.3 ? theme.successInk : theme.accentInk,
          { weight: 800 }
        );
        text(ctx, `${voice.toUpperCase()} polyrhythm mandala`, 540, 1645, 34, theme.subInk, { weight: 600 });
      }
    },
  };
};

/* ==========================================================================
 * 4. 3D Projected Torus Knot & Harmonic Manifold (Perspective + Depth Sort)
 * ========================================================================== */
export const buildTorus3d: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';

  const pq: [number, number] = Array.isArray(p.pq) ? [p.pq[0], p.pq[1]] : [Number(p.p ?? 3), Number(p.q ?? 5)];
  const pk = pq[0];
  const qk = pq[1];
  const dur = clamp(Number(p.dur ?? 23), 18, 27);
  const voice: AudioEvent['voice'] = p.voice ?? 'celesta';
  const sc = scaleFreqs(p.scale ?? 2, 261.63, 14);
  const strandCount = clamp(Math.round(Number(p.beads ?? 6)), 3, 10);

  const M = 180;
  const R = 1.65;
  const rTube = 0.68;

  // Precompute 3D torus knot coordinates
  const kx = new Float32Array(M + 1);
  const ky = new Float32Array(M + 1);
  const kz = new Float32Array(M + 1);
  for (let i = 0; i <= M; i++) {
    const phi = (i / M) * TAU;
    const rad = R + rTube * Math.cos(qk * phi);
    kx[i] = rad * Math.cos(pk * phi);
    ky[i] = rad * Math.sin(pk * phi);
    kz[i] = rTube * Math.sin(qk * phi);
  }

  // Generate harmonic arpeggio audio synced to 3D bead crossings
  const audio: AudioEvent[] = [
    { t: 0.06, f: 130.81, voice: 'pad', d: dur - 0.3, v: 0.4 },
    { t: 0.06, f: sc[0], voice, v: 0.56, pan: -0.2 },
  ];
  const stepNote = clamp(24 / (pk * qk * 3), 0.16, 0.38);
  let stepIdx = 0;
  for (let t = 0.22; t < dur - 0.5; t += stepNote) {
    const deg = (stepIdx * 3) % (pk + qk + 4);
    const phi = (t / dur) * TAU * 2;
    audio.push({
      t,
      f: sc[(stepIdx + Math.floor(deg / 2)) % sc.length],
      voice,
      v: stepIdx % pk === 0 ? 0.58 : 0.4,
      pan: clamp(Math.sin(phi) * 0.72, -0.75, 0.75),
    });
    stepIdx++;
  }

  const CX = isLand ? 580 : 540;
  const CY = isLand ? 560 : 865;
  const baseScale = isLand ? 148 : 158;
  const camDist = 6.2;

  return {
    duration: dur,
    audio,
    echo: true,
    draw(ctx, t) {
      const u = clamp(t / dur, 0, 1);
      const revealFrac = clamp(0.18 + u * 0.92, 0.18, 1);
      const drawSegs = Math.floor(revealFrac * M);

      const rotY = t * 0.48;
      const rotX = 0.55 + 0.34 * Math.sin(t * 0.35);
      const cy = Math.cos(rotY), sy = Math.sin(rotY);
      const cxr = Math.cos(rotX), sxr = Math.sin(rotX);

      const project = (vx: number, vy: number, vz: number): [number, number, number] => {
        const x1 = vx * cy + vz * sy;
        const z1 = -vx * sy + vz * cy;
        const y2 = vy * cxr - z1 * sxr;
        const z2 = vy * sxr + z1 * cxr;
        const persp = camDist / Math.max(1.5, camDist - z2);
        return [CX + x1 * baseScale * persp, CY + y2 * baseScale * persp, z2];
      };

      // Project & depth-sort curve segments so foreground cleanly overlaps background
      interface Seg { x0: number; y0: number; x1: number; y1: number; z: number; idx: number }
      const segs: Seg[] = [];
      let prev = project(kx[0], ky[0], kz[0]);
      for (let i = 1; i <= drawSegs; i++) {
        const cur = project(kx[i], ky[i], kz[i]);
        segs.push({
          x0: prev[0],
          y0: prev[1],
          x1: cur[0],
          y1: cur[1],
          z: (prev[2] + cur[2]) * 0.5,
          idx: i,
        });
        prev = cur;
      }
      segs.sort((a, b) => a.z - b.z);

      ctx.save();
      ctx.lineCap = 'round';
      for (const s of segs) {
        const depthNorm = clamp((s.z + 2.4) / 4.8, 0, 1);
        const col = theme.style === 'paper' || theme.style === 'bauhaus'
          ? pal(theme, Math.floor((s.idx / M) * theme.accent.length))
          : hsl((s.idx / M) * 320 + t * 24, theme.isLight ? 74 : 88, theme.isLight ? 42 : 52 + depthNorm * 20);
        ctx.globalAlpha = 0.25 + 0.72 * depthNorm;
        ctx.strokeStyle = col;
        ctx.lineWidth = (isLand ? 5 : 6) + depthNorm * (isLand ? 11 : 13);
        ctx.beginPath();
        ctx.moveTo(s.x0, s.y0);
        ctx.lineTo(s.x1, s.y1);
        ctx.stroke();
      }
      ctx.restore();

      // Orbiting harmonic beads sorted back-to-front
      const beads: Array<{ bx: number; by: number; bz: number; i: number }> = [];
      for (let bi = 0; bi < strandCount; bi++) {
        const phase = ((t * 0.22 + bi / strandCount) % 1) * M;
        const idx0 = Math.floor(phase) % M;
        const idx1 = (idx0 + 1) % M;
        const frac = phase - Math.floor(phase);
        const vx = kx[idx0] + (kx[idx1] - kx[idx0]) * frac;
        const vy = ky[idx0] + (ky[idx1] - ky[idx0]) * frac;
        const vz = kz[idx0] + (kz[idx1] - kz[idx0]) * frac;
        const [bx, by, bz] = project(vx, vy, vz);
        beads.push({ bx, by, bz, i: bi });
      }
      beads.sort((a, b) => a.bz - b.bz);

      for (const b of beads) {
        const depthNorm = clamp((b.bz + 2.4) / 4.8, 0, 1);
        const r = (isLand ? 11 : 13) + depthNorm * 9;
        const col = seriesColor(theme, b.i, strandCount, true);
        if (!theme.isLight && depthNorm > 0.55) {
          halo(ctx, b.bx, b.by, r * 2.2, col, 0.32 * depthNorm);
        }
        ball(ctx, b.bx, b.by, r, col, 1.4 + depthNorm, theme.isLight);
      }

      if (isLand) {
        const hx = 1090, hy = 205, hw = 740, hh = 710, hcx = hx + hw / 2;
        drawHudCard(ctx, theme, hx, hy, hw, hh, '3D TORUS KNOT MANIFOLD');
        text(ctx, `(${pk}, ${qk})`, hcx, hy + 165, 118, theme.ink, { weight: 800 });
        text(ctx, `WINDING RATIO · ${pk} LONGITUDE × ${qk} MERIDIAN`, hcx, hy + 258, 25, theme.accentInk, { weight: 800 });

        text(ctx, `ROTATION AXIS TELEMETRY`, hx + 54, hy + 345, 22, theme.subInk, { align: 'left', weight: 700 });
        const az = Math.round(((rotY % TAU) * 180) / Math.PI);
        const el = Math.round((rotX * 180) / Math.PI);
        text(ctx, `Yaw ${az}°  ·  Pitch ${el}°`, hx + hw - 54, hy + 345, 26, theme.ink, { align: 'right', weight: 800 });

        ctx.fillStyle = theme.muted;
        rrect(ctx, hx + 54, hy + 382, hw - 108, 18, 9);
        ctx.fill();
        ctx.fillStyle = revealFrac >= 1 ? theme.successInk : theme.accentInk;
        rrect(ctx, hx + 54, hy + 382, Math.max(16, (hw - 108) * revealFrac), 18, 9);
        ctx.fill();

        text(ctx, `x(φ) = (R + r·cos(${qk}φ))·cos(${pk}φ)`, hcx, hy + 492, 27, theme.ink, { weight: 700 });
        text(ctx, `y(φ) = (R + r·cos(${qk}φ))·sin(${pk}φ)  ·  z(φ) = r·sin(${qk}φ)`, hcx, hy + 542, 24, theme.subInk, { weight: 600 });
        text(ctx, `${strandCount} glowing phase beads · ${voice.toUpperCase()}`, hcx, hy + 628, 26, theme.accentInk, { weight: 700 });
      } else {
        text(ctx, `(${pk}, ${qk}) TORUS KNOT`, 540, 1445, 72, theme.ink, { weight: 800 });
        text(
          ctx,
          revealFrac >= 1 ? '✓ CLOSED 3D MANIFOLD' : `3D Perspective Orbit · ${Math.round(revealFrac * 100)}%`,
          540,
          1550,
          42,
          revealFrac >= 1 ? theme.successInk : theme.accentInk,
          { weight: 800 }
        );
        text(ctx, `${strandCount} orbiting harmonic beads`, 540, 1640, 34, theme.subInk, { weight: 600 });
      }
    },
  };
};
