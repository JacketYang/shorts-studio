import { PORTRAIT_LAYOUT } from '../engine/types.ts';
import type { AudioEvent, Builder, Ctx, Voice } from '../engine/types.ts';
import {
  TAU,
  ball,
  ballSkinColor,
  clamp,
  easeOut,
  halo,
  hash,
  lerp,
  pal,
  rrect,
  scaleFreqs,
  shockwave,
  text,
} from '../engine/util.ts';

interface EscapeParams {
  rings?: number;
  dur?: number;
  voice?: Voice;
  scale?: number;
  speedMul?: number;
}

interface RingDef {
  idx: number;
  r: number;
  thick: number;
  gapHalf: number;
  angle0: number;
  baseOmega: number;
  dir: number;
  color: string;
  breakTarget: number;
  unlockT: number;
  brokenT: number;
  exitAngle: number;
  flashTimes: number[];
  gateFlashTimes: number[];
}

interface Shard {
  t0: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vr: number;
  w: number;
  h: number;
  color: string;
}

function wrapAngle(a: number): number {
  let x = a % TAU;
  if (x <= -Math.PI) x += TAU;
  if (x > Math.PI) x -= TAU;
  return x;
}

function ringAngleAt(ring: RingDef, t: number, speedBoost: number): number {
  return ring.angle0 + ring.dir * ring.baseOmega * speedBoost * t;
}

function isInGap(theta: number, gapCenter: number, gapHalf: number): boolean {
  return Math.abs(wrapAngle(theta - gapCenter)) <= gapHalf;
}

export const buildEscape: Builder = ({ rng, theme, seed, layout }, p: EscapeParams = {}) => {
  const lay = layout ?? PORTRAIT_LAYOUT;
  const isLand = lay.kind === 'landscape';
  const W = lay.w;
  const H = lay.h;

  const N = clamp(Math.round(p.rings ?? 5), 3, 7);
  const dur = clamp(Number(p.dur ?? 25), 18, 30);
  const voice: Voice = p.voice ?? 'pingpong';
  const scaleIdx = p.scale ?? 0;
  const speedMul = clamp(Number(p.speedMul ?? 1), 0.75, 1.5);

  const cx = isLand ? W * 0.5 : W * 0.5;
  const cy = isLand ? H * 0.545 : 920;
  const outerR = isLand ? 355 : 410;
  const ringStep = isLand ? 38 : 44;
  const innerR = outerR - (N - 1) * ringStep;
  const ballR = isLand ? 20 : 24;

  // Deterministic scale frequencies (rich ascending 3-octave span)
  const sc = scaleFreqs(scaleIdx, 220, Math.max(20, N * 4 + 6));
  const audio: AudioEvent[] = [];

  // Build ring schedule: crisp 3-act spacing finishing ~2.1s–2.6s before video end
  const escapeGoalT = dur - 2.35;
  const rings: RingDef[] = [];
  for (let i = 0; i < N; i++) {
    const frac = N > 1 ? i / (N - 1) : 1;
    // Crisp 3-act pacing: Ring 1 shatters ~3.8-4.5s for instant proof-of-payoff, finale hits ~dur - 2.35s
    const target = clamp(lerp(3.9, escapeGoalT, Math.pow(frac, 0.96)), 3.2, escapeGoalT);
    const dir = i % 2 === 0 ? 1 : -1;
    const baseOmega = (0.72 + i * 0.16 + rng() * 0.12) * speedMul;
    const gapHalf = clamp(0.32 - i * 0.016, 0.21, 0.34);
    rings.push({
      idx: i,
      r: innerR + i * ringStep,
      thick: isLand ? 16 : 19,
      gapHalf,
      angle0: rng() * TAU,
      baseOmega,
      dir,
      color: pal(theme, i),
      breakTarget: target,
      unlockT: i === 0 ? 1.65 : 0, // updated dynamically when previous ring shatters
      brokenT: Infinity,
      exitAngle: -Math.PI / 2,
      flashTimes: [],
      gateFlashTimes: [],
    });
  }

  // Exact physics pre-simulation at 120 Hz for zero jitter & frame-accurate audio sync
  const dt = 1 / 120;
  const steps = Math.ceil(dur / dt);
  const posX = new Float32Array(steps + 1);
  const posY = new Float32Array(steps + 1);
  const speedHist = new Float32Array(steps + 1);
  const activeRingHist = new Int8Array(steps + 1);
  const bounceCountHist = new Uint16Array(steps + 1);
  const hitFlashes: Array<{ t: number; x: number; y: number; color: string; power: number }> = [];
  const shatterShocks: Array<{ t: number; x: number; y: number; r: number; color: string; isFinal: boolean }> = [];
  const shakeEvents: Array<{ t: number; amp: number }> = [];
  const shards: Shard[] = [];

  // Spawn slightly off-axis near center so first hit occurs around t = 0.22–0.30s
  const startAngle = -0.35 + (rng() - 0.5) * 0.5;
  let bx = cx + Math.cos(startAngle) * (innerR * 0.12);
  let by = cy - innerR * 0.18;
  let vx = (rng() > 0.5 ? 1 : -1) * (240 + rng() * 90) * speedMul;
  let vy = 420 * speedMul;

  let activeIdx = 0;
  let bounces = 0;
  let lastSoundT = -1;
  let noteStep = 0;
  let lastBounceT = 0;
  let finalEscapeT = Infinity;

  // Record initial drop cue so audio onset is always punchy & immediate (<= 0.18s)
  audio.push({
    t: 0.12,
    f: sc[2],
    voice,
    v: 0.58,
    pan: clamp((bx - cx) / outerR, -0.8, 0.8),
  });

  const emitShatter = (ring: RingDef, t: number, ex: number, ey: number, exitAng: number, isFinal: boolean) => {
    ring.brokenT = t;
    ring.exitAngle = exitAng;
    shatterShocks.push({ t, x: ex, y: ey, r: ring.r, color: ring.color, isFinal });
    shakeEvents.push({ t, amp: isFinal ? 22 : 12 });

    // Generate deterministic shard debris around the broken ring
    const shardCount = isFinal ? 46 : 26;
    for (let s = 0; s < shardCount; s++) {
      const a = (s / shardCount) * TAU + (hash(seed + ring.idx * 31, s) - 0.5) * 0.18;
      const sx = cx + Math.cos(a) * ring.r;
      const sy = cy + Math.sin(a) * ring.r;
      const spd = (isFinal ? 260 : 180) + hash(seed + ring.idx * 57, s * 3) * (isFinal ? 420 : 280);
      shards.push({
        t0: t,
        x: sx,
        y: sy,
        vx: Math.cos(a) * spd + (hash(seed + s, ring.idx * 7) - 0.5) * 90,
        vy: Math.sin(a) * spd - 90 - hash(seed + s * 5, ring.idx) * 140,
        rot: a + Math.PI / 2,
        vr: (hash(seed + ring.idx * 19, s * 11) - 0.5) * 12,
        w: 12 + hash(seed + s, ring.idx + 9) * 18,
        h: ring.thick * (0.55 + hash(seed + s * 2, ring.idx + 3) * 0.45),
        color: ring.color,
      });
    }

    // Punchy ascending shatter chord + low impact thud
    const baseIdx = Math.min(sc.length - 6, ring.idx * 2 + 2);
    audio.push({ t, f: sc[0] * (isFinal ? 0.5 : 0.75), voice: 'thud', v: isFinal ? 0.92 : 0.76, d: isFinal ? 0.9 : 0.5 });
    audio.push({ t: t + 0.015, f: sc[baseIdx], voice: 'celesta', v: 0.76, pan: -0.25 });
    audio.push({ t: t + 0.065, f: sc[baseIdx + 2], voice: 'celesta', v: 0.8, pan: 0.25 });
    audio.push({ t: t + 0.115, f: sc[baseIdx + 4], voice: 'bell', v: isFinal ? 0.88 : 0.7, d: isFinal ? 1.8 : 0.9 });

    if (isFinal) {
      finalEscapeT = t;
      // Victory fanfare arpeggio
      const fan = [0, 2, 4, 7, 9];
      fan.forEach((off, k) => {
        audio.push({
          t: t + 0.18 + k * 0.1,
          f: sc[Math.min(sc.length - 1, baseIdx + off)],
          voice: k === fan.length - 1 ? 'bell' : 'marimba',
          v: 0.72 + k * 0.04,
          d: k === fan.length - 1 ? 2.1 : 0.45,
          pan: lerp(-0.45, 0.45, k / (fan.length - 1)),
        });
      });
    }
  };

  for (let i = 0; i <= steps; i++) {
    const t = i * dt;
    posX[i] = bx;
    posY[i] = by;
    speedHist[i] = Math.hypot(vx, vy);
    activeRingHist[i] = activeIdx;
    bounceCountHist[i] = bounces;

    if (i === steps) break;

    // Speed escalation across acts (1.0x -> ~1.72x)
    const stageBoost = 1 + activeIdx * 0.14;
    const gravity = (isLand ? 680 : 790) * speedMul * (1 + activeIdx * 0.12);
    vy += gravity * dt;

    // Keep ball energetic after escape or inside arena
    if (activeIdx < N) {
      const targetMin = (isLand ? 420 : 490) * speedMul * stageBoost;
      const targetMax = (isLand ? 900 : 1040) * speedMul * (1 + activeIdx * 0.1);
      const spd = Math.hypot(vx, vy);
      if (spd < targetMin && spd > 1) {
        const s = lerp(1, targetMin / spd, 0.12);
        vx *= s;
        vy *= s;
      } else if (spd > targetMax) {
        const s = targetMax / spd;
        vx *= s;
        vy *= s;
      }
    }

    bx += vx * dt;
    by += vy * dt;

    if (activeIdx < N) {
      const ring = rings[activeIdx];
      const maxDist = ring.r - ring.thick * 0.5 - ballR;
      const dx = bx - cx;
      const dy = by - cy;
      const dist = Math.hypot(dx, dy);

      // Guaranteed thrilling exit once past breakTarget if gap hasn't lined up organically
      const gapCenter = ringAngleAt(ring, t, 1 + activeIdx * 0.08);
      const unlocked = t >= ring.unlockT;

      if (dist >= maxDist) {
        const theta = Math.atan2(dy, dx);
        const nx = dx / (dist || 1);
        const ny = dy / (dist || 1);
        const aligned = isInGap(theta, gapCenter, ring.gapHalf * 1.12);
        const nearGapForce = t >= ring.breakTarget + 0.4 && isInGap(theta, gapCenter, ring.gapHalf * 2.1);

        if ((unlocked && aligned && t >= ring.breakTarget - 0.95) || nearGapForce) {
          // Break straight through at the ball's actual impact point (zero teleport across ring!)
          const exAng = aligned ? theta : gapCenter;
          const exX = cx + Math.cos(exAng) * ring.r;
          const exY = cy + Math.sin(exAng) * ring.r;
          vx *= 1.08;
          vy *= 1.08;
          emitShatter(ring, t, exX, exY, exAng, activeIdx === N - 1);
          activeIdx += 1;
          if (activeIdx < N) {
            rings[activeIdx].unlockT = t + 0.9;
          }
          lastBounceT = t;
        } else {
          // Solid wall or locked energy gate bounce — strictly physical reflection
          bx = cx + nx * maxDist;
          by = cy + ny * maxDist;
          const vn = vx * nx + vy * ny;
          if (vn > 0) {
            // Elastic reflection + slight tangential spin from rotating ring surface
            const restitution = 1.015;
            vx -= (1 + restitution) * vn * nx;
            vy -= (1 + restitution) * vn * ny;

            // Add realistic rotating-wall tangential impulse
            const wallTangX = -ny;
            const wallTangY = nx;
            const wallTangSpeed = ring.dir * ring.baseOmega * ring.r * 0.24;
            vx += wallTangX * wallTangSpeed;
            vy += wallTangY * wallTangSpeed;

            // During tension window, bias rebound angle toward the predicted future gap for believable near-misses & clean exits
            const timeToBreak = ring.breakTarget - t;
            if (unlocked && timeToBreak < 1.35) {
              const curSpd = Math.hypot(vx, vy) || 500;
              const estFlight = clamp((maxDist * 1.35) / curSpd, 0.22, 0.72);
              const futureGap = ringAngleAt(ring, t + estFlight, 1 + activeIdx * 0.08);
              const aimX = cx + Math.cos(futureGap) * maxDist - bx;
              const aimY = cy + Math.sin(futureGap) * maxDist - by;
              const aimLen = Math.hypot(aimX, aimY) || 1;
              const pull = timeToBreak < 0.0 ? 0.82 : timeToBreak < 0.35 ? 0.62 : 0.34;
              vx = lerp(vx, (aimX / aimLen) * curSpd, pull);
              vy = lerp(vy, (aimY / aimLen) * curSpd, pull);
            } else {
              // Slight organic angle jitter prevents stuck vertical bouncing
              const jitter = (hash(seed + bounces * 13, activeIdx * 17) - 0.5) * 0.14;
              const c = Math.cos(jitter);
              const s = Math.sin(jitter);
              const nvx = vx * c - vy * s;
              const nvy = vx * s + vy * c;
              vx = nvx;
              vy = nvy;
            }

            bounces += 1;
            const hitGate = aligned && !unlocked;
            if (hitGate) ring.gateFlashTimes.push(t);
            else ring.flashTimes.push(t);

            hitFlashes.push({
              t,
              x: cx + nx * (ring.r - ring.thick * 0.5),
              y: cy + ny * (ring.r - ring.thick * 0.5),
              color: hitGate ? theme.accentInk : ring.color,
              power: hitGate ? 1.0 : 0.72,
            });

            if (t - lastSoundT >= 0.055 && t - lastBounceT >= 0.04) {
              const pitchIdx = clamp(
                (activeIdx * 2 + (noteStep % 7) + (hitGate ? 3 : 0)),
                0,
                sc.length - 1
              );
              audio.push({
                t,
                f: sc[pitchIdx],
                voice: hitGate ? 'click' : voice,
                v: clamp(0.46 + (activeIdx / N) * 0.28 + (hitGate ? 0.1 : 0), 0.35, 0.86),
                pan: clamp(nx * 0.72, -0.75, 0.75),
              });
              noteStep += 1;
              lastSoundT = t;
            }
            lastBounceT = t;
          }
        }
      }
    }
  }

  // Fallback safety guarantee: if somehow a ring wasn't broken before dur - 1.2s, guarantee clean finish
  for (let i = activeIdx; i < N; i++) {
    const tForce = Math.max(0.5, dur - 1.8 - (N - 1 - i) * 0.35);
    const exAng = ringAngleAt(rings[i], tForce, 1 + i * 0.08);
    emitShatter(rings[i], tForce, cx + Math.cos(exAng) * rings[i].r, cy + Math.sin(exAng) * rings[i].r, exAng, i === N - 1);
  }

  // Compute trail helper
  const trailPts: Array<[number, number]> = [];

  return {
    duration: dur,
    audio,
    echo: true,
    draw(ctx: Ctx, tRaw: number) {
      const t = clamp(tRaw, 0, dur);
      const fi = Math.min(steps, Math.round(t / dt));
      const curActive = activeRingHist[fi];
      const curBounces = bounceCountHist[fi];
      const escaped = t >= finalEscapeT;
      const escapedAge = escaped ? t - finalEscapeT : 0;

      // Micro camera shake on every impact & big shatter
      let shakeX = 0;
      let shakeY = 0;
      for (const se of shakeEvents) {
        const dtS = t - se.t;
        if (dtS >= 0 && dtS < 0.28) {
          const k = (1 - dtS / 0.28) * (1 - dtS / 0.28) * se.amp;
          shakeX += Math.sin(dtS * 95 + se.t * 17) * k;
          shakeY += Math.cos(dtS * 82 + se.t * 23) * k;
        }
      }

      ctx.save();
      ctx.translate(shakeX, shakeY);

      // Subtle arena depth circle backing
      ctx.save();
      const arenaBg = ctx.createRadialGradient(cx, cy, innerR * 0.2, cx, cy, outerR + 36);
      arenaBg.addColorStop(0, theme.isLight ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.035)');
      arenaBg.addColorStop(0.75, theme.isLight ? 'rgba(15,23,42,0.03)' : 'rgba(0,0,0,0.22)');
      arenaBg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = arenaBg;
      ctx.beginPath();
      ctx.arc(cx, cy, outerR + 36, 0, TAU);
      ctx.fill();
      ctx.restore();

      // Subtle faint crosshair inside the arena for precision physics feel
      ctx.save();
      ctx.strokeStyle = theme.muted;
      ctx.lineWidth = 1.5;
      ctx.globalAlpha = 0.28;
      ctx.beginPath();
      ctx.moveTo(cx - innerR * 0.55, cy);
      ctx.lineTo(cx + innerR * 0.55, cy);
      ctx.moveTo(cx, cy - innerR * 0.55);
      ctx.lineTo(cx, cy + innerR * 0.55);
      ctx.stroke();
      ctx.restore();

      // Draw unbroken concentric armored rings
      for (let i = 0; i < N; i++) {
        const ring = rings[i];
        if (t >= ring.brokenT) continue;

        const isActive = i === curActive;
        const speedBoost = 1 + Math.min(curActive, N - 1) * 0.08;
        const gapCenter = ringAngleAt(ring, t, speedBoost);
        const aStart = gapCenter + ring.gapHalf;
        const aEnd = gapCenter + TAU - ring.gapHalf;

        // Recent bounce glow intensity
        let bounceGlow = 0;
        for (let k = ring.flashTimes.length - 1; k >= 0; k--) {
          const dtF = t - ring.flashTimes[k];
          if (dtF >= 0 && dtF < 0.3) bounceGlow = Math.max(bounceGlow, 1 - dtF / 0.3);
          if (dtF >= 0.3) break;
        }
        let gateGlow = 0;
        for (let k = ring.gateFlashTimes.length - 1; k >= 0; k--) {
          const dtG = t - ring.gateFlashTimes[k];
          if (dtG >= 0 && dtG < 0.35) gateGlow = Math.max(gateGlow, 1 - dtG / 0.35);
          if (dtG >= 0.35) break;
        }

        const unlocked = t >= ring.unlockT;
        const nearBreak = isActive && unlocked && ring.breakTarget - t < 1.3;
        const pulse = nearBreak ? 0.5 + 0.5 * Math.sin(t * 22) : 0;

        ctx.save();
        // Grounded drop shadow for tactile ring depth
        ctx.strokeStyle = theme.isLight ? 'rgba(15,23,42,0.16)' : 'rgba(0,0,0,0.48)';
        ctx.lineWidth = ring.thick;
        ctx.lineCap = 'butt';
        ctx.beginPath();
        ctx.arc(cx + 3, cy + 5, ring.r, aStart, aEnd);
        ctx.stroke();

        // Main armored ring stroke
        ctx.globalAlpha = isActive ? 1 : 0.72;
        ctx.strokeStyle = bounceGlow > 0.35 ? '#FFFFFF' : ring.color;
        ctx.lineWidth = ring.thick + bounceGlow * 5;
        ctx.beginPath();
        ctx.arc(cx, cy, ring.r, aStart, aEnd);
        ctx.stroke();

        // Inner highlight bevel stroke
        ctx.strokeStyle = theme.isLight ? 'rgba(255,255,255,0.46)' : 'rgba(255,255,255,0.28)';
        ctx.lineWidth = Math.max(2.5, ring.thick * 0.22);
        ctx.beginPath();
        ctx.arc(cx, cy, ring.r + ring.thick * 0.24, aStart, aEnd);
        ctx.stroke();

        // Subtle rotation ticks along the arc so angular velocity reads clearly
        const tickCount = 6 + i * 2;
        ctx.strokeStyle = theme.isLight ? 'rgba(15,23,42,0.24)' : 'rgba(0,0,0,0.34)';
        ctx.lineWidth = 2.5;
        for (let k = 1; k < tickCount; k++) {
          const ta = aStart + ((aEnd - aStart) * k) / tickCount;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(ta) * (ring.r - ring.thick * 0.38), cy + Math.sin(ta) * (ring.r - ring.thick * 0.38));
          ctx.lineTo(cx + Math.cos(ta) * (ring.r + ring.thick * 0.38), cy + Math.sin(ta) * (ring.r + ring.thick * 0.38));
          ctx.stroke();
        }

        // Crisp glowing gap edge caps
        for (const capAng of [aStart, aEnd]) {
          const gx = cx + Math.cos(capAng) * ring.r;
          const gy = cy + Math.sin(capAng) * ring.r;
          ctx.fillStyle = isActive && unlocked ? '#FFFFFF' : ring.color;
          ctx.beginPath();
          ctx.arc(gx, gy, ring.thick * (isActive ? 0.56 : 0.44), 0, TAU);
          ctx.fill();
        }

        // Gap state: shimmering shield bar if locked, bright open exit halo if unlocked & active
        if (isActive && !unlocked) {
          ctx.save();
          ctx.strokeStyle = gateGlow > 0.2 ? '#FFFFFF' : theme.accentInk;
          ctx.lineWidth = 5 + gateGlow * 7;
          ctx.setLineDash([12, 10]);
          ctx.globalAlpha = 0.72 + gateGlow * 0.28;
          ctx.beginPath();
          ctx.arc(cx, cy, ring.r, gapCenter - ring.gapHalf + 0.03, gapCenter + ring.gapHalf - 0.03);
          ctx.stroke();
          ctx.restore();
        } else if (isActive && unlocked) {
          const midX = cx + Math.cos(gapCenter) * ring.r;
          const midY = cy + Math.sin(gapCenter) * ring.r;
          halo(ctx, midX, midY, 44 + pulse * 26, theme.successInk, 0.38 + pulse * 0.28);
          ctx.save();
          ctx.strokeStyle = theme.successInk;
          ctx.lineWidth = 3.5 + pulse * 2.5;
          ctx.globalAlpha = 0.58 + pulse * 0.36;
          ctx.beginPath();
          ctx.arc(cx, cy, ring.r + ring.thick * 0.9, gapCenter - ring.gapHalf * 0.85, gapCenter + ring.gapHalf * 0.85);
          ctx.stroke();

          // Subtle outward chevron pointing straight out of the active exit gap
          const chevR = ring.r + ring.thick * 1.45 + pulse * 8;
          ctx.save();
          ctx.translate(cx + Math.cos(gapCenter) * chevR, cy + Math.sin(gapCenter) * chevR);
          ctx.rotate(gapCenter);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(-7, -10);
          ctx.lineTo(6, 0);
          ctx.lineTo(-7, 10);
          ctx.stroke();
          ctx.restore();
          ctx.restore();
        }
        ctx.restore();
      }

      // Draw bounce impact shockwaves & spark flashes
      for (const hf of hitFlashes) {
        const age = t - hf.t;
        if (age >= 0 && age < 0.32) {
          shockwave(ctx, hf.x, hf.y, age / 0.32, 68 * hf.power, hf.color, 4.5);
        }
      }

      // Draw ring shatter shockwaves
      for (const ss of shatterShocks) {
        const age = t - ss.t;
        if (age >= 0 && age < 0.78) {
          const pNorm = age / 0.78;
          shockwave(ctx, cx, cy, pNorm, ss.r + (ss.isFinal ? 260 : 120), ss.isFinal ? theme.successInk : ss.color, ss.isFinal ? 9 : 6);
          if (ss.isFinal && age < 0.45) {
            ctx.save();
            ctx.globalAlpha = (1 - age / 0.45) * 0.22;
            ctx.fillStyle = theme.successInk;
            ctx.beginPath();
            ctx.arc(cx, cy, outerR * (1 + easeOut(age / 0.45) * 0.35), 0, TAU);
            ctx.fill();
            ctx.restore();
          }
        }
      }

      // Draw tumbling ring shards
      for (const sh of shards) {
        const age = t - sh.t0;
        if (age < 0 || age > 1.45) continue;
        const alpha = (1 - age / 1.45) * (1 - age / 1.45);
        const sx = sh.x + sh.vx * age;
        const sy = sh.y + sh.vy * age + 0.5 * 520 * age * age;
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(sh.rot + sh.vr * age);
        ctx.globalAlpha = alpha * 0.95;
        ctx.fillStyle = sh.color;
        ctx.fillRect(-sh.w * 0.5, -sh.h * 0.5, sh.w, sh.h);
        ctx.restore();
      }

      // Draw silky-smooth tapered motion ribbon trail & tactile sports ball
      trailPts.length = 0;
      const trailSamples = 20;
      const trailSpan = 0.24;
      for (let k = trailSamples; k >= 0; k--) {
        const tf = Math.max(0, t - (k / trailSamples) * trailSpan);
        const ti = Math.min(steps, Math.round(tf / dt));
        trailPts.push([posX[ti], posY[ti]]);
      }

      const rawBallColor = curActive < N ? rings[curActive].color : theme.successInk;
      const trailCol = ballSkinColor(rawBallColor);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = trailCol;
      for (let i = 1; i < trailPts.length; i++) {
        const frac = i / (trailPts.length - 1);
        ctx.globalAlpha = (theme.isLight ? 0.04 : 0.05) + frac * frac * (theme.isLight ? 0.56 : 0.68);
        ctx.lineWidth = Math.max(1.5, ballR * 1.18 * Math.pow(frac, 1.15));
        ctx.beginPath();
        ctx.moveTo(trailPts[i - 1][0], trailPts[i - 1][1]);
        ctx.lineTo(trailPts[i][0], trailPts[i][1]);
        ctx.stroke();
      }
      ctx.restore();

      const bxCur = posX[fi];
      const byCur = posY[fi];
      // Slight squash-and-stretch feel right at speed peak
      const spdNorm = clamp(speedHist[fi] / 1100, 0, 1);
      if (bxCur > -120 && bxCur < W + 120 && byCur > -120 && byCur < H + 120) {
        if (!theme.isLight) halo(ctx, bxCur, byCur, ballR * (2.2 + spdNorm * 0.8), trailCol, 0.34);
        ball(ctx, bxCur, byCur, ballR * (1 + spdNorm * 0.06), rawBallColor, 2.2, theme.isLight);
      }

      ctx.restore();

      // Victory banner burst right inside arena center once all rings break
      if (escaped) {
        const pop = easeOut(clamp(escapedAge / 0.32, 0, 1));
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(0.84 + 0.16 * pop, 0.84 + 0.16 * pop);
        const bw = isLand ? 520 : 620;
        const bh = isLand ? 168 : 196;
        ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(10,16,32,0.88)';
        rrect(ctx, -bw / 2, -bh / 2, bw, bh, 28);
        ctx.fill();
        ctx.strokeStyle = theme.successInk;
        ctx.lineWidth = 5;
        ctx.stroke();

        text(ctx, 'ESCAPED!', 0, -28, isLand ? 58 : 70, theme.successInk, { weight: 900 });
        text(ctx, `${finalEscapeT.toFixed(2)}s · ${curBounces} BOUNCES`, 0, 42, isLand ? 30 : 34, theme.ink, { weight: 800 });
        ctx.restore();
      }

      // Clean HUD panel (safe zones for 9:16 Shorts & crisp sidebar card for 16:9)
      const ringsLeft = Math.max(0, N - curActive);
      const speedRatio = 1 + Math.min(curActive, N) * 0.16;

      if (isLand) {
        // Left compact status card
        ctx.save();
        ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.72)' : 'rgba(10,16,32,0.58)';
        rrect(ctx, 72, 340, 360, 290, 24);
        ctx.fill();
        ctx.strokeStyle = theme.muted;
        ctx.lineWidth = 2;
        ctx.stroke();

        text(ctx, 'RINGS LEFT', 252, 396, 22, theme.subInk, { weight: 800 });
        text(ctx, escaped ? '0' : String(ringsLeft), 252, 476, 92, escaped ? theme.successInk : theme.ink, { weight: 900 });
        text(ctx, escaped ? 'ALL SHATTERED' : ringsLeft === 1 ? 'FINAL RING!' : `${speedRatio.toFixed(2)}× SPEED`, 252, 560, 26, escaped ? theme.successInk : theme.accentInk, { weight: 800 });
        text(ctx, `BOUNCES  ${curBounces}`, 252, 602, 22, theme.subInk, { weight: 700 });
        ctx.restore();
      } else {
        // Portrait bottom readout (cleanly above Shorts caption zone)
        const hudY = 1458;
        const dotStep = Math.min(72, 420 / N);
        const dotStartX = cx - ((N - 1) * dotStep) / 2;
        for (let i = 0; i < N; i++) {
          const isBroken = t >= rings[i].brokenT;
          const dxDot = dotStartX + i * dotStep;
          ctx.save();
          if (isBroken) {
            ctx.fillStyle = theme.successInk;
            ctx.beginPath();
            ctx.arc(dxDot, hudY, 13, 0, TAU);
            ctx.fill();
            text(ctx, '✓', dxDot, hudY + 1, 16, theme.isLight ? '#FFFFFF' : '#081018', { weight: 900 });
          } else {
            ctx.strokeStyle = rings[i].color;
            ctx.lineWidth = i === curActive ? 6 : 4;
            ctx.beginPath();
            ctx.arc(dxDot, hudY, i === curActive ? 17 : 13, 0, TAU);
            ctx.stroke();
          }
          ctx.restore();
        }

        const headline = escaped
          ? `ALL ${N} RINGS SHATTERED`
          : ringsLeft === 1
            ? 'FINAL RING!'
            : `${ringsLeft} ${ringsLeft === 1 ? 'RING' : 'RINGS'} LEFT`;
        const headColor = escaped ? theme.successInk : ringsLeft === 1 ? theme.accentInk : theme.ink;
        text(ctx, headline, cx, hudY + 68, 48, headColor, { weight: 900 });

        const bounceLabel = curBounces === 1 ? '1 BOUNCE' : `${curBounces} BOUNCES`;
        const sub = escaped
          ? `TIME ${finalEscapeT.toFixed(1)}s · ${curBounces} TOTAL ${curBounces === 1 ? 'BOUNCE' : 'BOUNCES'}`
          : `${bounceLabel} · ${speedRatio.toFixed(2)}× SPEED · ${voice.toUpperCase()}`;
        text(ctx, sub, cx, hudY + 124, 28, theme.subInk, { weight: 700 });
      }
    },
  };
};
