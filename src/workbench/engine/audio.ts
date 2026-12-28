import type { AudioEvent } from './types.ts';
import { clamp } from './util.ts';

export const SR = 44100;

export function synth(events: AudioEvent[], duration: number, echo = true) {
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
    let len = 0.5;
    switch (e.voice) {
      case 'marimba': len = 0.95; break;
      case 'bell': len = 1.85; break;
      case 'pluck': len = 0.9; break;
      case 'kalimba': len = 1.15; break;
      case 'celesta': len = 1.6; break;
      case 'rhodes': len = 1.45; break;
      case 'pizzicato': len = 0.72; break;
      case 'click': len = 0.055; break;
      case 'blip': len = 0.24; break;
      case 'thud': len = 0.5; break;
      case 'pad': len = e.d ?? 3.2; break;
      case 'tick': len = 0.045; break;
      case 'billiard': len = 0.28; break;
      case 'pingpong': len = 0.22; break;
      case 'tennis': len = 0.34; break;
    }
    const cnt = Math.min(Math.floor(len * SR), n - start);
    const d = e.d ?? 3;
    const velBright = clamp(0.65 + v * 0.45, 0.55, 1.15);

    for (let i = 0; i < cnt; i++) {
      const tt = i / SR;
      let sL = 0;
      let sR = 0;
      let stereoSplit = false;

      switch (e.voice) {
        case 'marimba': {
          const atk = Math.min(1, tt * 900);
          const thock = Math.sin(w * 0.5 * i) * Math.exp(-95 * tt) * 0.22;
          const body =
            Math.sin(w * i) * Math.exp(-4.6 * tt) +
            0.34 * velBright * Math.sin(w * 3.98 * i) * Math.exp(-22 * tt) +
            0.11 * velBright * Math.sin(w * 9.15 * i) * Math.exp(-58 * tt);
          sL = (body + thock) * 0.58 * atk;
          break;
        }
        case 'bell': {
          stereoSplit = true;
          const atk = Math.min(1, tt * 850);
          const coreL =
            Math.sin(w * 0.999 * i) * Math.exp(-2.6 * tt) +
            0.36 * Math.sin(w * 2.004 * i) * Math.exp(-4.4 * tt) +
            0.2 * velBright * Math.sin(w * 3.01 * i) * Math.exp(-6.8 * tt) +
            0.14 * velBright * Math.sin(w * 4.21 * i) * Math.exp(-9.5 * tt);
          const coreR =
            Math.sin(w * 1.001 * i) * Math.exp(-2.6 * tt) +
            0.36 * Math.sin(w * 1.996 * i) * Math.exp(-4.4 * tt) +
            0.2 * velBright * Math.sin(w * 2.99 * i) * Math.exp(-6.8 * tt) +
            0.14 * velBright * Math.sin(w * 4.19 * i) * Math.exp(-9.5 * tt);
          sL = coreL * 0.48 * atk;
          sR = coreR * 0.48 * atk;
          break;
        }
        case 'pluck': {
          const atk = Math.min(1, tt * 950);
          const snap = rnd() * Math.exp(-tt * 420) * 0.12 * velBright;
          sL =
            (Math.sin(w * i) * Math.exp(-5.2 * tt) +
              0.46 * Math.sin(w * 2 * i) * Math.exp(-8.2 * tt) +
              0.24 * velBright * Math.sin(w * 3 * i) * Math.exp(-12.5 * tt) +
              0.12 * velBright * Math.sin(w * 4 * i) * Math.exp(-18 * tt) +
              snap) *
            0.56 *
            atk;
          break;
        }
        case 'kalimba': {
          const atk = Math.min(1, tt * 750);
          const thumb = Math.sin(w * 0.5 * i) * Math.exp(-65 * tt) * 0.16;
          sL =
            (Math.sin(w * i) * Math.exp(-3.8 * tt) +
              0.28 * velBright * Math.sin(w * 2.76 * i) * Math.exp(-16 * tt) +
              0.11 * velBright * Math.sin(w * 5.42 * i) * Math.exp(-38 * tt) +
              thumb) *
            0.65 *
            atk;
          break;
        }
        case 'celesta': {
          stereoSplit = true;
          const atk = Math.min(1, tt * 1050);
          const cL =
            Math.sin(w * 0.9992 * i) * Math.exp(-3.1 * tt) +
            0.42 * Math.sin(w * 2.001 * i) * Math.exp(-5.2 * tt) +
            0.16 * velBright * Math.sin(w * 3.98 * i) * Math.exp(-13 * tt);
          const cR =
            Math.sin(w * 1.0008 * i) * Math.exp(-3.1 * tt) +
            0.42 * Math.sin(w * 1.999 * i) * Math.exp(-5.2 * tt) +
            0.16 * velBright * Math.sin(w * 4.02 * i) * Math.exp(-13 * tt);
          sL = cL * 0.5 * atk;
          sR = cR * 0.5 * atk;
          break;
        }
        case 'rhodes': {
          stereoSplit = true;
          const atk = Math.min(1, tt * 600);
          const tremL = 1 + 0.09 * Math.sin(TWO_PI * 4.1 * tt);
          const tremR = 1 + 0.09 * Math.sin(TWO_PI * 4.1 * tt + 0.9);
          const tine = 0.28 * velBright * Math.sin(w * 4.01 * i) * Math.exp(-20 * tt);
          const bodyL = Math.sin(w * 0.999 * i) * Math.exp(-2.5 * tt) + 0.25 * Math.sin(w * 2 * i) * Math.exp(-5.0 * tt) + tine;
          const bodyR = Math.sin(w * 1.001 * i) * Math.exp(-2.5 * tt) + 0.25 * Math.sin(w * 2 * i) * Math.exp(-5.0 * tt) + tine;
          sL = bodyL * tremL * 0.52 * atk;
          sR = bodyR * tremR * 0.52 * atk;
          break;
        }
        case 'pizzicato':
          sL =
            (Math.sin(w * i) * Math.exp(-7.8 * tt) +
              0.48 * Math.sin(w * 2.0 * i) * Math.exp(-13 * tt) +
              0.24 * velBright * Math.sin(w * 3.0 * i) * Math.exp(-22 * tt) +
              rnd() * Math.exp(-tt * 380) * 0.22) *
            0.62 *
            Math.min(1, tt * 1000);
          break;
        case 'click':
          sL = Math.sin(w * i) * Math.exp(-tt * 340) * 0.72 + rnd() * Math.exp(-tt * 880) * 0.48;
          break;
        case 'blip':
          sL = (Math.sin(w * i) * 0.62 + 0.22 * Math.sin(2 * w * i)) * Math.exp(-tt * 15) * Math.min(1, tt * 450);
          break;
        case 'thud':
          sL = Math.sin((TWO_PI * e.f * (1 - Math.exp(-4.4 * tt))) / 4.4 + 0.5) * Math.exp(-tt * 11) * 0.92;
          break;
        case 'pad': {
          stereoSplit = true;
          const env = Math.max(0, Math.min(1, tt / 0.55, (d - tt) / 0.85));
          const breathe = 0.85 + 0.15 * Math.sin(TWO_PI * 0.28 * tt);
          sL =
            (Math.sin(w * 0.9982 * i) +
              0.48 * Math.sin(w * 2.002 * i) +
              0.22 * Math.sin(w * 1.498 * i) +
              0.16 * Math.sin(w * 3.005 * i)) *
            env *
            breathe *
            0.19;
          sR =
            (Math.sin(w * 1.0018 * i) +
              0.48 * Math.sin(w * 1.998 * i) +
              0.22 * Math.sin(w * 1.502 * i) +
              0.16 * Math.sin(w * 2.995 * i)) *
            env *
            breathe *
            0.19;
          break;
        }
        case 'tick':
          sL = rnd() * Math.exp(-tt * 500) * 0.4 + Math.sin(w * i) * Math.exp(-tt * 150) * 0.42;
          break;
        case 'billiard': {
          // Crisp phenolic resin clack + tuned glassy harmonic ring so melodies stay recognizable
          const atk = Math.min(1, tt * 1800);
          const crack = rnd() * Math.exp(-tt * 520) * 0.55;
          const resin =
            Math.sin(w * 2.71 * i) * Math.exp(-tt * 58) * 0.32 +
            Math.sin(w * 4.18 * i) * Math.exp(-tt * 95) * 0.24;
          const pitched =
            Math.sin(w * i) * Math.exp(-tt * 11) * 0.42 +
            Math.sin(w * 2 * i) * Math.exp(-tt * 22) * 0.22;
          sL = (crack + resin + pitched) * 0.72 * atk;
          break;
        }
        case 'pingpong': {
          // Hollow lightweight celluloid "tok-ping" with slight pitch-bend up
          const atk = Math.min(1, tt * 2200);
          const bend = 1 + 0.08 * (1 - Math.exp(-tt * 42));
          const pop = rnd() * Math.exp(-tt * 650) * 0.35;
          const hollow =
            Math.sin(w * bend * i) * Math.exp(-tt * 16) * 0.58 +
            Math.sin(w * 1.92 * i) * Math.exp(-tt * 34) * 0.32 +
            Math.sin(w * 3.1 * i) * Math.exp(-tt * 64) * 0.16;
          sL = (pop + hollow) * 0.76 * atk;
          break;
        }
        case 'tennis': {
          // Hollow rubber bounce + soft fuzzy string brush
          const atk = Math.min(1, tt * 900);
          const drop = 1 - 0.14 * (1 - Math.exp(-tt * 18));
          const thump = Math.sin(w * drop * i) * Math.exp(-tt * 9.5) * 0.68;
          const overtone = Math.sin(w * 2.02 * i) * Math.exp(-tt * 20) * 0.24;
          const fuzz = rnd() * Math.exp(-tt * 140) * 0.28 * velBright;
          sL = (thump + overtone + fuzz) * 0.7 * atk;
          break;
        }
      }

      if (!stereoSplit) sR = sL;
      L[start + i] += sL * v * gl;
      R[start + i] += sR * v * gr;
    }
  }
  if (echo) {
    // Multi-tap cross-coupled stereo spatial ambience tail
    const d1 = Math.floor(0.165 * SR);
    const d2 = Math.floor(0.245 * SR);
    const d3 = Math.floor(0.37 * SR);
    for (let i = d1; i < n; i++) {
      L[i] += 0.13 * R[i - d1];
      R[i] += 0.13 * L[i - d1];
    }
    for (let i = d2; i < n; i++) {
      L[i] += 0.095 * L[i - d2];
      R[i] += 0.095 * R[i - d2];
    }
    for (let i = d3; i < n; i++) {
      L[i] += 0.055 * R[i - d3];
      R[i] += 0.055 * L[i - d3];
    }
  }
  // Fast single-pass peak-envelope leveling so sudden 20+ note chord bursts
  // compress smoothly without forcing the whole track's RMS gain down.
  let env = 0;
  for (let i = 0; i < n; i++) {
    const abs = Math.max(Math.abs(L[i]), Math.abs(R[i]));
    env = abs > env ? env * 0.94 + abs * 0.06 : env * 0.99985;
    if (env > 0.75) {
      const atten = 1 / (1 + (env - 0.75) * 0.85);
      L[i] *= atten;
      R[i] *= atten;
    }
  }
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const l = L[i];
    const r = R[i];
    peak = Math.max(peak, Math.abs(l), Math.abs(r));
    sumSq += l * l + r * r;
  }
  const rms = n > 0 ? Math.sqrt(sumSq / (2 * n)) : 0;
  const linearGain = peak > 0 ? 0.88 / peak : 1;
  const rmsGain = rms > 1e-5 ? 0.22 / rms : linearGain;
  const preGain = Math.min(rmsGain, linearGain * 4.5, 5.5);
  const fadeIn = Math.max(1, Math.floor(0.008 * SR));
  const fadeOut = Math.max(1, Math.floor(0.25 * SR));
  for (let i = 0; i < n; i++) {
    let f = i < fadeIn ? i / fadeIn : 1;
    if (i > n - fadeOut) f *= (n - i) / fadeOut;
    L[i] = Math.tanh(L[i] * preGain) * 0.9 * f;
    R[i] = Math.tanh(R[i] * preGain) * 0.9 * f;
  }
  return { L, R };
}

export function makeAudioBuffer(events: AudioEvent[], duration: number, echo = true): AudioBuffer {
  const { L, R } = synth(events, duration, echo);
  const ab = new AudioBuffer({ numberOfChannels: 2, length: L.length, sampleRate: SR });
  ab.copyToChannel(L, 0);
  ab.copyToChannel(R, 1);
  return ab;
}
