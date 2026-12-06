import type { AudioEvent, Builder, Ctx, Theme } from '../engine/types.ts';
import { PORTRAIT_LAYOUT } from '../engine/types.ts';
import { TAU, clamp, drawHudCard, hsl, mulberry32, pal, rrect, scaleFreqs, text } from '../engine/util.ts';
import { ALGOS, runAlgo } from './sorting.ts';

/* ==========================================================================
 * 1. Dual-Column Sorting Race (Bubble vs Quick, Merge vs Insertion, etc.)
 * ========================================================================== */
export const buildSortRace: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';

  const leftAlgo: string = p.leftAlgo && ALGOS[p.leftAlgo] ? p.leftAlgo : 'bubble';
  const rightAlgo: string = p.rightAlgo && ALGOS[p.rightAlgo] ? p.rightAlgo : 'quick';
  const n: number = clamp(Math.round(p.n ?? 36), 16, 72);
  const dur: number = clamp(Number(p.dur ?? 28), 12, 30);
  const scaleIdx: number = p.scale ?? 0;
  const voice: AudioEvent['voice'] = p.voice ?? 'blip';

  const init = Array.from({ length: n }, (_, i) => i + 1);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(c.rng() * (i + 1));
    [init[i], init[j]] = [init[j], init[i]];
  }

  const leftOps = runAlgo(leftAlgo, init);
  const rightOps = runAlgo(rightAlgo, init);

  const prepAlgo = (ops: ReturnType<typeof runAlgo>) => {
    const snaps: Uint16Array[] = [Uint16Array.from(init)];
    const hls: Int16Array[] = [Int16Array.from([-1, -1])];
    const cmps: number[] = [0];
    const writes: number[] = [0];
    const arr = init.slice();
    let cc = 0;
    let wc = 0;
    for (let i = 0; i < ops.length; i++) {
      const [kind, a, b] = ops[i];
      if (kind === 1) {
        const tmp = arr[a];
        arr[a] = arr[b];
        arr[b] = tmp;
        wc++;
        hls.push(Int16Array.from([a, b]));
      } else if (kind === 2) {
        arr[a] = b;
        wc++;
        hls.push(Int16Array.from([a, -1]));
      } else {
        cc++;
        hls.push(Int16Array.from([a, b]));
      }
      snaps.push(Uint16Array.from(arr));
      cmps.push(cc);
      writes.push(wc);
    }
    return { snaps, hls, cmps, writes, opCount: ops.length };
  };

  const L = prepAlgo(leftOps);
  const R = prepAlgo(rightOps);

  const startDelay = 0.36;
  const raceWindow = Math.max(6, dur - 2.3);
  const slowOpCount = Math.max(L.opCount, R.opCount, 1);
  const opsPerSec = slowOpCount / raceWindow;
  const leftDoneT = startDelay + L.opCount / opsPerSec;
  const rightDoneT = startDelay + R.opCount / opsPerSec;
  const slowDoneT = Math.max(leftDoneT, rightDoneT);

  const winnerSide: 'left' | 'right' = L.opCount <= R.opCount ? 'left' : 'right';
  const fastDoneT = Math.min(leftDoneT, rightDoneT);
  const speedup = Math.max(1, (slowDoneT - startDelay) / Math.max(0.25, fastDoneT - startDelay));
  const fastName = ALGOS[winnerSide === 'left' ? leftAlgo : rightAlgo].label;
  const slowName = ALGOS[winnerSide === 'left' ? rightAlgo : leftAlgo].label;

  const sc = scaleFreqs(scaleIdx, 220, 20);
  const freq = (v: number) =>
    sc[clamp(Math.floor(((v - 1) / Math.max(1, n - 1)) * (sc.length - 1)), 0, sc.length - 1)];

  const audio: AudioEvent[] = [{ t: 0.08, f: 220, voice: 'pluck', v: 0.32, pan: 0 }];
  const pushRaceAudio = (
    prep: ReturnType<typeof prepAlgo>,
    doneT: number,
    pan: number,
    sweepVoice: AudioEvent['voice']
  ) => {
    const runT = doneT - startDelay;
    const stepDt = Math.max(0.032, runT / 220);
    for (let t = 0; t < runT; t += stepDt) {
      const idx = clamp(Math.floor(t * opsPerSec), 0, prep.opCount);
      const hi = prep.hls[idx][0];
      const val = hi >= 0 ? prep.snaps[idx][hi] : Math.ceil(n / 2);
      audio.push({ t: startDelay + t, f: freq(val), voice, v: 0.24, pan });
    }
    audio.push({ t: doneT, f: 110, voice: 'thud', v: 0.45, pan });
    for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 24))) {
      audio.push({
        t: doneT + 0.06 + (i / n) * 0.72,
        f: freq(i + 1),
        voice: sweepVoice,
        v: 0.36,
        pan,
      });
    }
  };
  pushRaceAudio(L, leftDoneT, -0.55, 'celesta');
  pushRaceAudio(R, rightDoneT, 0.55, 'pluck');
  audio.push({ t: slowDoneT + 0.82, f: sc[0], voice: 'rhodes', v: 0.32, pan: -0.25 });
  audio.push({ t: slowDoneT + 0.94, f: sc[Math.min(2, sc.length - 1)], voice: 'bell', v: 0.34, pan: 0.05 });
  audio.push({ t: slowDoneT + 1.08, f: sc[Math.min(4, sc.length - 1)], voice: 'bell', v: 0.38, pan: 0.25 });
  audio.push({ t: slowDoneT + 1.24, f: sc[Math.min(7, sc.length - 1)], voice: 'bell', v: 0.36, pan: 0 });

  const usePalette = theme.style === 'bauhaus' || theme.style === 'paper';

  const drawPanel = (
    ctx: Ctx,
    t: number,
    prep: ReturnType<typeof prepAlgo>,
    algoKey: string,
    doneT: number,
    isWinner: boolean,
    bx: number,
    by: number,
    bw: number,
    bh: number
  ) => {
    const info = ALGOS[algoKey];
    const active = t >= startDelay && t < doneT;
    const finished = t >= doneT;
    const opIdx =
      t < startDelay ? 0 : finished ? prep.opCount : clamp(Math.floor((t - startDelay) * opsPerSec), 0, prep.opCount);
    const arr = prep.snaps[opIdx];
    const h = prep.hls[opIdx];
    const swProg = finished ? clamp((t - doneT) / 0.8, 0, 1) * n : -1;

    ctx.save();
    ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.68)' : 'rgba(15,23,42,0.45)';
    rrect(ctx, bx, by, bw, bh, 22);
    ctx.fill();
    ctx.strokeStyle = finished && isWinner ? theme.successInk : theme.muted;
    ctx.lineWidth = finished && isWinner ? 4 : 2;
    ctx.stroke();

    const headerY = by + 44;
    text(ctx, info.label, bx + 28, headerY, isLand ? 34 : 38, theme.ink, { align: 'left', weight: 800 });
    const elapsed = t < startDelay ? 0 : Math.min(t, doneT) - startDelay;
    const badge = finished
      ? `${prep.cmps[opIdx]} cmp · ${elapsed.toFixed(1)}s ✓`
      : `${prep.cmps[opIdx]} cmp · ${elapsed.toFixed(1)}s`;
    text(ctx, badge, bx + bw - 28, headerY, isLand ? 24 : 28, finished ? theme.successInk : theme.accentInk, {
      align: 'right',
      weight: 700,
    });
    text(ctx, info.big, bx + 28, headerY + 38, 24, theme.subInk, { align: 'left', weight: 600 });

    const padX = 28;
    const plotX = bx + padX;
    const plotW = bw - padX * 2;
    const plotBottom = by + bh - 26;
    const plotH = bh - 126;
    const barW = plotW / n;

    for (let i = 0; i < n; i++) {
      const v = arr[i];
      const ht = Math.max(6, (v / n) * plotH);
      const isHot = active && (i === h[0] || i === h[1]);
      if (isHot) {
        ctx.fillStyle = theme.ink;
      } else if (finished && i <= swProg) {
        ctx.fillStyle = theme.successInk;
      } else if (usePalette) {
        ctx.fillStyle = pal(theme, Math.floor(((v - 1) / Math.max(1, n)) * theme.accent.length));
      } else {
        ctx.fillStyle = hsl((v / n) * 280, theme.isLight ? 72 : 84, theme.isLight ? 44 : 58);
      }
      ctx.fillRect(plotX + i * barW, plotBottom - ht, Math.max(2, barW - 2.5), ht);
    }
    ctx.restore();
  };

  return {
    duration: dur,
    audio,
    echo: false,
    draw(ctx, t) {
      if (isLand) {
        drawPanel(ctx, t, L, leftAlgo, leftDoneT, winnerSide === 'left', 72, 185, 856, 670);
        drawPanel(ctx, t, R, rightAlgo, rightDoneT, winnerSide === 'right', 992, 185, 856, 670);
      } else {
        drawPanel(ctx, t, L, leftAlgo, leftDoneT, winnerSide === 'left', 64, 368, 952, 545);
        drawPanel(ctx, t, R, rightAlgo, rightDoneT, winnerSide === 'right', 64, 946, 952, 545);
      }

      const showWinnerCard = t >= slowDoneT + 0.15;
      if (showWinnerCard) {
        const alpha = clamp((t - slowDoneT - 0.15) / 0.4, 0, 1);
        const fastSec = (fastDoneT - startDelay).toFixed(1);
        const slowSec = (slowDoneT - startDelay).toFixed(1);
        const footerY = isLand ? 935 : 1620;
        text(
          ctx,
          `${fastName} (${fastSec}s) vs ${slowName} (${slowSec}s)`,
          layout.w / 2,
          footerY - 38,
          isLand ? 38 : 44,
          theme.ink,
          { alpha }
        );
        text(
          ctx,
          `${speedup.toFixed(1)}× FASTER · VOTE NEXT RACE BELOW`,
          layout.w / 2,
          footerY + 26,
          isLand ? 30 : 34,
          theme.successInk,
          { alpha, weight: 700 }
        );
      } else {
        const footerY = isLand ? 935 : 1620;
        text(
          ctx,
          `SAME ${n} NUMBERS · SAME STEP SPEED`,
          layout.w / 2,
          footerY,
          isLand ? 32 : 38,
          theme.subInk,
          { weight: 700 }
        );
      }
    },
  };
};

/* ==========================================================================
 * 2. Polyphonic Canon Visualizer (1 Melody -> 3 Voices + Ground Bass)
 * ========================================================================== */
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const midiName = (m: number) => `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
const midiFreq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

interface CanonPresetData {
  keys: number[];
  bass: number[];
  melody: Array<[number, number]>; // [midi, beats]
  endChord: number[];
  label: string;
}

const CANON_PRESETS: Record<string, CanonPresetData> = {
  pachelbel: {
    keys: [64, 66, 67, 69, 71, 73, 74, 76, 78], // E4 .. F#5
    bass: [38, 33, 35, 30, 31, 26, 31, 33], // D A B F# G D G A
    melody: [
      [78, 2], [76, 2], [74, 2], [73, 2],
      [71, 2], [69, 2], [71, 2], [73, 2],
      [74, 1], [73, 1], [71, 1], [69, 1],
      [67, 1], [66, 1], [67, 1], [64, 1],
    ],
    endChord: [50, 62, 66, 69, 74],
    label: 'Pachelbel Canon in D',
  },
  frere: {
    keys: [60, 62, 64, 65, 67, 69, 71, 72], // C4 .. C5
    bass: [36, 43, 36, 43, 36, 43, 36, 43],
    melody: [
      [60, 1], [62, 1], [64, 1], [60, 1],
      [60, 1], [62, 1], [64, 1], [60, 1],
      [64, 1], [65, 1], [67, 2],
      [64, 1], [65, 1], [67, 2],
      [67, 0.5], [69, 0.5], [67, 0.5], [65, 0.5], [64, 1], [60, 1],
      [67, 0.5], [69, 0.5], [67, 0.5], [65, 0.5], [64, 1], [60, 1],
    ],
    endChord: [48, 60, 64, 67, 72],
    label: '3-Part Round Canon',
  },
};

export const buildCanon: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';

  const presetKey: string = p.preset && CANON_PRESETS[p.preset] ? p.preset : 'pachelbel';
  const preset = CANON_PRESETS[presetKey];
  const voicesCount = clamp(Math.round(p.voices ?? 3), 2, 4);
  const startAtBeat = 1; // lead-in 1 bass beat so onset is instant (~0.08s)
  const delayBeats = 8;
  const maxVoiceBeat = startAtBeat + delayBeats * (voicesCount - 1) + 26;
  const requestedDur = typeof p.dur === 'number' && Number.isFinite(p.dur) ? clamp(p.dur, 12, 45) : null;
  const beatSec =
    requestedDur !== null
      ? clamp((requestedDur - 2.2) / Math.max(12, maxVoiceBeat), 0.25, 0.95)
      : clamp(Number(p.beatSec ?? 0.58), 0.42, 0.72);
  const dur =
    requestedDur !== null
      ? clamp(requestedDur, 12, 45)
      : clamp(maxVoiceBeat * beatSec + 2.2, 22, 29.5);
  const totalBeats = Math.floor((dur - 1.8) / beatSec);

  const scaleIdx = typeof p.scale === 'number' && Number.isFinite(p.scale) ? ((Math.trunc(p.scale) % 8) + 8) % 8 : 0;
  const scaleModOffset = [0, 2, 5, -3, -2, -5, -9, 1][scaleIdx] ?? 0;
  const remapCanonMidi = (midi: number): number => {
    if (scaleIdx === 0) return midi;
    const base = midi + scaleModOffset;
    if (scaleIdx === 3 || scaleIdx === 6) {
      // Shift 3rd/6th degrees to create distinct minor/harmonic-minor color
      const rel = ((midi - (presetKey === 'pachelbel' ? 62 : 60)) % 12 + 12) % 12;
      if (rel === 4 || rel === 9 || (scaleIdx === 3 && rel === 11)) return base - 1;
    } else if (scaleIdx === 2 && ((midi - (presetKey === 'pachelbel' ? 62 : 60)) % 12 + 12) % 12 === 5) {
      return base + 1; // Lydian #4
    } else if (scaleIdx === 4 || scaleIdx === 7) {
      // Japanese Hirajoshi / Insen modal inflections
      const rel = ((midi - (presetKey === 'pachelbel' ? 62 : 60)) % 12 + 12) % 12;
      if (rel === 4 || rel === 9) return base - 1;
      if (scaleIdx === 7 && rel === 2) return base - 1;
    }
    return base;
  };

  const activeKeys = preset.keys.map(remapCanonMidi);
  const activeBass = preset.bass.map(remapCanonMidi);
  const activeEndChord = preset.endChord.map(remapCanonMidi);

  const keyIndex = new Map<number, number>();
  preset.keys.forEach((m, idx) => keyIndex.set(m, idx));

  const chosenVoice: AudioEvent['voice'] | null =
    typeof p.voice === 'string' && p.voice.trim() ? (p.voice.trim() as AudioEvent['voice']) : null;
  const voiceTimbres: AudioEvent['voice'][] = chosenVoice
    ? [
        chosenVoice,
        chosenVoice,
        chosenVoice === 'bell' ? 'celesta' : chosenVoice === 'click' ? 'marimba' : chosenVoice,
        chosenVoice,
      ]
    : ['marimba', 'pluck', 'bell', 'kalimba'];
  const bassVoice: AudioEvent['voice'] =
    chosenVoice === 'thud' || chosenVoice === 'pad' || chosenVoice === 'rhodes' ? chosenVoice : 'pluck';
  const voicePans = voicesCount === 2 ? [-0.35, 0.35] : voicesCount === 3 ? [-0.42, 0, 0.42] : [-0.48, -0.16, 0.16, 0.48];
  const voiceNames = ['VOICE 1', 'VOICE 2', 'VOICE 3', 'VOICE 4'];

  const audio: AudioEvent[] = [];
  const bassNotes: Array<{ t: number; beatIdx: number; midi: number }> = [];
  for (let b = 0; b < totalBeats; b++) {
    const t = 0.08 + b * beatSec;
    const midi = activeBass[b % activeBass.length];
    bassNotes.push({ t, beatIdx: b, midi });
    audio.push({ t, f: midiFreq(midi), voice: bassVoice, v: 0.34, pan: 0 });
  }

  interface CanonNote {
    voice: number;
    t: number;
    midi: number;
    keyIdx: number;
    prevKeyIdx: number;
    dur: number;
  }
  const canonNotes: CanonNote[] = [];

  for (let v = 0; v < voicesCount; v++) {
    const enterBeat = startAtBeat + v * delayBeats;
    let curBeat = enterBeat;
    let mi = 0;
    let prevKey = keyIndex.get(preset.melody[0][0]) ?? 0;
    while (curBeat * beatSec < dur - 2.0) {
      const [rawMidi, bLen] = preset.melody[mi % preset.melody.length];
      const midi = remapCanonMidi(rawMidi);
      const t = 0.08 + curBeat * beatSec;
      const kIdx = keyIndex.get(rawMidi) ?? 0;
      canonNotes.push({
        voice: v,
        t,
        midi,
        keyIdx: kIdx,
        prevKeyIdx: prevKey,
        dur: bLen * beatSec,
      });
      audio.push({
        t,
        f: midiFreq(midi),
        voice: voiceTimbres[v % voiceTimbres.length],
        v: v === 0 ? 0.56 : 0.48,
        pan: voicePans[v % voicePans.length],
      });
      prevKey = kIdx;
      curBeat += bLen;
      mi++;
    }
  }

  const endT = dur - 1.65;
  activeEndChord.forEach((m, idx) => {
    audio.push({
      t: endT + idx * 0.03,
      f: midiFreq(m),
      voice: chosenVoice ?? 'bell',
      v: 0.42,
      pan: (idx - 2) * 0.18,
    });
  });

  const K = preset.keys.length;
  const keyCoords = preset.keys.map((_, i) => {
    const frac = i / Math.max(1, K - 1);
    if (isLand) {
      return {
        x: 240 + frac * 1440,
        y: 725 - frac * 270,
      };
    }
    return {
      x: 130 + frac * 820,
      y: 1240 - frac * 540,
    };
  });
  const keyW = isLand ? 118 : 84;
  const keyH = isLand ? 136 : 120;

  return {
    duration: dur,
    audio,
    echo: true,
    draw(ctx, t) {
      // Draw stepped pitch keys
      for (let i = 0; i < K; i++) {
        const pt = keyCoords[i];
        let glow = 0;
        let hitColor = theme.accentInk;
        for (let ni = canonNotes.length - 1; ni >= 0; ni--) {
          const cn = canonNotes[ni];
          if (cn.keyIdx !== i) continue;
          const dt = t - cn.t;
          if (dt >= 0 && dt < 0.45) {
            glow = Math.max(glow, 1 - dt / 0.45);
            hitColor = pal(theme, cn.voice);
            break;
          }
        }
        ctx.save();
        ctx.fillStyle = glow > 0.15 ? hitColor : theme.isLight ? 'rgba(255,255,255,0.82)' : 'rgba(30,41,59,0.85)';
        ctx.globalAlpha = 0.85 + 0.15 * glow;
        rrect(ctx, pt.x - keyW / 2, pt.y - keyH / 2 + glow * 8, keyW, keyH, 16);
        ctx.fill();
        ctx.strokeStyle = glow > 0.1 ? hitColor : theme.muted;
        ctx.lineWidth = glow > 0.1 ? 4 : 2;
        ctx.stroke();
        text(
          ctx,
          midiName(activeKeys[i]),
          pt.x,
          pt.y + glow * 8,
          isLand ? 28 : 24,
          glow > 0.35 && !theme.isLight ? '#0f172a' : glow > 0.35 ? '#ffffff' : theme.ink,
          { weight: 800 }
        );
        ctx.restore();
      }

      // Draw active voice arcs & balls
      for (let v = 0; v < voicesCount; v++) {
        const vNotes = canonNotes.filter((n) => n.voice === v);
        let activeIdx = -1;
        for (let i = 0; i < vNotes.length; i++) {
          if (vNotes[i].t <= t) activeIdx = i;
          else break;
        }
        if (activeIdx < 0) continue;
        const cur = vNotes[activeIdx];
        const next = vNotes[activeIdx + 1];
        const col = pal(theme, v);

        if (next && next.t - cur.t > 0.05) {
          const s = clamp((t - cur.t) / (next.t - cur.t), 0, 1);
          const p0 = keyCoords[cur.keyIdx];
          const p1 = keyCoords[next.keyIdx];
          const lift = isLand ? 160 : 190;
          const bx = p0.x + (p1.x - p0.x) * s;
          const by = p0.y + (p1.y - p0.y) * s - lift * 4 * s * (1 - s) - keyH * 0.42;

          ctx.save();
          ctx.globalAlpha = 0.45;
          ctx.strokeStyle = col;
          ctx.lineWidth = 4;
          ctx.beginPath();
          for (let step = 0; step <= 16; step++) {
            const u = (step / 16) * s;
            const tx = p0.x + (p1.x - p0.x) * u;
            const ty = p0.y + (p1.y - p0.y) * u - lift * 4 * u * (1 - u) - keyH * 0.42;
            if (step === 0) ctx.moveTo(tx, ty);
            else ctx.lineTo(tx, ty);
          }
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(bx, by, 18, 0, TAU);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.restore();
        }
      }

      // Voice entry banner + active voices strip
      const currentBeat = Math.max(0, Math.floor((t - 0.08) / beatSec));
      let entryBanner = '';
      for (let v = 1; v < voicesCount; v++) {
        const enterBeat = startAtBeat + v * delayBeats;
        const enterT = 0.08 + enterBeat * beatSec;
        if (t >= enterT - 0.2 && t <= enterT + 2.6) {
          entryBanner = `${voiceNames[v]} ENTERS · +${v * delayBeats} BEATS`;
        }
      }

      const activeVoices = Array.from({ length: voicesCount }, (_, v) =>
        t >= 0.08 + (startAtBeat + v * delayBeats) * beatSec ? v + 1 : 0
      ).filter(Boolean).length;

      const bannerY = isLand ? 185 : 405;
      if (t >= endT - 0.2) {
        const a = clamp((t - (endT - 0.2)) / 0.5, 0, 1);
        text(ctx, `That's a canon.`, layout.w / 2, bannerY, isLand ? 50 : 62, theme.successInk, { alpha: a });
        text(ctx, `1 melody · ${voicesCount} voices · zero extra notes`, layout.w / 2, bannerY + 54, 30, theme.ink, { alpha: a, weight: 600 });
      } else if (entryBanner) {
        text(ctx, entryBanner, layout.w / 2, bannerY, isLand ? 42 : 46, theme.accentInk, { weight: 800 });
      } else {
        text(ctx, `${preset.label} · ${activeVoices}/${voicesCount} Voices Active`, layout.w / 2, bannerY, isLand ? 34 : 38, theme.subInk, { weight: 700 });
      }

      // 8-beat ground bass indicator bar at bottom
      const bassY = isLand ? 930 : 1560;
      const dotSpacing = isLand ? 78 : 74;
      const bassStartX = layout.w / 2 - ((activeBass.length - 1) * dotSpacing) / 2;
      text(ctx, 'GROUND BASS (8-BEAT LOOP)', layout.w / 2, bassY - 52, 26, theme.subInk, { weight: 700 });
      const activeBassIdx = currentBeat % activeBass.length;
      activeBass.forEach((bm, bi) => {
        const dx = bassStartX + bi * dotSpacing;
        const isNow = bi === activeBassIdx;
        ctx.save();
        ctx.fillStyle = isNow ? theme.accentInk : theme.muted;
        ctx.beginPath();
        ctx.arc(dx, bassY, isNow ? 20 : 13, 0, TAU);
        ctx.fill();
        text(
          ctx,
          midiName(bm).replace(/\d+$/, ''),
          dx,
          bassY + 38,
          22,
          isNow ? theme.ink : theme.subInk,
          { weight: isNow ? 800 : 600 }
        );
        ctx.restore();
      });
    },
  };
};

/* ==========================================================================
 * 3. Rock-Paper-Scissors Physics Arena (Deterministic Seed Battle)
 * ========================================================================== */
const FACTIONS = [
  { id: 0, label: 'ROCK', beats: 2, color: '#EF4444' },
  { id: 1, label: 'PAPER', beats: 0, color: '#3B82F6' },
  { id: 2, label: 'SCISSORS', beats: 1, color: '#F59E0B' },
] as const;

interface RpsSimResult {
  frames: Float32Array[]; // [x, y, type] * total
  counts: Uint16Array[]; // [r, p, s] per snap
  audio: AudioEvent[];
  winT: number;
  winner: number;
}

function simulateRpsBattle(
  seed: number,
  perFaction: number,
  dur: number,
  scaleIdx: number,
  voice: AudioEvent['voice']
): RpsSimResult {
  const rng = mulberry32(seed);
  const total = perFaction * 3;
  const x = new Float32Array(total);
  const y = new Float32Array(total);
  const vx = new Float32Array(total);
  const vy = new Float32Array(total);
  const kind = new Uint8Array(total);
  const boxR = 3.2;

  for (let i = 0; i < total; i++) {
    const k = i % 3;
    kind[i] = k;
    // Cluster loosely into 3 triangular corners to guarantee crisp mid-game tension
    const baseAng = (k * TAU) / 3 - Math.PI / 2;
    const cx = 50 + Math.cos(baseAng) * 24;
    const cy = 50 + Math.sin(baseAng) * 24;
    x[i] = clamp(cx + (rng() - 0.5) * 26, boxR + 2, 98 - boxR);
    y[i] = clamp(cy + (rng() - 0.5) * 26, boxR + 2, 98 - boxR);
    const a = rng() * TAU;
    const spd = 25 + rng() * 14;
    vx[i] = Math.cos(a) * spd;
    vy[i] = Math.sin(a) * spd;
  }

  const fps = 30;
  const substeps = 2;
  const dt = 1 / (fps * substeps);
  const totalSnaps = Math.floor(dur * fps);
  const frames: Float32Array[] = [];
  const counts: Uint16Array[] = [];
  const sc = scaleFreqs(scaleIdx, 293.66, 12);
  const audio: AudioEvent[] = [
    { t: 0.08, f: sc[0], voice, v: 0.4, pan: -0.2 },
  ];

  let winT = -1;
  let winner = -1;
  let lastConvertAudio = -1;
  let combo = 0;

  for (let s = 0; s <= totalSnaps; s++) {
    const snap = new Float32Array(total * 3);
    const cnt = new Uint16Array(3);
    for (let i = 0; i < total; i++) {
      snap[i * 3] = x[i];
      snap[i * 3 + 1] = y[i];
      snap[i * 3 + 2] = kind[i];
      cnt[kind[i]]++;
    }
    frames.push(snap);
    counts.push(cnt);

    const tSec = s / fps;
    if (winT < 0) {
      for (let f = 0; f < 3; f++) {
        if (cnt[f] === total) {
          winT = tSec;
          winner = f;
          break;
        }
      }
    }

    for (let sub = 0; sub < substeps; sub++) {
      for (let i = 0; i < total; i++) {
        x[i] += vx[i] * dt;
        y[i] += vy[i] * dt;
        if (x[i] < boxR) { x[i] = boxR; vx[i] = Math.abs(vx[i]); }
        else if (x[i] > 100 - boxR) { x[i] = 100 - boxR; vx[i] = -Math.abs(vx[i]); }
        if (y[i] < boxR) { y[i] = boxR; vy[i] = Math.abs(vy[i]); }
        else if (y[i] > 100 - boxR) { y[i] = 100 - boxR; vy[i] = -Math.abs(vy[i]); }
      }
      for (let i = 0; i < total; i++) {
        for (let j = i + 1; j < total; j++) {
          const dx = x[j] - x[i];
          const dy = y[j] - y[i];
          const dist2 = dx * dx + dy * dy;
          const minD = boxR * 1.95;
          if (dist2 > 0 && dist2 < minD * minD) {
            const dist = Math.sqrt(dist2);
            const nx = dx / dist;
            const ny = dy / dist;
            const overlap = (minD - dist) * 0.5;
            x[i] -= nx * overlap;
            y[i] -= ny * overlap;
            x[j] += nx * overlap;
            y[j] += ny * overlap;

            const dvx = vx[i] - vx[j];
            const dvy = vy[i] - vy[j];
            const vn = dvx * nx + dvy * ny;
            if (vn > 0) {
              vx[i] -= vn * nx;
              vy[i] -= vn * ny;
              vx[j] += vn * nx;
              vy[j] += vn * ny;
            }

            if (kind[i] !== kind[j]) {
              if (FACTIONS[kind[i]].beats === kind[j]) {
                kind[j] = kind[i];
              } else {
                kind[i] = kind[j];
              }
              if (tSec - lastConvertAudio >= 0.065) {
                audio.push({
                  t: tSec,
                  f: sc[(kind[i] * 3 + combo) % sc.length],
                  voice,
                  v: 0.3,
                  pan: clamp((x[i] / 100 - 0.5) * 1.4, -0.7, 0.7),
                });
                lastConvertAudio = tSec;
                combo = (combo + 1) % 7;
              }
            }
          }
        }
      }
    }
  }

  if (winner < 0) {
    const last = counts[counts.length - 1];
    winner = last[0] >= last[1] && last[0] >= last[2] ? 0 : last[1] >= last[2] ? 1 : 2;
    winT = Math.max(0.8, dur - 1.6);
  }

  // Sustain warm ambient pad across the entire battle so tension never drops silent mid-match
  audio.push({
    t: 0.08,
    f: sc[0] * 0.5,
    voice: 'pad',
    d: Math.max(3, winT + 0.6),
    v: 0.24,
  });

  // Celebratory rising arpeggio + resolving harmonic pad through the closing moment
  const winChord = [sc[0], sc[Math.min(2, sc.length - 1)], sc[Math.min(4, sc.length - 1)], sc[0] * 2];
  audio.push({
    t: Math.max(0.1, winT - 0.04),
    f: winChord[0],
    voice: 'pad',
    d: 2.1,
    v: 0.24,
    pan: 0,
  });
  winChord.forEach((f, idx) => {
    audio.push({
      t: winT + idx * 0.14,
      f,
      voice: idx === winChord.length - 1 ? 'bell' : voice,
      v: 0.44,
      pan: (idx - 1.5) * 0.25,
    });
  });
  audio.push({
    t: winT + 0.72,
    f: winChord[2],
    voice: 'rhodes',
    v: 0.36,
    pan: -0.18,
  });
  audio.push({
    t: winT + 1.05,
    f: winChord[3],
    voice: 'bell',
    v: 0.42,
    pan: 0.15,
  });

  return { frames, counts, audio, winT, winner };
}

function drawRpsToken(ctx: Ctx, cx: number, cy: number, r: number, kind: number, fill: string, isLight: boolean) {
  ctx.save();
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.28)' : 'rgba(255,255,255,0.65)';
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // Crisp vector glyph inside token (zero font/emoji dependency)
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineWidth = Math.max(2, r * 0.14);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (kind === 0) {
    // Rock: faceted polygon
    const pts = [
      [-0.44, 0.1],
      [-0.28, -0.38],
      [0.18, -0.44],
      [0.46, -0.06],
      [0.3, 0.4],
      [-0.22, 0.42],
    ];
    ctx.beginPath();
    pts.forEach(([px, py], idx) => (idx ? ctx.lineTo(cx + px * r, cy + py * r) : ctx.moveTo(cx + px * r, cy + py * r)));
    ctx.closePath();
    ctx.fill();
  } else if (kind === 1) {
    // Paper: sheet with corner fold lines
    rrect(ctx, cx - r * 0.36, cy - r * 0.44, r * 0.72, r * 0.88, r * 0.1);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.2, cy - r * 0.14);
    ctx.lineTo(cx + r * 0.2, cy - r * 0.14);
    ctx.moveTo(cx - r * 0.2, cy + r * 0.12);
    ctx.lineTo(cx + r * 0.2, cy + r * 0.12);
    ctx.stroke();
  } else {
    // Scissors: crossed blades + finger loops
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.24, cy + r * 0.24);
    ctx.lineTo(cx + r * 0.36, cy - r * 0.36);
    ctx.moveTo(cx - r * 0.24, cy - r * 0.24);
    ctx.lineTo(cx + r * 0.36, cy + r * 0.36);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx - r * 0.3, cy - r * 0.28, r * 0.14, 0, TAU);
    ctx.arc(cx - r * 0.3, cy + r * 0.28, r * 0.14, 0, TAU);
    ctx.stroke();
  }
  ctx.restore();
}

export const buildRps: Builder = (c, p) => {
  const theme = c.theme;
  const layout = c.layout ?? PORTRAIT_LAYOUT;
  const isLand = layout.kind === 'landscape';
  const perFaction = clamp(Math.round(p.perFaction ?? 25), 10, 35);
  const total = perFaction * 3;
  const dur = clamp(Number(p.dur ?? 28), 12, 30);
  const scaleIdx: number = p.scale ?? 0;
  const voice: AudioEvent['voice'] = p.voice ?? 'marimba';

  // Target total sweep near the climax [dur - 4.2s, dur - 1.8s] so there is never a multi-second silent tail
  const minWinT = Math.max(9.5, dur - 4.2);
  const maxWinT = dur - 1.8;
  const idealWinT = dur - 2.1;
  let best = simulateRpsBattle(c.seed, perFaction, dur, scaleIdx, voice);
  if (best.winT < minWinT || best.winT > maxWinT) {
    for (let offset = 1; offset <= 32; offset++) {
      const cand = simulateRpsBattle((c.seed + offset * 7919) >>> 0, perFaction, dur, scaleIdx, voice);
      if (cand.winT >= minWinT && cand.winT <= maxWinT) {
        best = cand;
        break;
      }
      if (Math.abs(cand.winT - idealWinT) < Math.abs(best.winT - idealWinT)) {
        best = cand;
      }
    }
  }

  // Never trail more than 2.0s after full sweep; trim duration tightly to the victory celebration
  const finalDur = clamp(Number((best.winT + 2.0).toFixed(2)), Math.min(dur, 12), dur);

  const arenaSize = isLand ? 684 : 900;
  const arenaX = isLand ? 618 : 90;
  const arenaY = isLand ? 192 : 480;
  const tokenR = (3.2 / 100) * arenaSize * 0.9;
  const fColors = [
    theme.accent[0] ?? FACTIONS[0].color,
    theme.accent[1] ?? FACTIONS[1].color,
    theme.accent[2] ?? FACTIONS[2].color,
  ];

  return {
    duration: finalDur,
    audio: best.audio.filter((ev) => ev.t <= finalDur - 0.05),
    echo: true,
    draw(ctx, t) {
      const snapIdx = clamp(Math.round(t * 30), 0, best.frames.length - 1);
      const snap = best.frames[snapIdx];
      const cnt = best.counts[snapIdx];

      // Stacked faction bar
      const barW = arenaSize;
      const barX = arenaX;
      const barY = isLand ? 148 : 395;
      const barH = 26;
      ctx.save();
      rrect(ctx, barX, barY, barW, barH, 13);
      ctx.clip();
      let curX = barX;
      for (let f = 0; f < 3; f++) {
        const fw = (cnt[f] / total) * barW;
        ctx.fillStyle = fColors[f];
        ctx.fillRect(curX, barY, fw + 1, barH);
        curX += fw;
      }
      ctx.restore();

      if (isLand) {
        // Left & Right widescreen faction HUD cards
        drawHudCard(ctx, theme, 90, 220, 460, 620, 'FACTION STANDINGS');
        FACTIONS.forEach((fac, fi) => {
          const fy = 335 + fi * 165;
          const pct = cnt[fi] / total;
          ctx.fillStyle = fColors[fi];
          ctx.beginPath();
          ctx.arc(136, fy, 16, 0, TAU);
          ctx.fill();
          text(ctx, fac.label, 168, fy, 30, theme.ink, { align: 'left', weight: 800 });
          text(ctx, `${cnt[fi]}`, 510, fy, 42, fColors[fi], { align: 'right', weight: 800 });
          ctx.fillStyle = theme.muted;
          rrect(ctx, 130, fy + 34, 380, 18, 9);
          ctx.fill();
          if (cnt[fi] > 0) {
            ctx.fillStyle = fColors[fi];
            rrect(ctx, 130, fy + 34, Math.max(14, 380 * pct), 18, 9);
            ctx.fill();
          }
        });

        drawHudCard(ctx, theme, 1370, 220, 460, 620, 'ARENA RULES');
        text(ctx, 'ROCK beats SCISSORS', 1600, 345, 28, fColors[0], { weight: 800 });
        text(ctx, 'SCISSORS beats PAPER', 1600, 420, 28, fColors[2], { weight: 800 });
        text(ctx, 'PAPER beats ROCK', 1600, 495, 28, fColors[1], { weight: 800 });
        text(ctx, `TOTAL AGENTS`, 1600, 610, 22, theme.subInk, { weight: 700 });
        text(ctx, `${total}`, 1600, 675, 58, theme.ink, { weight: 800 });
        text(ctx, `${perFaction} per faction`, 1600, 745, 24, theme.subInk, { weight: 600 });
      } else {
        FACTIONS.forEach((fac, fi) => {
          const tx = barX + (barW / 6) * (fi * 2 + 1);
          text(ctx, `${fac.label}: ${cnt[fi]}`, tx, 445, 30, fColors[fi], { weight: 800 });
        });
      }

      const afterWin = t >= best.winT;
      const winDt = afterWin ? t - best.winT : 0;

      // Arena Frame (glows with winner color upon conquest)
      ctx.save();
      ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.55)' : 'rgba(15,23,42,0.45)';
      rrect(ctx, arenaX, arenaY, arenaSize, arenaSize, 26);
      ctx.fill();
      ctx.strokeStyle = afterWin ? fColors[best.winner] : theme.muted;
      ctx.lineWidth = afterWin ? 5 : 3;
      ctx.stroke();

      // Expanding celebratory shockwave rings inside the arena during the finale
      if (afterWin) {
        rrect(ctx, arenaX, arenaY, arenaSize, arenaSize, 26);
        ctx.clip();
        const cx = arenaX + arenaSize / 2;
        const cy = arenaY + arenaSize / 2;
        for (let wave = 0; wave < 3; wave++) {
          const wp = clamp((winDt - wave * 0.24) / 1.4, 0, 1);
          if (wp > 0 && wp < 1) {
            ctx.strokeStyle = fColors[best.winner];
            ctx.globalAlpha = (1 - wp) * 0.55;
            ctx.lineWidth = 6 * (1 - wp * 0.6);
            ctx.beginPath();
            ctx.arc(cx, cy, wp * arenaSize * 0.65, 0, TAU);
            ctx.stroke();
          }
        }
        ctx.globalAlpha = 1;
      }
      ctx.restore();

      const pulseScale = afterWin ? 1 + 0.08 * Math.sin(winDt * 12) : 1;
      for (let i = 0; i < total; i++) {
        const px = arenaX + (snap[i * 3] / 100) * arenaSize;
        const py = arenaY + (snap[i * 3 + 1] / 100) * arenaSize;
        const k = snap[i * 3 + 2];
        drawRpsToken(ctx, px, py, tokenR * pulseScale, k, fColors[k], theme.isLight);
      }

      const bottomY = isLand ? 926 : 1525;
      if (afterWin) {
        const alpha = clamp(winDt / 0.3, 0, 1);
        const winFac = FACTIONS[best.winner];
        text(ctx, `${winFac.label} CONQUERS ALL ${total}!`, layout.w / 2, bottomY, isLand ? 42 : 56, fColors[best.winner], { alpha });
        text(ctx, `Swept at ${best.winT.toFixed(1)}s · Pick your side next`, layout.w / 2, bottomY + (isLand ? 48 : 64), isLand ? 26 : 32, theme.subInk, { alpha, weight: 600 });
      } else {
        text(ctx, `R > S · S > P · P > R`, layout.w / 2, bottomY, isLand ? 32 : 42, theme.ink, { weight: 700 });
        text(ctx, `${total} bouncing agents · who survives?`, layout.w / 2, bottomY + (isLand ? 46 : 58), isLand ? 26 : 30, theme.subInk, { weight: 600 });
      }
    },
  };
};
