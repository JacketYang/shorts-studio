import { PORTRAIT_LAYOUT } from '../engine/types.ts';
import type { AudioEvent, Builder, Ctx, Theme, Voice } from '../engine/types.ts';
import {
  FONT,
  TAU,
  clamp,
  easeOut,
  hash,
  lerp,
  scaleFreqs,
} from '../engine/util.ts';

interface ChamferParams {
  startSides?: number;
  targetSides?: number;
  dur?: number;
  voice?: Voice;
  scale?: number;
}

interface CutEvent {
  t: number;
  prevSides: number;
  nextSides: number;
  worldX: number;
  worldY: number;
  slopeAng: number;
  color: string;
  wedgeBase: number;
  wedgeH: number;
  severity: number; // 0..1
  tiltSeed: number;
  ejectVx: number;
  ejectVy: number;
  spinRate: number;
}

interface WakeShard {
  t0: number;
  worldX: number;
  worldY: number;
  vx: number;
  vy: number;
  rot: number;
  vr: number;
  size: number;
  color: string;
}

// Crisp accelerating progression: 1 cut = 1 visible shaved wedge + 1 hop + 1 clear audible note (100% locked!)
const SEQ_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
  14, 16, 18, 20, 23, 26, 30, 34, 39, 44,
  50, 57, 65, 74, 84, 95, 108, 122, 138, 156,
  176, 198, 222, 248, 276, 304, 332, 360,
];

function buildProgression(startSides: number, targetSides: number): number[] {
  const filtered = SEQ_BASE.filter((n) => n >= startSides && n <= targetSides);
  if (filtered[0] !== startSides) filtered.unshift(startSides);
  if (filtered[filtered.length - 1] !== targetSides) filtered.push(targetSides);
  return filtered;
}

function parseHexRgb(hex: string): [number, number, number] {
  const h = hex.trim().replace('#', '');
  if (h.length === 3) {
    return [
      parseInt(h[0] + h[0], 16) || 128,
      parseInt(h[1] + h[1], 16) || 128,
      parseInt(h[2] + h[2], 16) || 128,
    ];
  }
  if (h.length >= 6) {
    return [
      parseInt(h.slice(0, 2), 16) || 128,
      parseInt(h.slice(2, 4), 16) || 128,
      parseInt(h.slice(4, 6), 16) || 128,
    ];
  }
  return [128, 128, 128];
}

function mixHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = parseHexRgb(a);
  const [br, bg, bb] = parseHexRgb(b);
  const u = clamp(t, 0, 1);
  return `rgb(${Math.round(lerp(ar, br, u))},${Math.round(lerp(ag, bg, u))},${Math.round(lerp(ab, bb, u))})`;
}

function hexWithAlpha(hex: string, alpha: number): string {
  const [r, g, b] = parseHexRgb(hex);
  return `rgba(${r},${g},${b},${clamp(alpha, 0, 1).toFixed(3)})`;
}

function themeColorForSides(theme: Theme, sides: number, startSides: number, targetSides: number): string {
  const p = clamp(
    Math.log(Math.max(2, sides) / Math.max(2, startSides)) /
      Math.max(0.001, Math.log(targetSides / Math.max(2, startSides))),
    0,
    1
  );
  const stops = [
    theme.accent[0] ?? theme.accentInk,
    theme.accent[1] ?? theme.accent[0] ?? theme.accentInk,
    theme.accent[2] ?? theme.accent[1] ?? theme.accentInk,
    theme.successInk,
  ];
  const seg = p * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(seg));
  return mixHex(stops[i], stops[i + 1], seg - i);
}

function polygonBottomDist(R: number, sides: number, theta: number): number {
  if (sides >= 120) return R;
  const step = TAU / sides;
  const rel = (((Math.PI / 2 - theta) % step) + step) % step;
  const best = Math.min(rel, step - rel);
  return R * Math.cos(best);
}

function polyPoints(R: number, sides: number, theta: number): Array<[number, number]> {
  const drawN = Math.min(sides, 96);
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < drawN; i++) {
    const a = theta + (i / drawN) * TAU;
    pts.push([Math.cos(a) * R, Math.sin(a) * R]);
  }
  return pts;
}

// Exact horizontal tangent gap so the `360` wheel (radius R) sits flush against the starting polygon (radius R).
function exactTouchGap(R: number, startSides: number): number {
  if (startSides === 3) return R * 1.54;
  if (startSides === 4) return R * 1.8;
  if (startSides === 5) return R * 1.94;
  return R * 1.98;
}

function contactHeightFactor(startSides: number): number {
  if (startSides === 3) return 0.54;
  if (startSides === 4) return 0.72;
  return 0.9;
}

function contactOffsetXFactor(startSides: number): number {
  if (startSides === 3) return 0.96;
  return 1.02;
}

export const buildChamfer: Builder = ({ theme, seed, layout }, p: ChamferParams = {}) => {
  const lay = layout ?? PORTRAIT_LAYOUT;
  const isLand = lay.kind === 'landscape';
  const W = lay.w;
  const H = lay.h;

  const startSides = clamp(Math.round(p.startSides ?? 3), 3, 8);
  const targetSides = clamp(Math.round(p.targetSides ?? 360), 60, 360);
  const dur = clamp(Number(p.dur ?? 20), 16, 28);
  const voice: Voice = p.voice ?? 'marimba';
  const scaleIdx = p.scale ?? 0;

  const seq = buildProgression(startSides, targetSides);
  const numCuts = seq.length - 1;

  // Same radius for both `360` and hero polygon so the end frame drops 1:1 straight into frame 0 with zero shrinking.
  const R = isLand ? 126 : 148;
  const touchGap = exactTouchGap(R, startSides);
  const startPolyX = -R * 0.12;
  const refLocalX = startPolyX - touchGap;
  const startTheta = Math.PI / 2 - Math.PI / startSides;

  // Long, steep continuous drop: fast right out of the opening hit, accelerating relentlessly to the finish contact.
  const slopeLen = isLand ? 10400 : 9600;
  const slopeDrop = isLand ? 3800 : 4600;
  const rampPow = 3.2;

  const nextDropX = slopeLen + touchGap + R * 2.4;
  const nextPolyX = nextDropX + startPolyX;
  const nextRefX = nextPolyX - touchGap;

  const trackY = (x: number): number => {
    if (x <= 0) return 0;
    if (x < slopeLen) {
      const u = x / slopeLen;
      return slopeDrop * (1 - Math.pow(1 - u, rampPow) * (1 + rampPow * u));
    }
    if (x <= nextDropX) return slopeDrop;
    const x2 = x - nextDropX;
    if (x2 < slopeLen) {
      const u = x2 / slopeLen;
      return slopeDrop + slopeDrop * (1 - Math.pow(1 - u, rampPow) * (1 + rampPow * u));
    }
    return slopeDrop * 2;
  };

  const trackSlope = (x: number): number => {
    if (x <= 0) return 0;
    if (x < slopeLen) {
      const u = x / slopeLen;
      return (slopeDrop * rampPow * (rampPow + 1) * u * Math.pow(1 - u, rampPow - 1)) / slopeLen;
    }
    if (x <= nextDropX) return 0;
    const x2 = x - nextDropX;
    if (x2 < slopeLen) {
      const u = x2 / slopeLen;
      return (slopeDrop * rampPow * (rampPow + 1) * u * Math.pow(1 - u, rampPow - 1)) / slopeLen;
    }
    return 0;
  };

  // Continuous motion: NO dead stop, NO charge pan, NO zoom.
  // Reaches 360 by `wheelLockT = dur - 2.2`, then keeps roaring straight into `nextRefX` right at `t = dur`.
  const wheelLockT = dur - 2.2;
  const totalRun = nextRefX - startPolyX;
  const baseLinearShare = 0.24; // Keeps early motion brisk right after the opening hit!
  const accelPow = 2.4;

  const worldXAt = (t: number): number => {
    if (t <= 0) return startPolyX;
    if (t >= dur) return nextRefX;
    const s = t / dur;
    // Fast launch transfer right from t = 0 combined with relentless power-law acceleration straight into the end collision.
    const launchBoost = 190 * (1 - Math.exp(-t * 4.2)) * Math.max(0, 1 - s * 1.4);
    const core = startPolyX + totalRun * ((1 - baseLinearShare) * Math.pow(s, accelPow) + baseLinearShare * s);
    return Math.min(nextRefX, core + launchBoost * (1 - s));
  };

  // Ambient dust specks (scroll rapidly with camera so raw speed is felt everywhere)
  const speckCount = isLand ? 48 : 42;
  const specks = Array.from({ length: speckCount }, (_, i) => ({
    x: hash(seed + 17, i * 3 + 1) * W,
    y: hash(seed + 29, i * 5 + 2) * H,
    r: 1.2 + hash(seed + 41, i * 7) * 1.8,
    a: theme.isLight ? 0.1 + hash(seed + 53, i * 11) * 0.12 : 0.12 + hash(seed + 53, i * 11) * 0.24,
    drift: 0.22 + hash(seed + 67, i * 13) * 0.32,
  }));

  // Pure Major Pentatonic registers (every overlapping note sounds warm & consonant, zero sour intervals!):
  //   piano    -> D4 (293.66 Hz) concert grand (same golden key as the reference video!)
  //   harp     -> G3 (196.00 Hz) velvety low harp
  //   musicbox -> C5 (523.25 Hz) sparkling high music box
  //   marimba  -> F3 (174.61 Hz) warm hollow rosewood marimba
  const voiceRoot =
    voice === 'piano' ? 293.66
    : voice === 'harp' ? 196.0
    : voice === 'musicbox' ? 523.25
    : voice === 'marimba' ? 174.61
    : 261.63;
  const maxFreq = voice === 'musicbox' ? 2100 : voice === 'piano' ? 1760 : 1200;
  const sc = scaleFreqs(scaleIdx, voiceRoot, 16).filter((f) => f <= maxFreq);
  const audio: AudioEvent[] = [];
  const cuts: CutEvent[] = [];
  const wakeShards: WakeShard[] = [];
  const cutFlashes: Array<{ t: number; worldX: number; worldY: number; size: number; color: string }> = [];

  // Unified collision slam right at the loop seam (t = 0.01s === t = dur).
  audio.push({ t: 0.01, f: sc[0] * 0.5, voice: 'thud', v: 0.72, d: 0.28, pan: 0 });
  audio.push({ t: 0.01, f: sc[0], voice, v: 0.76, d: 0.36, pan: 0 });

  // Build ONE continuous strictly-shrinking geometric interval sequence across [0, dur].
  const r = 0.946;
  const targetBeatAtLock = numCuts;
  let totalBeats = numCuts + 14;
  let sumAll = (1 - Math.pow(r, totalBeats)) / (1 - r);
  let sumToCut = (1 - Math.pow(r, targetBeatAtLock)) / (1 - r);
  while (totalBeats < numCuts + 40 && (dur - 0.04) * (sumToCut / sumAll) > wheelLockT) {
    totalBeats += 1;
    sumAll = (1 - Math.pow(r, totalBeats)) / (1 - r);
  }
  const beatTimes: number[] = [];
  let dtBeat = (dur - 0.04) / sumAll;
  let accT = 0;
  for (let k = 0; k < totalBeats; k++) {
    accT += dtBeat;
    beatTimes.push(accT);
    dtBeat *= r;
  }
  const cutTimes = beatTimes.slice(0, numCuts);

  // Smooth ascending pentatonic melody from beat 0 — bright, joyful, strictly non-decreasing.
  const noteForBeat = (k: number): number => {
    const u = Math.min(1, Math.max(0, (k + 1) / Math.max(1, totalBeats)));
    const idx = clamp(Math.floor(Math.pow(u, 0.76) * sc.length), 0, sc.length - 1);
    return sc[idx];
  };

  // 120Hz motion timeline
  const dt = 1 / 120;
  const steps = Math.ceil(dur / dt);
  const wxHist = new Float32Array(steps + 1);
  const wyHist = new Float32Array(steps + 1);
  const thetaHist = new Float32Array(steps + 1);
  const sidesHist = new Uint16Array(steps + 1);
  const hopHist = new Float32Array(steps + 1);
  const bottomHist = new Float32Array(steps + 1);

  let curSides = startSides;
  let cutIdx = 0;
  let curTheta = startTheta;
  let prevWx = worldXAt(0);
  let prevWy = trackY(prevWx);
  let hopOffset = 0;
  let hopVel = 0;
  let smoothBottom = polygonBottomDist(R, startSides, startTheta);

  for (let i = 0; i <= steps; i++) {
    const t = i * dt;
    const wx = worldXAt(t);
    const wy = trackY(wx);
    const ds = Math.hypot(wx - prevWx, wy - prevWy);

    if (cutIdx < numCuts && t >= cutTimes[cutIdx]) {
      const prevS = seq[cutIdx];
      const nextS = seq[cutIdx + 1];
      const slopeAng = Math.atan(trackSlope(wx));
      const severity = clamp(Math.pow(3 / prevS, 0.65), 0.14, 1);
      const col = themeColorForSides(theme, prevS, startSides, targetSides);
      const nextCol = themeColorForSides(theme, nextS, startSides, targetSides);
      const isFinal = cutIdx === numCuts - 1;

      curSides = nextS;

      // Chunky, unmistakably visible shaved corner wedges left along the track
      const wedgeBase = isFinal
        ? 44
        : clamp(R * Math.sin(Math.PI / prevS) * 0.74, 38, R * 0.88);
      const wedgeH = isFinal
        ? 32
        : clamp(wedgeBase * lerp(0.7, 0.92, severity), 28, R * 0.66);

      cuts.push({
        t,
        prevSides: prevS,
        nextSides: nextS,
        worldX: wx - lerp(12, R * 0.12, severity),
        worldY: wy,
        slopeAng,
        color: col,
        wedgeBase,
        wedgeH,
        severity,
        tiltSeed: (hash(seed + cutIdx * 13, 3) - 0.5) * 0.42,
        ejectVx: -(150 + severity * 180 + hash(seed + cutIdx, 5) * 90),
        ejectVy: -(220 + severity * 260 + hash(seed + cutIdx, 7) * 90),
        spinRate: -(4.8 + hash(seed + cutIdx, 9) * 5.8),
      });

      // Clear slice-off wedge flash right beneath the cut edge (0.36s)
      cutFlashes.push({
        t,
        worldX: wx,
        worldY: wy,
        size: clamp(wedgeBase * 0.96, 38, R * 0.78),
        color: col,
      });

      const hopPower = isFinal ? 0 : lerp(45, 240, severity * severity);
      hopVel = -hopPower;

      const shardCount = isFinal ? 26 : nextS >= 30 ? 8 : 6;
      for (let s = 0; s < shardCount; s++) {
        wakeShards.push({
          t0: t,
          worldX: wx - R * 0.14 - hash(seed + s, cutIdx * 7) * 20,
          worldY: wy - 8,
          vx: -(190 + hash(seed + cutIdx, s * 5) * (isFinal ? 440 : 340)),
          vy: -(120 + hash(seed + s * 3, cutIdx) * (isFinal ? 360 : 240)),
          rot: hash(seed + cutIdx * 11, s) * TAU,
          vr: -(7 + hash(seed + s, cutIdx * 19) * 14),
          size: isFinal ? 10 + hash(seed + s, 2) * 12 : 8 + hash(seed + cutIdx, s) * 10,
          color: isFinal ? (s % 2 === 0 ? theme.successInk : theme.ink) : nextCol,
        });
      }

      // 1:1 warm, strictly ascending note locked to the exact cut beat
      audio.push({
        t,
        f: noteForBeat(cutIdx),
        voice,
        v: isFinal ? 0.9 : clamp(0.62 + (cutIdx / totalBeats) * 0.24, 0.58, 0.86),
        d: isFinal ? 0.45 : lerp(0.32, 0.12, cutIdx / totalBeats),
        pan: lerp(-0.18, 0.18, (cutIdx % 5) / 4),
      });

      cutIdx += 1;
    }

    if (hopOffset < 0 || hopVel < 0) {
      hopVel += 1800 * dt;
      hopOffset += hopVel * dt;
      if (hopOffset >= 0) {
        hopOffset = 0;
        hopVel = 0;
      }
    }

    curTheta += (ds / Math.max(1, R)) * 1.05;
    const rawBottom = polygonBottomDist(R, curSides, curTheta);
    const blend = 1 - Math.exp(-(curSides >= 16 ? 22 : 16) * dt);
    smoothBottom = i === 0 ? rawBottom : lerp(smoothBottom, rawBottom, blend);

    wxHist[i] = wx;
    wyHist[i] = wy;
    thetaHist[i] = curTheta;
    sidesHist[i] = curSides;
    hopHist[i] = hopOffset;
    bottomHist[i] = smoothBottom;

    prevWx = wx;
    prevWy = wy;
  }

  // Continue the EXACT same strictly-accelerating beat sequence & ascending pitch curve to `dur`!
  for (let k = numCuts; k < totalBeats; k++) {
    const rt = beatTimes[k];
    if (rt >= dur - 0.03) break;
    audio.push({
      t: rt,
      f: noteForBeat(k),
      voice,
      v: clamp(0.7 + ((k - numCuts) / Math.max(1, totalBeats - numCuts)) * 0.18, 0.68, 0.88),
      d: 0.12,
      pan: 0,
    });
  }

  const line1Before = 'Every bounce cuts ';
  const line1Accent = '1 corner';
  const line2Text =
    startSides === 4
      ? 'When does a square roll?'
      : startSides === 5
        ? 'When does a pentagon roll?'
        : startSides === 6
          ? 'How fast does a hexagon roll?'
          : 'How many until it rolls?';

  const drawPolygonShape = (
    ctx: Ctx,
    x: number,
    y: number,
    radius: number,
    sides: number,
    angle: number,
    strokeCol: string,
    fillCol: string,
    label: string,
    glow: boolean,
    alpha = 1
  ) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);

    ctx.beginPath();
    if (sides >= 120) {
      ctx.arc(0, 0, radius, 0, TAU);
    } else {
      const pts = polyPoints(radius, sides, angle);
      pts.forEach(([px, py], idx) => (idx === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.closePath();
    }

    ctx.fillStyle = fillCol;
    ctx.fill();

    if (!theme.isLight && glow) {
      ctx.strokeStyle = strokeCol;
      ctx.lineJoin = 'round';
      ctx.globalAlpha = alpha * 0.14;
      ctx.lineWidth = (isLand ? 8 : 9) + 18;
      ctx.stroke();
      ctx.globalAlpha = alpha * 0.28;
      ctx.lineWidth = (isLand ? 8 : 9) + 8;
      ctx.stroke();
      ctx.globalAlpha = alpha;
    }
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = isLand ? 8 : 9;
    ctx.lineJoin = 'round';
    ctx.stroke();

    if (!theme.isLight) {
      ctx.strokeStyle = 'rgba(255,255,255,0.52)';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }

    const fSize =
      sides >= 100
        ? Math.round(radius * 0.52)
        : sides >= 10
          ? Math.round(radius * 0.62)
          : Math.round(radius * 0.72);
    ctx.font = `900 ${fSize}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = theme.isLight ? theme.ink : '#FFFFFF';
    ctx.fillText(label, 0, sides <= 4 ? 5 : 2);
    ctx.restore();
  };

  const drawContactBurst = (ctx: Ctx, x: number, y: number, progress: number, color: string) => {
    if (progress < 0 || progress > 1) return;
    const inv = 1 - progress;
    ctx.save();
    if (inv > 0.55) {
      ctx.globalAlpha = (inv - 0.55) / 0.45;
      ctx.fillStyle = theme.isLight ? color : '#FFFFFF';
      ctx.beginPath();
      ctx.arc(x, y, lerp(16, 44, progress), 0, TAU);
      ctx.fill();
    }
    const r = lerp(34, 132, easeOut(progress));
    ctx.globalAlpha = inv * 0.96;
    ctx.strokeStyle = theme.isLight ? theme.ink : color;
    ctx.lineWidth = 6 * inv + 1.8;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.stroke();
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU + 0.2;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * r * 0.55, y + Math.sin(a) * r * 0.55);
      ctx.lineTo(x + Math.cos(a) * r * 1.28, y + Math.sin(a) * r * 1.28);
      ctx.stroke();
    }
    ctx.restore();
  };

  const trackEdgeColor = theme.isLight ? theme.ink : theme.accentInk;
  const trackFillTop = theme.isLight ? 'rgba(20, 20, 26, 0.08)' : hexWithAlpha(theme.bg[1], 0.94);
  const trackFillBot = theme.isLight ? 'rgba(20, 20, 26, 0.16)' : 'rgba(0, 0, 0, 0.65)';
  const startCol = themeColorForSides(theme, startSides, startSides, targetSides);
  const startFill = theme.isLight ? hexWithAlpha(startCol, 0.22) : hexWithAlpha(startCol, 0.3);
  const wheelCol = theme.successInk;
  const wheelFill = theme.isLight ? hexWithAlpha(wheelCol, 0.2) : hexWithAlpha(wheelCol, 0.24);
  const burstOffX = R * contactOffsetXFactor(startSides);
  const burstOffY = R * contactHeightFactor(startSides);

  // Fixed framing anchor: identical at t = 0 and t = dur with ZERO camera pan, zoom, or shake.
  const anchorX = isLand ? W * 0.55 : W * 0.565;
  const anchorY = isLand ? H * 0.62 : H * 0.63;

  return {
    duration: dur,
    audio,
    echo: false,
    hideHudBar: true,
    hideHook: true,
    seamlessLoop: true,
    draw(ctx: Ctx, tRaw: number) {
      const t = clamp(tRaw, 0, dur);
      const exactIdx = clamp(t / dt, 0, steps);
      const fi0 = Math.floor(exactIdx);
      const fi1 = Math.min(steps, fi0 + 1);
      const frac = exactIdx - fi0;

      const curS = sidesHist[fi0];
      const wx = lerp(wxHist[fi0], wxHist[fi1], frac);
      const wy = lerp(wyHist[fi0], wyHist[fi1], frac);
      const curAng = lerp(thetaHist[fi0], thetaHist[fi1], frac);
      const hop = lerp(hopHist[fi0], hopHist[fi1], frac);
      const smoothB = lerp(bottomHist[fi0], bottomHist[fi1], frac);
      const isWheel = curS >= targetSides;
      const strokeCol = isWheel ? wheelCol : themeColorForSides(theme, curS, startSides, targetSides);
      const fillCol = isWheel
        ? wheelFill
        : hexWithAlpha(strokeCol, theme.isLight ? 0.22 : 0.28);

      // Single continuous camera tracking (linear tiny +touchGap shift spreads invisibly over the full run
      // so t=0 has startPoly at anchorX and t=dur has nextPoly at the exact same anchorX — zero camera cut!).
      const camX = wx + (t / dur) * touchGap;
      const camY = wy;

      // Ambient parallax dust specks (show raw scrolling speed clearly)
      ctx.save();
      for (const st of specks) {
        const px = (((st.x - camX * st.drift) % W) + W) % W;
        const py = (((st.y - camY * st.drift * 0.5) % H) + H) % H;
        ctx.fillStyle = theme.isLight ? theme.ink : '#FFFFFF';
        ctx.globalAlpha = st.a;
        ctx.beginPath();
        ctx.arc(px, py, st.r, 0, TAU);
        ctx.fill();
      }
      ctx.restore();

      // ===== ONE SOLID CONTINUOUS TRACK =====
      ctx.save();
      ctx.translate(anchorX - camX, anchorY - camY);

      const leftVis = camX - anchorX;
      const rightVis = camX + (W - anchorX);
      const viewBottomWorld = camY + (H - anchorY);

      const floorSamples = 64;
      ctx.beginPath();
      ctx.moveTo(leftVis, Math.min(viewBottomWorld, trackY(leftVis)));
      for (let k = 0; k <= floorSamples; k++) {
        const x = lerp(leftVis, rightVis, k / floorSamples);
        ctx.lineTo(x, Math.min(viewBottomWorld, trackY(x)));
      }
      ctx.lineTo(rightVis, viewBottomWorld);
      ctx.lineTo(leftVis, viewBottomWorld);
      ctx.closePath();

      const trackGrad = ctx.createLinearGradient(0, camY, 0, Math.max(camY + 200, viewBottomWorld));
      trackGrad.addColorStop(0, trackFillTop);
      trackGrad.addColorStop(1, trackFillBot);
      ctx.fillStyle = trackGrad;
      ctx.fill();

      // Spaced wall ticks so high-speed scrolling acceleration is unmistakable
      const tickStep = 240;
      const firstTick = Math.ceil(leftVis / tickStep) * tickStep;
      ctx.save();
      ctx.strokeStyle = theme.isLight ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.11)';
      ctx.lineWidth = 2.5;
      for (let tx = firstTick; tx <= rightVis; tx += tickStep) {
        const ty = trackY(tx);
        if (ty >= viewBottomWorld - 10) continue;
        ctx.beginPath();
        ctx.moveTo(tx, ty + 8);
        ctx.lineTo(tx, Math.min(viewBottomWorld, ty + 54));
        ctx.stroke();
      }
      ctx.restore();

      ctx.beginPath();
      ctx.moveTo(leftVis, Math.min(viewBottomWorld, trackY(leftVis)));
      for (let k = 0; k <= floorSamples; k++) {
        const x = lerp(leftVis, rightVis, k / floorSamples);
        ctx.lineTo(x, Math.min(viewBottomWorld, trackY(x)));
      }
      ctx.lineJoin = 'round';
      if (!theme.isLight) {
        ctx.strokeStyle = trackEdgeColor;
        ctx.globalAlpha = 0.16;
        ctx.lineWidth = (isLand ? 6.5 : 7.5) + 14;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = trackEdgeColor;
      ctx.lineWidth = isLand ? 6.5 : 7.5;
      ctx.stroke();
      if (!theme.isLight) {
        ctx.strokeStyle = 'rgba(255,255,255,0.52)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Shaved corner wedges that pop upward, tumble, and rest cleanly along the slope
      for (const cut of cuts) {
        const age = t - cut.t;
        if (age < 0) continue;

        const flightDur = 0.34 + cut.severity * 0.16;
        let wxWedge: number;
        let wyWedge: number;
        let ang: number;
        if (age < flightDur) {
          wxWedge = cut.worldX + cut.ejectVx * age;
          wyWedge = Math.min(
            trackY(wxWedge),
            cut.worldY + cut.ejectVy * age + 0.5 * 1450 * age * age
          );
          ang = cut.slopeAng + cut.spinRate * age;
        } else {
          wxWedge = cut.worldX + cut.ejectVx * flightDur;
          wyWedge = trackY(wxWedge);
          ang = Math.atan(trackSlope(wxWedge)) + cut.tiltSeed;
        }

        if (wxWedge + cut.wedgeBase * 0.7 < leftVis || wxWedge - cut.wedgeBase * 0.7 > rightVis) continue;
        if (wyWedge + 12 < camY - anchorY || wyWedge - cut.wedgeH - 12 > viewBottomWorld) continue;

        ctx.save();
        ctx.translate(wxWedge, wyWedge);
        ctx.rotate(ang);
        ctx.fillStyle = cut.color;
        ctx.globalAlpha = 0.98;
        ctx.beginPath();
        ctx.moveTo(-cut.wedgeBase * 0.58, 0);
        ctx.lineTo(cut.wedgeBase * 0.58, 0);
        ctx.lineTo(0, -cut.wedgeH);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = theme.isLight ? 'rgba(0,0,0,0.45)' : 'rgba(255,255,255,0.72)';
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.restore();
      }

      // Prominent slice-off flash wedge right under the cut edge (lasts 0.36s)
      for (const fl of cutFlashes) {
        const age = t - fl.t;
        if (age < 0 || age > 0.36) continue;
        const inv = 1 - age / 0.36;
        ctx.save();
        ctx.translate(fl.worldX, fl.worldY + age * 26);
        ctx.globalAlpha = inv * 0.95;
        ctx.fillStyle = fl.color;
        ctx.beginPath();
        ctx.moveTo(-fl.size * 0.6, 0);
        ctx.lineTo(fl.size * 0.6, 0);
        ctx.lineTo(0, fl.size * 0.56);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = theme.isLight ? 'rgba(0,0,0,0.35)' : '#FFFFFF';
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.restore();
      }

      // Flying wake spark chips
      for (const sh of wakeShards) {
        const age = t - sh.t0;
        if (age < 0 || age > 0.72) continue;
        const alpha = (1 - age / 0.72) * (1 - age / 0.72);
        const sxChip = sh.worldX + sh.vx * age;
        const syChip = sh.worldY + sh.vy * age + 0.5 * 900 * age * age;
        if (sxChip < leftVis - 10 || sxChip > rightVis + 10) continue;
        if (syChip < camY - anchorY - 10 || syChip > viewBottomWorld + 10) continue;
        ctx.save();
        ctx.translate(sxChip, syChip);
        ctx.rotate(sh.rot + sh.vr * age);
        ctx.globalAlpha = alpha * 0.95;
        ctx.fillStyle = sh.color;
        ctx.beginPath();
        ctx.moveTo(0, -sh.size * 0.65);
        ctx.lineTo(sh.size * 0.7, sh.size * 0.5);
        ctx.lineTo(-sh.size * 0.7, sh.size * 0.5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Opening `360` wheel scrolls smoothly ALL the way off the left edge instead of popping out early!
      const refY = trackY(refLocalX) - R;
      if (refLocalX + R > leftVis && refLocalX - R < rightVis && refY + R > camY - anchorY && refY - R < viewBottomWorld) {
        drawPolygonShape(ctx, refLocalX, refY, R, targetSides, 0, wheelCol, wheelFill, String(targetSides), true, 1);
      }

      // Opening collision burst right at the contact point (t = 0.00 .. 0.42s), seamlessly continuing t = dur!
      if (t < 0.42) {
        drawContactBurst(ctx, refLocalX + burstOffX, -burstOffY, t / 0.42, theme.isLight ? theme.ink : theme.accentInk);
      }

      // Waiting next polygon scrolls cleanly in from the right — identical position & angle as t = 0 hero!
      const nextPolyY = trackY(nextPolyX) - polygonBottomDist(R, startSides, startTheta);
      if (nextPolyX + R > leftVis && nextPolyX - R < rightVis && nextPolyY + R > camY - anchorY && nextPolyY - R < viewBottomWorld) {
        drawPolygonShape(ctx, nextPolyX, nextPolyY, R, startSides, startTheta, startCol, startFill, String(startSides), true, 1);
      }

      // Active hero polygon (NO ghost trail, NO shrinking, NO fade!)
      const slopeAngNow = Math.atan(trackSlope(wx));
      const nx = Math.sin(slopeAngNow);
      const ny = -Math.cos(slopeAngNow);
      const drawHeroX = wx + nx * (smoothB - hop);
      const drawHeroY = wy + ny * (smoothB - hop);

      // Subtle concentric halo rings once it becomes a perfect 360 wheel
      if (isWheel) {
        const finaleAge = Math.max(0, t - wheelLockT);
        for (let ringIdx = 0; ringIdx < 2; ringIdx++) {
          const u = clamp((finaleAge - ringIdx * 0.16) / 0.72, 0, 1);
          if (u <= 0) continue;
          const rRing = R * lerp(1.06, ringIdx === 0 ? 1.56 : 1.28, easeOut(u));
          ctx.save();
          ctx.strokeStyle = ringIdx === 0 ? (theme.isLight ? theme.ink : '#FFFFFF') : wheelCol;
          ctx.lineWidth = ringIdx === 0 ? 3 : 2.5;
          ctx.globalAlpha = lerp(0.75, 0.25, u) * clamp(1 - Math.max(0, (t - (dur - 0.55)) / 0.55), 0, 1);
          ctx.beginPath();
          ctx.arc(drawHeroX, drawHeroY, rRing, 0, TAU);
          ctx.stroke();
          ctx.restore();
        }
      }

      drawPolygonShape(ctx, drawHeroX, drawHeroY, R, curS, curAng, strokeCol, fillCol, String(curS), true, 1);

      // Ending collision burst right at contact (t = dur - 0.04s .. dur), pixel-matching progress=0 at t=0!
      if (t >= dur - 0.04) {
        drawContactBurst(ctx, nextRefX + burstOffX, slopeDrop - burstOffY, 0, theme.isLight ? theme.ink : theme.accentInk);
      }

      ctx.restore();

      // Clean minimal 2-line top hook
      ctx.save();
      const topY1 = isLand ? 78 : 246;
      const topY2 = isLand ? 132 : 322;
      const headSize = isLand ? 44 : 58;
      ctx.font = `900 ${headSize}px ${FONT}`;
      ctx.textBaseline = 'middle';

      const wBefore = ctx.measureText(line1Before).width;
      const wAccent = ctx.measureText(line1Accent).width;
      const totalW = wBefore + wAccent;
      const xStart = (W - totalW) / 2;

      ctx.textAlign = 'left';
      ctx.fillStyle = theme.ink;
      ctx.fillText(line1Before, xStart, topY1);
      ctx.fillStyle = theme.accentInk;
      ctx.fillText(line1Accent, xStart + wBefore, topY1);

      ctx.textAlign = 'center';
      ctx.fillStyle = theme.ink;
      ctx.fillText(line2Text, W / 2, topY2);
      ctx.restore();

      void H;
    },
  };
};
