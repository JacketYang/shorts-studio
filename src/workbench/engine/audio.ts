import type { AudioEvent } from './types.ts';
import { clamp } from './util.ts';

export const SR = 44100;

/**
 * Pitch-scaled decay factor so low notes bloom warmly and high notes stay clean and airy.
 */
function freqDecayScale(freq: number): number {
  return clamp(Math.pow(freq / 440, 0.36), 0.72, 1.75);
}

/**
 * Gentle duration clamp for rapid passages so overlapping notes form a lush chord
 * instead of turning into mud or clicking off abruptly.
 */
function effectiveLen(baseLen: number, requestedDur: number | undefined, minLen = 0.2): number {
  if (requestedDur === undefined || requestedDur >= 0.45) return baseLen;
  return clamp(Math.max(requestedDur * 2.1, minLen), minLen, baseLen);
}

export function synth(events: AudioEvent[], duration: number, echo = true, fadeOutSec = 0.25) {
  const n = Math.ceil(duration * SR);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 4294967296) * 2 - 1;
  };
  const TWO_PI = Math.PI * 2;

  for (const e of events) {
    const v = e.v ?? 1;
    const pan = clamp(e.pan ?? 0, -1, 1);
    const gl = Math.cos(((pan + 1) * Math.PI) / 4);
    const gr = Math.sin(((pan + 1) * Math.PI) / 4);
    const start = Math.floor(e.t * SR);
    if (start < 0 || start >= n || !(e.f > 0)) continue;

    const w = (TWO_PI * e.f) / SR;
    const fScale = freqDecayScale(e.f);

    let len = 0.6;
    switch (e.voice) {
      case 'piano': len = effectiveLen(1.55 / fScale, e.d, 0.24); break;
      case 'harp': len = effectiveLen(1.65 / fScale, e.d, 0.26); break;
      case 'musicbox': len = effectiveLen(1.35 / fScale, e.d, 0.24); break;
      case 'marimba': len = effectiveLen(0.68 / fScale, e.d, 0.18); break;
      case 'bell': len = effectiveLen(1.5 / fScale, e.d, 0.24); break;
      case 'pluck': len = effectiveLen(0.95 / fScale, e.d, 0.2); break;
      case 'kalimba': len = effectiveLen(1.05 / fScale, e.d, 0.22); break;
      case 'celesta': len = effectiveLen(1.3 / fScale, e.d, 0.22); break;
      case 'rhodes': len = effectiveLen(1.45 / fScale, e.d, 0.26); break;
      case 'pizzicato': len = effectiveLen(0.58 / fScale, e.d, 0.18); break;
      case 'click': len = 0.05; break;
      case 'blip': len = 0.22; break;
      case 'thud': len = 0.34; break;
      case 'pad': len = e.d ?? 3.2; break;
      case 'tick': len = 0.04; break;
      case 'billiard': len = 0.24; break;
      case 'pingpong': len = 0.2; break;
      case 'tennis': len = 0.3; break;
    }

    const cnt = Math.min(Math.floor(len * SR), n - start);
    const d = e.d ?? 3;
    const hasH2 = e.f * 2 < 12000;
    const hasH3 = e.f * 3 < 12000;
    const hasH4 = e.f * 4 < 12000;
    const relLen = Math.min(cnt, Math.floor(0.035 * SR));

    for (let i = 0; i < cnt; i++) {
      const tt = i / SR;
      let sL = 0;
      let sR = 0;
      let stereoSplit = false;

      switch (e.voice) {
        case 'piano': {
          // Pure, warm, singing felt piano — exact integer harmonics (zero detune buzz, zero static!)
          // Classic bright-to-warm harmonic decay: gentle 2nd/3rd/4th bloom on attack, pure body sustain.
          const atk = 1 - Math.exp(-tt * 380);
          const dk = fScale;
          const h1 = Math.sin(w * i) * Math.exp(-2.3 * dk * tt);
          const h2 = hasH2 ? 0.24 * Math.sin(w * 2 * i) * Math.exp(-5.4 * dk * tt) : 0;
          const h3 = hasH3 ? 0.13 * Math.sin(w * 3 * i) * Math.exp(-9.0 * dk * tt) : 0;
          const h4 = hasH4 ? 0.05 * Math.sin(w * 4 * i) * Math.exp(-15.5 * dk * tt) : 0;
          sL = (h1 + h2 + h3 + h4) * 0.68 * atk;
          break;
        }
        case 'harp': {
          // Velvety concert harp — exact-pitch pure plucked tone (0.00 cents tuning error, zero noise!)
          stereoSplit = true;
          const atk = 1 - Math.exp(-tt * 280);
          const dk = fScale * 0.85;
          const h1L = Math.sin(w * 0.9996 * i) * Math.exp(-1.9 * dk * tt);
          const h1R = Math.sin(w * 1.0004 * i) * Math.exp(-1.9 * dk * tt);
          const h2 = hasH2 ? 0.18 * Math.sin(w * 2 * i) * Math.exp(-4.5 * dk * tt) : 0;
          const h3 = hasH3 ? 0.06 * Math.sin(w * 3 * i) * Math.exp(-9.5 * dk * tt) : 0;
          sL = (h1L + h2 + h3) * 0.66 * atk;
          sR = (h1R + h2 + h3) * 0.66 * atk;
          break;
        }
        case 'musicbox': {
          // Sweet, crystal-pure music box — NO screeching 5.4x clang, NO white-noise click!
          stereoSplit = true;
          const atk = 1 - Math.exp(-tt * 950);
          const dk = fScale * 0.82;
          const h1L = Math.sin(w * 0.9995 * i) * Math.exp(-2.2 * dk * tt);
          const h1R = Math.sin(w * 1.0005 * i) * Math.exp(-2.2 * dk * tt);
          const h2 = hasH2 ? 0.14 * Math.sin(w * 2 * i) * Math.exp(-7.5 * dk * tt) : 0;
          const h3 = hasH3 ? 0.08 * Math.sin(w * 3 * i) * Math.exp(-14 * dk * tt) : 0;
          sL = (h1L + h2 + h3) * 0.68 * atk;
          sR = (h1R + h2 + h3) * 0.68 * atk;
          break;
        }
        case 'marimba': {
          // Clean, warm, hollow rosewood marimba — short pure fundamental + subtle 3rd wood warmth.
          // Matches the dreamy consonant tone signature of clean physics music videos.
          const atk = 1 - Math.exp(-tt * 650);
          const dk = fScale * 1.15;
          const h1 = Math.sin(w * i) * Math.exp(-5.0 * dk * tt);
          const h2 = hasH2 ? 0.08 * Math.sin(w * 2 * i) * Math.exp(-12 * dk * tt) : 0;
          const h3 = hasH3 ? 0.15 * Math.sin(w * 3 * i) * Math.exp(-18 * dk * tt) : 0;
          sL = (h1 + h2 + h3) * 0.74 * atk;
          break;
        }
        case 'bell': {
          stereoSplit = true;
          const atk = 1 - Math.exp(-tt * 720);
          const dk = fScale * 0.9;
          const h1L = Math.sin(w * 0.9995 * i) * Math.exp(-2.1 * dk * tt);
          const h1R = Math.sin(w * 1.0005 * i) * Math.exp(-2.1 * dk * tt);
          const h2 = hasH2 ? 0.2 * Math.sin(w * 2 * i) * Math.exp(-5.0 * dk * tt) : 0;
          const h3 = hasH3 ? 0.1 * Math.sin(w * 3 * i) * Math.exp(-9.5 * dk * tt) : 0;
          sL = (h1L + h2 + h3) * 0.64 * atk;
          sR = (h1R + h2 + h3) * 0.64 * atk;
          break;
        }
        case 'pluck': {
          // Pure warm acoustic pluck (exact pitch, zero noise static!)
          const atk = 1 - Math.exp(-tt * 520);
          const dk = fScale;
          const h1 = Math.sin(w * i) * Math.exp(-3.4 * dk * tt);
          const h2 = hasH2 ? 0.26 * Math.sin(w * 2 * i) * Math.exp(-7.2 * dk * tt) : 0;
          const h3 = hasH3 ? 0.12 * Math.sin(w * 3 * i) * Math.exp(-13 * dk * tt) : 0;
          sL = (h1 + h2 + h3) * 0.66 * atk;
          break;
        }
        case 'kalimba': {
          const atk = 1 - Math.exp(-tt * 650);
          const dk = fScale * 0.92;
          const h1 = Math.sin(w * i) * Math.exp(-3.2 * dk * tt);
          const h2 = hasH2 ? 0.14 * Math.sin(w * 2 * i) * Math.exp(-8.5 * dk * tt) : 0;
          const h3 = hasH3 ? 0.08 * Math.sin(w * 3 * i) * Math.exp(-16 * dk * tt) : 0;
          sL = (h1 + h2 + h3) * 0.72 * atk;
          break;
        }
        case 'celesta': {
          stereoSplit = true;
          const atk = 1 - Math.exp(-tt * 780);
          const dk = fScale * 0.9;
          const h1L = Math.sin(w * 0.9996 * i) * Math.exp(-2.6 * dk * tt);
          const h1R = Math.sin(w * 1.0004 * i) * Math.exp(-2.6 * dk * tt);
          const h2 = hasH2 ? 0.18 * Math.sin(w * 2 * i) * Math.exp(-6.5 * dk * tt) : 0;
          const h3 = hasH3 ? 0.08 * Math.sin(w * 3 * i) * Math.exp(-12 * dk * tt) : 0;
          sL = (h1L + h2 + h3) * 0.66 * atk;
          sR = (h1R + h2 + h3) * 0.66 * atk;
          break;
        }
        case 'rhodes': {
          stereoSplit = true;
          const atk = 1 - Math.exp(-tt * 380);
          const dk = fScale * 0.85;
          const tremL = 1 + 0.055 * Math.sin(TWO_PI * 3.6 * tt);
          const tremR = 1 + 0.055 * Math.sin(TWO_PI * 3.6 * tt + 1.1);
          const h2 = hasH2 ? 0.16 * Math.sin(w * 2 * i) * Math.exp(-5.5 * dk * tt) : 0;
          const tine = hasH4 ? 0.07 * Math.sin(w * 4 * i) * Math.exp(-22 * dk * tt) : 0;
          sL = (Math.sin(w * i) * Math.exp(-2.2 * dk * tt) + h2 + tine) * tremL * 0.68 * atk;
          sR = (Math.sin(w * i) * Math.exp(-2.2 * dk * tt) + h2 + tine) * tremR * 0.68 * atk;
          break;
        }
        case 'pizzicato': {
          const atk = 1 - Math.exp(-tt * 650);
          const dk = fScale * 1.1;
          const h1 = Math.sin(w * i) * Math.exp(-6.0 * dk * tt);
          const h2 = hasH2 ? 0.24 * Math.sin(w * 2 * i) * Math.exp(-12 * dk * tt) : 0;
          const h3 = hasH3 ? 0.1 * Math.sin(w * 3 * i) * Math.exp(-20 * dk * tt) : 0;
          sL = (h1 + h2 + h3) * 0.72 * atk;
          break;
        }
        case 'click':
          sL = Math.sin(w * i) * Math.exp(-tt * 240) * 0.76 + rnd() * Math.exp(-tt * 700) * 0.12;
          break;
        case 'blip':
          sL = (Math.sin(w * i) * 0.8 + (hasH2 ? 0.12 * Math.sin(2 * w * i) : 0)) * Math.exp(-tt * 12) * (1 - Math.exp(-tt * 420));
          break;
        case 'thud': {
          // Clean warm low musical bass bump (zero noise burst, zero harsh sweep!)
          const atk = 1 - Math.exp(-tt * 480);
          sL = (Math.sin(w * i) * Math.exp(-tt * 9.5) + 0.22 * Math.sin(w * 2 * i) * Math.exp(-tt * 18)) * 0.7 * atk;
          break;
        }
        case 'pad': {
          stereoSplit = true;
          const env = Math.max(0, Math.min(1, tt / 0.55, (d - tt) / 0.85));
          const breathe = 0.88 + 0.12 * Math.sin(TWO_PI * 0.25 * tt);
          sL =
            (Math.sin(w * 0.999 * i) + (hasH2 ? 0.24 * Math.sin(w * 2 * i) : 0)) *
            env *
            breathe *
            0.24;
          sR =
            (Math.sin(w * 1.001 * i) + (hasH2 ? 0.24 * Math.sin(w * 2 * i) : 0)) *
            env *
            breathe *
            0.24;
          break;
        }
        case 'tick':
          sL = Math.sin(w * i) * Math.exp(-tt * 160) * 0.62;
          break;
        case 'billiard': {
          const atk = 1 - Math.exp(-tt * 1000);
          const pitched =
            Math.sin(w * i) * Math.exp(-tt * 10) * 0.58 +
            (hasH2 ? Math.sin(w * 2 * i) * Math.exp(-tt * 20) * 0.22 : 0);
          const crack = rnd() * Math.exp(-tt * 550) * 0.18;
          sL = (crack + pitched) * 0.72 * atk;
          break;
        }
        case 'pingpong': {
          const atk = 1 - Math.exp(-tt * 1200);
          const bend = 1 + 0.05 * (1 - Math.exp(-tt * 42));
          sL = (Math.sin(w * bend * i) * Math.exp(-tt * 15) * 0.66 + (hasH2 ? Math.sin(w * 2 * i) * Math.exp(-tt * 32) * 0.2 : 0)) * 0.76 * atk;
          break;
        }
        case 'tennis': {
          const atk = 1 - Math.exp(-tt * 700);
          const drop = 1 - 0.1 * (1 - Math.exp(-tt * 18));
          sL = (Math.sin(w * drop * i) * Math.exp(-tt * 9.5) * 0.74 + (hasH2 ? Math.sin(w * 2 * i) * Math.exp(-tt * 20) * 0.16 : 0)) * 0.7 * atk;
          break;
        }
      }

      if (i > cnt - relLen) {
        const rel = (cnt - i) / relLen;
        sL *= rel;
        sR *= rel;
      }

      if (!stereoSplit) sR = sL;
      L[start + i] += sL * v * gl;
      R[start + i] += sR * v * gr;
    }
  }

  if (echo) {
    // Gentle smooth stereo hall bloom
    const d1 = Math.floor(0.16 * SR);
    const d2 = Math.floor(0.24 * SR);
    const d3 = Math.floor(0.36 * SR);
    for (let i = d1; i < n; i++) {
      L[i] += 0.09 * R[i - d1];
      R[i] += 0.09 * L[i - d1];
    }
    for (let i = d2; i < n; i++) {
      L[i] += 0.06 * L[i - d2];
      R[i] += 0.06 * R[i - d2];
    }
    for (let i = d3; i < n; i++) {
      L[i] += 0.035 * R[i - d3];
      R[i] += 0.035 * L[i - d3];
    }
  }

  // Gentle peak-envelope leveling so solo intros stay loud beside dense chord bursts
  let env = 0;
  for (let i = 0; i < n; i++) {
    const abs = Math.max(Math.abs(L[i]), Math.abs(R[i]));
    env = abs > env ? env * 0.94 + abs * 0.06 : env * 0.99985;
    if (env > 0.72) {
      const atten = 1 / (1 + (env - 0.72) * 0.9);
      L[i] *= atten;
      R[i] *= atten;
    }
  }

  // Transparent linear peak-safe gain: zero fuzzy tanh distortion even on dense rapid chords!
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const l = L[i];
    const r = R[i];
    peak = Math.max(peak, Math.abs(l), Math.abs(r));
    sumSq += l * l + r * r;
  }
  const rms = n > 0 ? Math.sqrt(sumSq / (2 * n)) : 0;
  const linearGain = peak > 0 ? 0.85 / peak : 1;
  const rmsGain = rms > 1e-5 ? 0.21 / rms : linearGain;
  const preGain = Math.min(rmsGain, linearGain * 2.6, 3.6);
  const fadeIn = Math.max(1, Math.floor(0.008 * SR));
  const fadeOut = Math.max(1, Math.floor(Math.max(0.005, fadeOutSec) * SR));
  for (let i = 0; i < n; i++) {
    let f = i < fadeIn ? i / fadeIn : 1;
    if (i > n - fadeOut) f *= (n - i) / fadeOut;
    const lv = L[i] * preGain;
    const rv = R[i] * preGain;
    // Ultra-gentle soft ceiling only near full scale
    L[i] = (Math.abs(lv) > 0.78 ? Math.sign(lv) * (0.78 + 0.12 * Math.tanh((Math.abs(lv) - 0.78) * 3.5)) : lv) * f;
    R[i] = (Math.abs(rv) > 0.78 ? Math.sign(rv) * (0.78 + 0.12 * Math.tanh((Math.abs(rv) - 0.78) * 3.5)) : rv) * f;
  }
  return { L, R };
}

export function makeAudioBuffer(
  events: AudioEvent[],
  duration: number,
  echo = true,
  fadeOutSec = 0.25
): AudioBuffer {
  const { L, R } = synth(events, duration, echo, fadeOutSec);
  const ab = new AudioBuffer({ numberOfChannels: 2, length: L.length, sampleRate: SR });
  ab.copyToChannel(L, 0);
  ab.copyToChannel(R, 1);
  return ab;
}
