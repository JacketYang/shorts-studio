import type { AudioEvent, Ctx, Scene, Theme } from './engine/types.ts';
import {
  FONT,
  TAU,
  ball,
  clamp,
  drawHudCard,
  halo,
  rrect,
  scaleFreqs,
  seriesColor,
  shockwave,
  text,
} from './engine/util.ts';

export type LongformFormatId =
  | 'pendulum-evolution'
  | 'orbital-symphony'
  | 'polyrhythm-climb'
  | 'chladni-journey';

export type LongformDurationSec = 150 | 180 | 240;

export interface LongformActSpec {
  index: number;
  label: string;
  shortBadge: string;
  startSec: number;
  durationSec: number;
  paramLabel: string;
  // Format-specific numeric metadata
  count: number;
  ratioA?: number;
  ratioB?: number;
  chladniModes?: Array<{ n: number; m: number; a: number; b: number; freqHz: number }>;
}

export interface LongformFormatMeta {
  id: LongformFormatId;
  labelZh: string;
  summaryZh: string;
  defaultTitle: string;
  titleOptions: string[];
  thumbHook: string;
  thumbSub: string;
  defaultThemeIdx: number;
  recommendedVoice: AudioEvent['voice'];
  tags: string[];
  aspectHookEn: string;
}

export const LONGFORM_FORMATS: LongformFormatMeta[] = [
  {
    id: 'pendulum-evolution',
    labelZh: '钟摆波阶梯进化 (12 → 36 摆)',
    summaryZh: '单一连续长镜头：在同一套横屏钟摆架上从 12 摆平滑递进到 18、24、36 摆，每次全员对齐触发和弦冲击波，无切片无字卡。',
    defaultTitle: 'From 12 to 36 Pendulums: Watch Chaos Snap Back Into Perfect Sync',
    titleOptions: [
      'From 12 to 36 Pendulums: Watch Chaos Snap Back Into Perfect Sync',
      'What Happens When You Triple the Number of Synced Pendulums?',
      '36 Pendulum Wave Evolution — Every Phase Alignment in Stereo',
    ],
    thumbHook: '12 → 36\nPENDULUMS',
    thumbSub: 'FULL SYNC EVOLUTION',
    defaultThemeIdx: 4, // Warm Obsidian
    recommendedVoice: 'kalimba',
    tags: [
      'pendulum wave',
      'physics simulation',
      'harmonic motion',
      'satisfying physics',
      'phase alignment',
      'pendulum sync',
      'relaxing physics',
      'kalimba music',
      'science visualization',
    ],
    aspectHookEn: 'One continuous rack. Four escalating harmonic phases.',
  },
  {
    id: 'orbital-symphony',
    labelZh: '轨道共鸣交响 (6 → 24 行星)',
    summaryZh: '单一连续天文台视图：同心轨道从 6 颗行星扩展到 12、18、24 颗，连线随公转实时织出几何星图，每阶段回归子午线大对齐。',
    defaultTitle: '6 to 24 Harmonic Orbits Aligning at the Exact Same Second',
    titleOptions: [
      '6 to 24 Harmonic Orbits Aligning at the Exact Same Second',
      'Watch 24 Planets Weave Sacred Geometry Until Grand Alignment',
      'Harmonic Orbital Symphony — 6, 12, 18, and 24 Phase-Locked Rings',
    ],
    thumbHook: '24 ORBITS\nALIGN',
    thumbSub: 'GRAND CONJUNCTION',
    defaultThemeIdx: 7, // Concert Velvet
    recommendedVoice: 'celesta',
    tags: [
      'orbital resonance',
      'planetary alignment',
      'sacred geometry',
      'harmonic orbits',
      'physics simulation',
      'satisfying animation',
      'ambient music',
      'astronomy visualization',
    ],
    aspectHookEn: 'Concentric resonant orbits weaving live geometry.',
  },
  {
    id: 'polyrhythm-climb',
    labelZh: '多节奏阶梯挑战 (3:4 → 12:15)',
    summaryZh: '单一连续同心节奏环：从简单的 3:4 一路爬升到 5:7、8:11、12:15 复合多节奏，越往后听感越催眠，吸引观众等下一档比例。',
    defaultTitle: 'Polyrhythm Ladder: 3:4 to 12:15 Hypnotic Escalation',
    titleOptions: [
      'Polyrhythm Ladder: 3:4 to 12:15 Hypnotic Escalation',
      'Can You Hear Every Beat? Climbing From 3:4 to 12:15 Polyrhythms',
      'Hypnotic Polyrhythms That Escalate Until They Lock Back in Unison',
    ],
    thumbHook: '3:4 → 12:15\nPOLYRHYTHMS',
    thumbSub: 'LISTEN UNTIL UNISON',
    defaultThemeIdx: 1, // MIT Blueprint
    recommendedVoice: 'marimba',
    tags: [
      'polyrhythm',
      'music theory',
      'rhythm visualization',
      'satisfying music',
      'hypnotic rhythm',
      'pendulum polyrhythm',
      'focus music',
      'marimba',
    ],
    aspectHookEn: 'Four escalating rhythmic ratios culminating in unison.',
  },
  {
    id: 'chladni-journey',
    labelZh: '克拉尼驻波声纹 (220 → 880 Hz)',
    summaryZh: '单一连续声学共振金属板：上千粒细沙在连续扫频中自动凝聚成 8 种真实驻波几何图腾，配合频率读数与立体声和弦。',
    defaultTitle: 'Sound Turned Into Geometry: 8 Chladni Resonance Modes (220Hz to 880Hz)',
    titleOptions: [
      'Sound Turned Into Geometry: 8 Chladni Resonance Modes (220Hz to 880Hz)',
      'Watch 1,000 Sand Grains Lock Into 8 Acoustic Frequencies',
      'Chladni Standing Waves — From 220 Hz to 880 Hz in Stereo',
    ],
    thumbHook: '220 → 880Hz\nSOUND SHAPES',
    thumbSub: '8 STANDING WAVES',
    defaultThemeIdx: 3, // Phosphor Scope
    recommendedVoice: 'rhodes',
    tags: [
      'chladni patterns',
      'standing waves',
      'cymatics',
      'sound visualization',
      'acoustic resonance',
      'frequency art',
      'physics simulation',
      'satisfying science',
    ],
    aspectHookEn: 'Deterministic nodal particles settling across 8 harmonic modes.',
  },
];

export interface LongformPlan {
  formatId: LongformFormatId;
  meta: LongformFormatMeta;
  title: string;
  totalDurationSec: number;
  themeIdx: number;
  voice: AudioEvent['voice'];
  acts: LongformActSpec[];
  thumbHook: string;
  thumbSub: string;
  defaultThumbTimeSec: number;
}

export function formatLongformTimecode(sec: number): string {
  const whole = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getLongformFormatMeta(formatId: LongformFormatId): LongformFormatMeta {
  return LONGFORM_FORMATS.find((f) => f.id === formatId) ?? LONGFORM_FORMATS[0];
}

export function buildLongformPlan(options: {
  formatId: LongformFormatId;
  totalDurationSec?: LongformDurationSec;
  themeIdx?: number;
  voice?: AudioEvent['voice'];
  title?: string;
  thumbHook?: string;
}): LongformPlan {
  const meta = getLongformFormatMeta(options.formatId);
  const totalDurationSec = options.totalDurationSec ?? 180;
  const actDur = totalDurationSec / 4;
  const themeIdx = options.themeIdx ?? meta.defaultThemeIdx;
  const voice = options.voice ?? meta.recommendedVoice;

  let acts: LongformActSpec[];
  if (meta.id === 'pendulum-evolution') {
    const stages = [
      { count: 12, label: '12 Pendulums · Opening Wave', badge: 'STAGE 1/4 · 12 PENDULUMS', param: '12 Pendulums' },
      { count: 18, label: '18 Pendulums · Split Harmonics', badge: 'STAGE 2/4 · 18 PENDULUMS', param: '18 Pendulums' },
      { count: 24, label: '24 Pendulums · Double Braid', badge: 'STAGE 3/4 · 24 PENDULUMS', param: '24 Pendulums' },
      { count: 36, label: '36 Pendulums · Grand Finale Sync', badge: 'STAGE 4/4 · 36 PENDULUMS', param: '36 Pendulums' },
    ];
    acts = stages.map((s, idx) => ({
      index: idx,
      label: s.label,
      shortBadge: s.badge,
      startSec: idx * actDur,
      durationSec: actDur,
      paramLabel: s.param,
      count: s.count,
    }));
  } else if (meta.id === 'orbital-symphony') {
    const stages = [
      { count: 6, label: '6 Harmonic Orbits · Hexagonal Web', badge: 'STAGE 1/4 · 6 ORBITS', param: '6 Rings' },
      { count: 12, label: '12 Harmonic Orbits · Spiral Shift', badge: 'STAGE 2/4 · 12 ORBITS', param: '12 Rings' },
      { count: 18, label: '18 Harmonic Orbits · Star Matrix', badge: 'STAGE 3/4 · 18 ORBITS', param: '18 Rings' },
      { count: 24, label: '24 Harmonic Orbits · Grand Conjunction', badge: 'STAGE 4/4 · 24 ORBITS', param: '24 Rings' },
    ];
    acts = stages.map((s, idx) => ({
      index: idx,
      label: s.label,
      shortBadge: s.badge,
      startSec: idx * actDur,
      durationSec: actDur,
      paramLabel: s.param,
      count: s.count,
    }));
  } else if (meta.id === 'polyrhythm-climb') {
    const stages = [
      { a: 3, b: 4, count: 8, label: '3:4 Pulse · Clean Foundation', badge: 'STAGE 1/4 · 3:4 RATIO', param: '3 : 4' },
      { a: 5, b: 7, count: 12, label: '5:7 Cross-Rhythm · Shifting Arcs', badge: 'STAGE 2/4 · 5:7 RATIO', param: '5 : 7' },
      { a: 8, b: 11, count: 16, label: '8:11 Dense Phasing Wave', badge: 'STAGE 3/4 · 8:11 RATIO', param: '8 : 11' },
      { a: 12, b: 15, count: 20, label: '12:15 Harmonic Climax & Unison', badge: 'STAGE 4/4 · 12:15 RATIO', param: '12 : 15' },
    ];
    acts = stages.map((s, idx) => ({
      index: idx,
      label: s.label,
      shortBadge: s.badge,
      startSec: idx * actDur,
      durationSec: actDur,
      paramLabel: s.param,
      count: s.count,
      ratioA: s.a,
      ratioB: s.b,
    }));
  } else {
    const modePairs: Array<LongformActSpec['chladniModes']> = [
      [
        { n: 2, m: 3, a: 1, b: 1, freqHz: 220 },
        { n: 3, m: 4, a: 1, b: -1, freqHz: 262 },
      ],
      [
        { n: 3, m: 5, a: 1, b: 1, freqHz: 330 },
        { n: 4, m: 6, a: 1, b: -1, freqHz: 392 },
      ],
      [
        { n: 4, m: 7, a: 1, b: 1, freqHz: 440 },
        { n: 5, m: 8, a: 1, b: -1, freqHz: 523 },
      ],
      [
        { n: 6, m: 9, a: 1, b: 1, freqHz: 659 },
        { n: 8, m: 11, a: 1, b: -1, freqHz: 880 },
      ],
    ];
    const labels = [
      '220 Hz → 262 Hz · Foundational Cross',
      '330 Hz → 392 Hz · Harmonic Lattice',
      '440 Hz → 523 Hz · Nodal Starfield',
      '659 Hz → 880 Hz · High-Order Symmetry',
    ];
    acts = modePairs.map((pair, idx) => ({
      index: idx,
      label: labels[idx],
      shortBadge: `STAGE ${idx + 1}/4 · ${pair![0].freqHz}–${pair![1].freqHz} Hz`,
      startSec: idx * actDur,
      durationSec: actDur,
      paramLabel: `${pair![0].freqHz}–${pair![1].freqHz} Hz`,
      count: 2,
      chladniModes: pair,
    }));
  }

  // Pick a visually striking peak geometry frame for the default thumbnail
  const defaultThumbTimeSec = Math.round(totalDurationSec * 0.84 * 10) / 10;

  return {
    formatId: meta.id,
    meta,
    title: options.title?.trim() || meta.defaultTitle,
    totalDurationSec,
    themeIdx,
    voice,
    acts,
    thumbHook: options.thumbHook?.trim() || meta.thumbHook,
    thumbSub: meta.thumbSub,
    defaultThumbTimeSec,
  };
}

export function buildLongformDescription(plan: LongformPlan): string {
  const lines = [
    plan.meta.aspectHookEn,
    '',
    'Chapters:',
    ...plan.acts.map((act) => `${formatLongformTimecode(act.startSec)} ${act.label}`),
    '',
    'Every note and frame is generated deterministically in real time so every collision and phase lock lines up precisely in stereo.',
    '',
    'Which stage looked or sounded most satisfying? Drop the timestamp below!',
  ];
  return lines.join('\n');
}

export function buildLongformTags(formatId: LongformFormatId): string[] {
  return [...getLongformFormatMeta(formatId).tags];
}

/* ---------- Deterministic Chladni Particle Solver (Cached per Act) ---------- */
function buildChladniActBuffer(
  modes: NonNullable<LongformActSpec['chladniModes']>,
  durationSec: number,
  grainCount: number,
  seed: number
) {
  const simFps = 18;
  const totalFrames = Math.ceil(durationSec * simFps) + 1;
  const stageTime = durationSec / Math.max(1, modes.length);

  let s = seed >>> 0;
  const rng = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  const px = new Float32Array(grainCount);
  const py = new Float32Array(grainCount);
  const vx = new Float32Array(grainCount);
  const vy = new Float32Array(grainCount);
  for (let i = 0; i < grainCount; i++) {
    px[i] = (rng() - 0.5) * 1.84;
    py[i] = (rng() - 0.5) * 1.84;
  }

  const framesX = new Float32Array(totalFrames * grainCount);
  const framesY = new Float32Array(totalFrames * grainCount);
  const settlePct = new Float32Array(totalFrames);

  let lastStage = -1;
  for (let f = 0; f < totalFrames; f++) {
    const t = f / simFps;
    const stageIdx = Math.min(modes.length - 1, Math.floor(t / stageTime));
    const localU = (t - stageIdx * stageTime) / stageTime;
    const mode = modes[stageIdx];
    const kn = Math.PI * mode.n * 0.5;
    const km = Math.PI * mode.m * 0.5;

    if (stageIdx !== lastStage) {
      lastStage = stageIdx;
      for (let i = 0; i < grainCount; i++) {
        const ang = rng() * TAU;
        const kick = (stageIdx === 0 ? 0.09 : 0.17) * (0.35 + 0.65 * rng());
        vx[i] += Math.cos(ang) * kick;
        vy[i] += Math.sin(ang) * kick;
      }
    }

    let settled = 0;
    const offset = f * grainCount;
    const ampAgitation = localU < 0.2 ? 0.04 : 0.008;
    const pullGain = localU < 0.14 ? 0.025 : 0.048;

    for (let i = 0; i < grainCount; i++) {
      const x = px[i];
      const y = py[i];
      framesX[offset + i] = x;
      framesY[offset + i] = y;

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

      const z = mode.a * cnu * cmv + mode.b * cmu * cnv;
      const absZ = Math.abs(z);
      if (absZ < 0.22) settled++;

      const dzdx = -mode.a * kn * snu * cmv - mode.b * km * smu * cnv;
      const dzdy = -mode.a * km * cnu * smv - mode.b * kn * cmu * snv;
      let gx = 2 * z * dzdx;
      let gy = 2 * z * dzdy;
      const gMag = Math.hypot(gx, gy);
      if (gMag > 1e-4) {
        const force = clamp(absZ * pullGain, 0, 0.046);
        gx = (gx / gMag) * force;
        gy = (gy / gMag) * force;
      }

      vx[i] = clamp(vx[i] * 0.63 - gx + (rng() - 0.5) * ampAgitation * (0.1 + absZ), -0.055, 0.055);
      vy[i] = clamp(vy[i] * 0.63 - gy + (rng() - 0.5) * ampAgitation * (0.1 + absZ), -0.055, 0.055);
      px[i] = clamp(px[i] + vx[i], -0.94, 0.94);
      py[i] = clamp(py[i] + vy[i], -0.94, 0.94);
    }
    settlePct[f] = settled / grainCount;
  }

  return { simFps, totalFrames, grainCount, stageTime, framesX, framesY, settlePct };
}

/* ---------- Shared Subtle Top Chrome for Continuous 16:9 Canvas ---------- */
function drawContinuousChrome(
  ctx: Ctx,
  theme: Theme,
  plan: LongformPlan,
  act: LongformActSpec,
  localT: number,
  globalT: number,
  hideChrome?: boolean
) {
  if (hideChrome) return;
  const w = 1920;
  const globalU = clamp(globalT / Math.max(1, plan.totalDurationSec), 0, 1);

  // Subtle stage pill text (pure English, never overlaps center action)
  ctx.save();
  ctx.font = `800 22px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.accentInk;
  ctx.fillText(act.shortBadge, 64, 52);

  ctx.textAlign = 'right';
  ctx.fillStyle = theme.subInk;
  ctx.fillText(
    `${formatLongformTimecode(globalT)} / ${formatLongformTimecode(plan.totalDurationSec)}`,
    w - 64,
    52
  );

  // Thin continuous timeline progress bar at very top
  const segCount = plan.acts.length;
  const barLeft = 64;
  const barTotalW = w - 128;
  const barY = 78;
  const gap = 10;
  const segW = (barTotalW - gap * (segCount - 1)) / segCount;
  for (let i = 0; i < segCount; i++) {
    const sx = barLeft + i * (segW + gap);
    ctx.fillStyle = theme.muted;
    ctx.globalAlpha = theme.isLight ? 0.35 : 0.4;
    rrect(ctx, sx, barY, segW, 5, 3);
    ctx.fill();

    let fill = 0;
    if (i < act.index) fill = 1;
    else if (i === act.index) fill = clamp(localT / Math.max(0.1, act.durationSec), 0, 1);
    if (fill > 0) {
      ctx.globalAlpha = i === act.index ? 0.96 : 0.7;
      ctx.fillStyle = i === act.index && globalU > 0.92 ? theme.successInk : theme.accentInk;
      rrect(ctx, sx, barY, Math.max(6, segW * fill), 5, 3);
      ctx.fill();
    }
  }
  ctx.restore();
}

/* ---------- Individual Act Scene Builders (1920x1080 Continuous World) ---------- */
function buildPendulumEvolutionAct(
  plan: LongformPlan,
  act: LongformActSpec,
  theme: Theme,
  includeAudio: boolean,
  hideChrome = false
): Scene {
  const N = act.count;
  const dur = act.durationSec;
  const K = 14 + act.index * 2;
  const freqs = Array.from({ length: N }, (_, i) => (K + i) / dur);
  const sc = scaleFreqs(act.index % 4, 293.66, N);
  const audio: AudioEvent[] = [];

  if (includeAudio) {
    // Warm harmonic stereo drone tying the continuous episode together
    audio.push({ t: 0.04, f: sc[0] * 0.5, voice: 'pad', d: dur - 0.1, v: 0.28, pan: 0 });
    audio.push({ t: 0.08, f: sc[Math.min(N - 1, 2)], voice: 'bell', v: 0.34, pan: -0.25 });
    audio.push({ t: 0.12, f: sc[Math.min(N - 1, 4)], voice: 'bell', v: 0.32, pan: 0.25 });

    // Gate density so dense 36-pendulum act stays musical, never muddy
    const maxNotes = 240;
    const stride = N > 24 ? 2 : 1;
    let emitted = 0;
    for (let i = 0; i < N && emitted < maxNotes; i += stride) {
      for (let k = 0; ; k++) {
        const nt = (0.25 + 0.5 * k) / freqs[i];
        if (nt > dur - 0.35) break;
        if (emitted >= maxNotes) break;
        audio.push({
          t: nt,
          f: sc[i % sc.length],
          voice: plan.voice,
          v: N > 24 ? 0.18 : 0.22,
          pan: (i / Math.max(1, N - 1) - 0.5) * 1.15,
        });
        emitted++;
      }
    }
    const snapT = Math.max(0.5, dur - 0.22);
    audio.push({ t: snapT, f: sc[0], voice: 'celesta', v: 0.44, pan: 0 });
    audio.push({ t: snapT + 0.02, f: sc[Math.min(N - 1, 4)], voice: 'celesta', v: 0.38, pan: -0.25 });
    audio.push({ t: snapT + 0.04, f: sc[Math.min(N - 1, 7)], voice: 'celesta', v: 0.38, pan: 0.25 });
  }

  const centerX = 960;
  const rackLeft = 180;
  const rackRight = 1740;
  const rackSpan = rackRight - rackLeft;
  const sp = rackSpan / Math.max(1, N - 1);
  const yMid = 515;
  const yAmp = 265;
  const r = clamp(sp * 0.36, 10, 22);

  const xy = (i: number, t: number): [number, number] => [
    rackLeft + i * sp,
    yMid + yAmp * Math.sin(TAU * freqs[i] * t),
  ];

  return {
    duration: dur,
    audio,
    echo: true,
    hideHudBar: true,
    draw(ctx, t) {
      const globalT = act.startSec + t;
      const rem = Math.max(0, dur - t);
      const alignFlash = Math.max(
        clamp(1 - t / 0.55, 0, 1),
        clamp(1 - Math.abs(t - dur) / 0.75, 0, 1)
      );

      // Vertical harmonic rails
      ctx.lineCap = 'round';
      for (let i = 0; i < N; i++) {
        const x = rackLeft + i * sp;
        ctx.strokeStyle = theme.muted;
        ctx.globalAlpha = theme.isLight ? 0.5 : 0.38;
        ctx.lineWidth = N > 24 ? 1.5 : 2;
        ctx.beginPath();
        ctx.moveTo(x, yMid - yAmp);
        ctx.lineTo(x, yMid + yAmp);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // Center zero-phase reference line
      ctx.save();
      ctx.strokeStyle = alignFlash > 0.2 ? theme.successInk : theme.accentInk;
      ctx.globalAlpha = 0.25 + alignFlash * 0.65;
      ctx.lineWidth = 2.5 + alignFlash * 3;
      ctx.setLineDash([12, 10]);
      ctx.beginPath();
      ctx.moveTo(rackLeft - 36, yMid);
      ctx.lineTo(rackRight + 36, yMid);
      ctx.stroke();
      ctx.restore();

      // Continuous flowing wave ribbon connecting all pendulums
      ctx.save();
      ctx.strokeStyle = alignFlash > 0.25 ? theme.successInk : theme.accentInk;
      ctx.globalAlpha = 0.48 + alignFlash * 0.42;
      ctx.lineWidth = N > 24 ? 3 : 4;
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const [x, y] = xy(i, t);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();

      // Pendulum spheres with glowing motion tails
      for (let i = 0; i < N; i++) {
        const col = seriesColor(theme, i, N);
        for (let j = 6; j >= 1; j--) {
          const [tx, ty] = xy(i, Math.max(0, t - j * 0.04));
          ctx.save();
          ctx.globalAlpha = (theme.isLight ? 0.14 : 0.24) * (1 - j / 7);
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(tx, ty, r * (1 - j / 12), 0, TAU);
          ctx.fill();
          ctx.restore();
        }
        const k = Math.floor((freqs[i] * t - 0.25) / 0.5);
        const fl = k >= 0 ? Math.max(0, 1 - (t - (0.25 + 0.5 * k) / freqs[i]) / 0.22) : 0;
        const [x, y] = xy(i, t);
        if (!theme.isLight && fl > 0.1) halo(ctx, x, y, r * 2.5, col, fl * 0.55);
        ball(ctx, x, y, r * (1 + 0.18 * fl), col, 1.5, theme.isLight);
      }

      if (t < 0.8) {
        shockwave(ctx, centerX, yMid, t / 0.8, 620, theme.successInk, 5);
      }
      if (rem < 0.9) {
        shockwave(ctx, centerX, yMid, (0.9 - rem) / 0.9, 640, theme.successInk, 5);
      }

      if (!hideChrome) {
        // Clean minimal bottom telemetry strip
        drawHudCard(ctx, theme, 120, 882, 1680, 118);
        text(ctx, `${N}`, 176, 941, 60, theme.ink, { align: 'left', weight: 800 });
        text(ctx, 'PENDULUMS', 274, 943, 22, theme.subInk, { align: 'left', weight: 700 });
        if (alignFlash > 0.25) {
          text(ctx, 'FULL PHASE LOCK', centerX, 941, 42, theme.successInk, { weight: 800 });
        } else {
          text(
            ctx,
            rem < 5 ? 'WATCH THE WAVE SNAP INTO LINE…' : act.label.toUpperCase(),
            centerX,
            941,
            28,
            rem < 5 ? theme.accentInk : theme.subInk,
            { weight: 800 }
          );
        }
        text(
          ctx,
          rem > 0.2 ? `SYNC IN ${rem.toFixed(1)}s` : 'ALIGNED',
          1740,
          941,
          30,
          rem > 0.2 ? theme.accentInk : theme.successInk,
          { align: 'right', weight: 800 }
        );
      }

      drawContinuousChrome(ctx, theme, plan, act, t, globalT, hideChrome);
    },
  };
}

function buildOrbitalSymphonyAct(
  plan: LongformPlan,
  act: LongformActSpec,
  theme: Theme,
  includeAudio: boolean,
  hideChrome = false
): Scene {
  const N = act.count;
  const dur = act.durationSec;
  const K = 2 + act.index;
  const revs = (i: number) => K + (N - 1 - i) * 0.5;
  const sc = scaleFreqs((act.index + 1) % 4, 329.63, N);
  const audio: AudioEvent[] = [];

  if (includeAudio) {
    audio.push({ t: 0.04, f: sc[0] * 0.5, voice: 'pad', d: dur - 0.12, v: 0.28, pan: 0 });
    const stride = N >= 18 ? 2 : 1;
    let emitted = 0;
    for (let i = 0; i < N && emitted < 220; i += stride) {
      for (let k = 0; ; k++) {
        const nt = (k * dur) / revs(i);
        if (nt > dur - 0.35) break;
        if (emitted >= 220) break;
        audio.push({
          t: Math.max(0.05, nt),
          f: sc[(N - 1 - i) % sc.length],
          voice: plan.voice,
          v: N >= 18 ? 0.22 : 0.28,
          pan: (i / Math.max(1, N - 1) - 0.5) * 0.9,
        });
        emitted++;
      }
    }
    audio.push({ t: Math.max(0.5, dur - 0.25), f: sc[0], voice: 'bell', v: 0.44, pan: 0 });
    audio.push({ t: Math.max(0.52, dur - 0.22), f: sc[Math.min(N - 1, 4)], voice: 'celesta', v: 0.4, pan: 0.2 });
  }

  const CX = 960;
  const CY = 528;
  const rInner = 82;
  const rSpan = 310;
  const rad = (i: number) => rInner + (i * rSpan) / Math.max(1, N - 1);
  const ang = (i: number, t: number) => -Math.PI / 2 + (TAU * revs(i) * t) / dur;

  return {
    duration: dur,
    audio,
    echo: true,
    hideHudBar: true,
    draw(ctx, t) {
      const globalT = act.startSec + t;
      const rem = Math.max(0, dur - t);
      const flash = Math.max(clamp(1 - t / 0.55, 0, 1), clamp(1 - Math.abs(t - dur) / 0.8, 0, 1));

      // Orbit rings
      for (let i = 0; i < N; i++) {
        ctx.strokeStyle = theme.muted;
        ctx.globalAlpha = theme.isLight ? 0.48 : 0.32;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(CX, CY, rad(i), 0, TAU);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // Meridian alignment beam
      ctx.save();
      ctx.strokeStyle = flash > 0.25 ? theme.successInk : theme.ink;
      ctx.globalAlpha = 0.22 + flash * 0.72;
      ctx.lineWidth = 3 + flash * 4;
      ctx.beginPath();
      ctx.moveTo(CX, CY);
      ctx.lineTo(CX, CY - rad(N - 1) - 34);
      ctx.stroke();
      ctx.restore();

      // Dynamic geometric constellation connecting adjacent planets
      ctx.save();
      ctx.strokeStyle = flash > 0.3 ? theme.successInk : theme.accentInk;
      ctx.globalAlpha = 0.42 + flash * 0.4;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const a = ang(i, t);
        const x = CX + rad(i) * Math.cos(a);
        const y = CY + rad(i) * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();

      // Central star core
      if (!theme.isLight) halo(ctx, CX, CY, 96, theme.accentInk, 0.36 + flash * 0.3);
      ball(ctx, CX, CY, 24 + flash * 6, theme.accentInk, 2, theme.isLight);

      // Orbiting planets with curved arc trails
      for (let i = 0; i < N; i++) {
        const col = seriesColor(theme, i, N);
        const a = ang(i, t);
        const w = (TAU * revs(i)) / dur;
        const arcLen = Math.min(0.95, 0.2 + w * 0.14);
        ctx.lineCap = 'round';
        ctx.lineWidth = N >= 18 ? 4.5 : 6;
        for (let s = 0; s < 10; s++) {
          ctx.save();
          ctx.globalAlpha = (theme.isLight ? 0.3 : 0.44) * (1 - s / 10);
          ctx.strokeStyle = col;
          ctx.beginPath();
          ctx.arc(CX, CY, rad(i), a - (arcLen * (s + 1)) / 10, a - (arcLen * s) / 10);
          ctx.stroke();
          ctx.restore();
        }
        const x = CX + rad(i) * Math.cos(a);
        const y = CY + rad(i) * Math.sin(a);
        ball(ctx, x, y, clamp(18 - N * 0.3, 9, 16), col, 1.5, theme.isLight);
      }

      if (rem < 1.0) {
        shockwave(ctx, CX, CY, (1.0 - rem) / 1.0, 460, theme.successInk, 5);
      }

      if (!hideChrome) {
        // Clean telemetry footer
        drawHudCard(ctx, theme, 120, 882, 1680, 118);
        text(ctx, `${N}`, 176, 941, 60, theme.ink, { align: 'left', weight: 800 });
        text(ctx, 'ORBITS', 268, 943, 22, theme.subInk, { align: 'left', weight: 700 });
        text(
          ctx,
          flash > 0.25 ? 'GRAND ALIGNMENT' : act.label.toUpperCase(),
          960,
          941,
          flash > 0.25 ? 40 : 28,
          flash > 0.25 ? theme.successInk : theme.subInk,
          { weight: 800 }
        );
        text(
          ctx,
          rem > 0.2 ? `ALIGN IN ${rem.toFixed(1)}s` : 'LOCKED',
          1740,
          941,
          30,
          rem > 0.2 ? theme.accentInk : theme.successInk,
          { align: 'right', weight: 800 }
        );
      }

      drawContinuousChrome(ctx, theme, plan, act, t, globalT, hideChrome);
    },
  };
}

function buildPolyrhythmClimbAct(
  plan: LongformPlan,
  act: LongformActSpec,
  theme: Theme,
  includeAudio: boolean,
  hideChrome = false
): Scene {
  const ratioA = act.ratioA ?? 3;
  const ratioB = act.ratioB ?? 4;
  const N = act.count;
  const dur = act.durationSec;
  const sc = scaleFreqs((act.index + 2) % 4, 261.63, N);
  const audio: AudioEvent[] = [];

  // Create smoothly interpolated speeds spanning ratioA -> ratioB cycles per window
  const cyclesPerAct = 2;
  const speed = (i: number) =>
    cyclesPerAct * (ratioA + ((ratioB - ratioA) * i) / Math.max(1, N - 1));

  if (includeAudio) {
    audio.push({ t: 0.04, f: sc[0] * 0.5, voice: 'pad', d: dur - 0.1, v: 0.26, pan: 0 });
    let emitted = 0;
    for (let i = 0; i < N && emitted < 250; i++) {
      const cyc = speed(i);
      for (let k = 0; ; k++) {
        const nt = (k * dur) / cyc;
        if (nt > dur - 0.25) break;
        if (emitted >= 250) break;
        audio.push({
          t: Math.max(0.05, nt),
          f: sc[i % sc.length],
          voice: plan.voice,
          v: i === 0 || i === N - 1 ? 0.36 : 0.22,
          pan: (i / Math.max(1, N - 1) - 0.5) * 1.1,
        });
        emitted++;
      }
    }
    audio.push({ t: Math.max(0.4, dur - 0.2), f: sc[0], voice: 'celesta', v: 0.45, pan: 0 });
  }

  const CX = 960;
  const CY = 528;
  const rInner = 88;
  const rOuter = 385;
  const rad = (i: number) => rInner + (i * (rOuter - rInner)) / Math.max(1, N - 1);

  return {
    duration: dur,
    audio,
    echo: true,
    hideHudBar: true,
    draw(ctx, t) {
      const globalT = act.startSec + t;
      const rem = Math.max(0, dur - t);
      const u = t / dur;
      const alignFlash = Math.max(clamp(1 - t / 0.45, 0, 1), clamp(1 - Math.abs(t - dur) / 0.7, 0, 1));

      // Concentric rhythm tracks
      for (let i = 0; i < N; i++) {
        ctx.strokeStyle = theme.muted;
        ctx.globalAlpha = theme.isLight ? 0.46 : 0.34;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(CX, CY, rad(i), 0, TAU);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // Top strike trigger rail
      ctx.save();
      ctx.strokeStyle = alignFlash > 0.2 ? theme.successInk : theme.accentInk;
      ctx.lineWidth = 4 + alignFlash * 4;
      ctx.beginPath();
      ctx.moveTo(CX, CY - rInner + 20);
      ctx.lineTo(CX, CY - rOuter - 28);
      ctx.stroke();
      ctx.restore();

      // Connect beads to form rhythmic spiral wave
      ctx.save();
      ctx.strokeStyle = theme.subInk;
      ctx.globalAlpha = 0.42;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const a = -Math.PI / 2 + TAU * speed(i) * u;
        const x = CX + rad(i) * Math.cos(a);
        const y = CY + rad(i) * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();

      // Beads + pulse on meridian strike
      for (let i = 0; i < N; i++) {
        const col = seriesColor(theme, i, N);
        const ph = (speed(i) * u) % 1;
        const a = -Math.PI / 2 + TAU * ph;
        const x = CX + rad(i) * Math.cos(a);
        const y = CY + rad(i) * Math.sin(a);
        const strike = ph < 0.08 ? 1 - ph / 0.08 : ph > 0.94 ? (ph - 0.94) / 0.06 : 0;
        if (strike > 0.15) shockwave(ctx, x, y, 1 - strike, 36, col, 2.5);
        if (!theme.isLight && strike > 0.15) halo(ctx, x, y, 36, col, strike * 0.55);
        ball(ctx, x, y, clamp(18 - N * 0.3, 10, 16) * (1 + strike * 0.25), col, 1.5, theme.isLight);
      }

      // Massive center ratio typography
      text(ctx, `${ratioA}:${ratioB}`, CX, CY, 56, theme.ink, { weight: 800, alpha: 0.92 });

      if (rem < 0.9) {
        shockwave(ctx, CX, CY, (0.9 - rem) / 0.9, 440, theme.successInk, 5);
      }

      if (!hideChrome) {
        drawHudCard(ctx, theme, 120, 882, 1680, 118);
        text(ctx, `${ratioA}:${ratioB}`, 176, 941, 56, theme.accentInk, { align: 'left', weight: 800 });
        text(ctx, `${N} VOICES`, 340, 943, 22, theme.subInk, { align: 'left', weight: 700 });
        text(
          ctx,
          alignFlash > 0.25 ? 'UNISON HIT!' : act.label.toUpperCase(),
          960,
          941,
          alignFlash > 0.25 ? 40 : 28,
          alignFlash > 0.25 ? theme.successInk : theme.subInk,
          { weight: 800 }
        );
        text(
          ctx,
          rem > 0.2 ? `UNISON IN ${rem.toFixed(1)}s` : 'LOCKED',
          1740,
          941,
          30,
          rem > 0.2 ? theme.accentInk : theme.successInk,
          { align: 'right', weight: 800 }
        );
      }

      drawContinuousChrome(ctx, theme, plan, act, t, globalT, hideChrome);
    },
  };
}

function buildChladniJourneyAct(
  plan: LongformPlan,
  act: LongformActSpec,
  theme: Theme,
  includeAudio: boolean,
  hideChrome = false
): Scene {
  const modes = act.chladniModes ?? [
    { n: 2, m: 3, a: 1, b: 1, freqHz: 220 },
    { n: 3, m: 5, a: 1, b: -1, freqHz: 330 },
  ];
  const dur = act.durationSec;
  const grainCount = 920;
  const buf = buildChladniActBuffer(modes, dur, grainCount, 1001 + act.index * 7919);

  const audio: AudioEvent[] = [];
  if (includeAudio) {
    modes.forEach((m, i) => {
      const st = i * buf.stageTime;
      audio.push({ t: Math.max(0.05, st), f: m.freqHz * 0.5, voice: 'pad', d: buf.stageTime - 0.15, v: 0.34, pan: 0 });
      audio.push({ t: Math.max(0.08, st + 0.05), f: m.freqHz, voice: plan.voice, v: 0.44, pan: -0.2 });
      audio.push({ t: Math.max(0.12, st + 0.12), f: m.freqHz * 1.5, voice: 'bell', v: 0.32, pan: 0.2 });
      audio.push({ t: Math.max(0.2, st + buf.stageTime * 0.5), f: m.freqHz, voice: 'celesta', v: 0.28, pan: 0 });
    });
  }

  const plateSize = hideChrome ? 760 : 680;
  const plateCX = hideChrome ? 1320 : 620;
  const plateCY = 540;
  const half = plateSize / 2;

  return {
    duration: dur,
    audio,
    echo: true,
    hideHudBar: true,
    draw(ctx, t) {
      const globalT = act.startSec + t;
      const fExact = clamp(t * buf.simFps, 0, buf.totalFrames - 1);
      const f0 = Math.floor(fExact);
      const f1 = Math.min(buf.totalFrames - 1, f0 + 1);
      const frac = fExact - f0;
      const stageIdx = Math.min(modes.length - 1, Math.floor(t / buf.stageTime));
      const mode = modes[stageIdx];
      const lockFrac = buf.settlePct[f0] + (buf.settlePct[f1] - buf.settlePct[f0]) * frac;
      const lockPct = Math.round(lockFrac * 100);
      const localT = t - stageIdx * buf.stageTime;

      // Acoustic metal plate frame
      ctx.save();
      ctx.fillStyle = theme.isLight ? 'rgba(20,20,24,0.94)' : 'rgba(6,10,20,0.92)';
      rrect(ctx, plateCX - half, plateCY - half, plateSize, plateSize, 24);
      ctx.fill();
      ctx.strokeStyle = lockFrac > 0.65 ? theme.successInk : theme.muted;
      ctx.lineWidth = lockFrac > 0.65 ? 4 : 3;
      ctx.stroke();
      ctx.restore();

      if (localT < 0.8) {
        shockwave(ctx, plateCX, plateCY, localT / 0.8, half * 0.94, theme.accentInk, 4);
      }

      // Render sand particles crisp on the plate
      const off0 = f0 * grainCount;
      const off1 = f1 * grainCount;
      const grainColor = theme.isLight ? '#F8FAFC' : theme.accent[0] ?? '#38BDF8';
      ctx.fillStyle = grainColor;
      for (let i = 0; i < grainCount; i++) {
        const gx = buf.framesX[off0 + i] + (buf.framesX[off1 + i] - buf.framesX[off0 + i]) * frac;
        const gy = buf.framesY[off0 + i] + (buf.framesY[off1 + i] - buf.framesY[off0 + i]) * frac;
        const px = plateCX + gx * (half - 16);
        const py = plateCY + gy * (half - 16);
        ctx.fillRect(px - 2.4, py - 2.4, 4.8, 4.8);
      }

      if (!hideChrome) {
        // Right-hand telemetry panel (clean scientific readout)
        drawHudCard(ctx, theme, 1080, 198, 700, 660, 'ACOUSTIC RESONANCE TELEMETRY');
        text(ctx, `${mode.freqHz} Hz`, 1140, 355, 86, theme.ink, { align: 'left', weight: 800 });
        text(ctx, `STANDING-WAVE MODE (${mode.n}, ${mode.m})`, 1140, 428, 26, theme.accentInk, {
          align: 'left',
          weight: 800,
        });

        // Settle meter
        text(ctx, 'PARTICLE NODAL LOCK', 1140, 520, 22, theme.subInk, { align: 'left', weight: 700 });
        text(ctx, `${lockPct}%`, 1720, 520, 32, lockFrac > 0.65 ? theme.successInk : theme.ink, {
          align: 'right',
          weight: 800,
        });
        ctx.fillStyle = theme.muted;
        rrect(ctx, 1140, 558, 580, 16, 8);
        ctx.fill();
        ctx.fillStyle = lockFrac > 0.65 ? theme.successInk : theme.accentInk;
        rrect(ctx, 1140, 558, Math.max(16, 580 * lockFrac), 16, 8);
        ctx.fill();

        // Mode index summary
        text(ctx, `${grainCount} DETERMINISTIC GRAINS`, 1140, 660, 22, theme.subInk, {
          align: 'left',
          weight: 700,
        });
        text(ctx, act.label.toUpperCase(), 1140, 710, 22, theme.ink, {
          align: 'left',
          weight: 700,
        });
        text(ctx, 'PURE STEREO HARMONIC RESONANCE', 1140, 760, 20, theme.accentInk, {
          align: 'left',
          weight: 700,
        });
      }

      drawContinuousChrome(ctx, theme, plan, act, t, globalT, hideChrome);
    },
  };
}

export function buildContinuousActScene(
  plan: LongformPlan,
  actIndex: number,
  theme: Theme,
  options?: { includeAudio?: boolean; hideChrome?: boolean }
): Scene {
  const safeIdx = clamp(Math.trunc(actIndex), 0, plan.acts.length - 1);
  const act = plan.acts[safeIdx];
  const includeAudio = options?.includeAudio ?? true;
  const hideChrome = options?.hideChrome ?? false;

  switch (plan.formatId) {
    case 'pendulum-evolution':
      return buildPendulumEvolutionAct(plan, act, theme, includeAudio, hideChrome);
    case 'orbital-symphony':
      return buildOrbitalSymphonyAct(plan, act, theme, includeAudio, hideChrome);
    case 'polyrhythm-climb':
      return buildPolyrhythmClimbAct(plan, act, theme, includeAudio, hideChrome);
    case 'chladni-journey':
      return buildChladniJourneyAct(plan, act, theme, includeAudio, hideChrome);
  }
}

/**
 * Full-duration lightweight preview scene for scrubbing 0:00 → 3:00+ in the live monitor.
 * Builds each act scene lazily on demand so scrubbing stays instant and memory-light.
 */
export function buildContinuousFullScene(
  plan: LongformPlan,
  theme: Theme,
  options?: { hideChrome?: boolean }
): Scene {
  const cachedActs = new Map<number, Scene>();
  const getAct = (idx: number) => {
    let sc = cachedActs.get(idx);
    if (!sc) {
      sc = buildContinuousActScene(plan, idx, theme, {
        includeAudio: false,
        hideChrome: options?.hideChrome ?? false,
      });
      cachedActs.set(idx, sc);
    }
    return sc;
  };
  const actDur = plan.totalDurationSec / Math.max(1, plan.acts.length);

  return {
    duration: plan.totalDurationSec,
    audio: [],
    echo: true,
    hideHudBar: true,
    draw(ctx, globalT) {
      const clampedT = clamp(globalT, 0, Math.max(0, plan.totalDurationSec - 0.01));
      const idx = clamp(Math.floor(clampedT / Math.max(0.1, actDur)), 0, plan.acts.length - 1);
      const act = plan.acts[idx];
      const localT = clamp(clampedT - act.startSec, 0, act.durationSec);
      getAct(idx).draw(ctx, localT);
    },
  };
}

/* ---------- High-CTR 1280x720 Custom YouTube Thumbnail Generator ---------- */
export function renderLongformThumbnail(
  ctx: Ctx,
  plan: LongformPlan,
  theme: Theme,
  options?: {
    freezeTimeSec?: number;
    hookText?: string;
    subText?: string;
  }
) {
  const TW = 1280;
  const TH = 720;
  const freezeT = clamp(options?.freezeTimeSec ?? plan.defaultThumbTimeSec, 0.2, plan.totalDurationSec - 0.2);
  const hook = (options?.hookText ?? plan.thumbHook).trim();
  const sub = (options?.subText ?? plan.thumbSub).trim();

  // Render crisp chrome-free peak simulation frame shifted cleanly to right hero zone
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const bg = ctx.createLinearGradient(0, 0, TW, TH);
  bg.addColorStop(0, theme.bg[0]);
  bg.addColorStop(1, theme.bg[1]);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, TW, TH);

  ctx.save();
  const shiftX = plan.formatId === 'chladni-journey' ? 20 : 250;
  ctx.translate(shiftX, 0);
  ctx.scale(TW / 1920, TH / 1080);
  const previewScene = buildContinuousFullScene(plan, theme, { hideChrome: true });
  previewScene.draw(ctx, freezeT);
  ctx.restore();

  // Dramatic left-to-right gradient scrim so bold hook text pops cleanly at mobile size
  const scrim = ctx.createLinearGradient(0, 0, TW * 0.72, 0);
  if (theme.isLight) {
    scrim.addColorStop(0, 'rgba(248, 248, 245, 0.97)');
    scrim.addColorStop(0.5, 'rgba(248, 248, 245, 0.88)');
    scrim.addColorStop(0.8, 'rgba(248, 248, 245, 0.18)');
    scrim.addColorStop(1, 'rgba(248, 248, 245, 0)');
  } else {
    scrim.addColorStop(0, 'rgba(7, 10, 18, 0.98)');
    scrim.addColorStop(0.48, 'rgba(7, 10, 18, 0.89)');
    scrim.addColorStop(0.78, 'rgba(7, 10, 18, 0.18)');
    scrim.addColorStop(1, 'rgba(7, 10, 18, 0)');
  }
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, TW, TH);

  // Accent vertical stripe
  ctx.fillStyle = theme.accentInk;
  ctx.fillRect(58, 178, 10, 356);

  // Crisp top eyebrow badge
  ctx.font = `800 24px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = theme.accentInk;
  ctx.fillText(sub.toUpperCase(), 92, 206);

  // Auto-fit massive ultra-legible 2-line hook text strictly within safe left column (<= 560px)
  const lines = hook
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2);

  lines.forEach((line, idx) => {
    const upper = line.toUpperCase();
    let fSize = 98;
    ctx.font = `900 ${fSize}px ${FONT}`;
    while (fSize > 56 && ctx.measureText(upper).width > 560) {
      fSize -= 4;
      ctx.font = `900 ${fSize}px ${FONT}`;
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    if (!theme.isLight) {
      ctx.shadowColor = 'rgba(0,0,0,0.75)';
      ctx.shadowBlur = 18;
    }
    ctx.fillStyle = idx === 0 ? theme.ink : theme.accentInk;
    ctx.fillText(upper, 92, 304 + idx * 106);
    ctx.shadowBlur = 0;
  });

  // Bottom duration chip (avoids bottom-right YT timestamp zone)
  const chipLabel = `${formatLongformTimecode(plan.totalDurationSec)}  ·  NO CUTS`;
  ctx.font = `800 22px ${FONT}`;
  const chipW = Math.max(210, ctx.measureText(chipLabel).width + 40);
  ctx.fillStyle = theme.isLight ? 'rgba(15,23,42,0.9)' : 'rgba(255,255,255,0.14)';
  rrect(ctx, 92, 488, chipW, 48, 8);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(chipLabel, 112, 512);

  ctx.restore();
}
