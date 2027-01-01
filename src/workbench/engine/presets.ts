import type { Voice } from './types.ts';

export const MELODY_ENGINES = new Set(['hop', 'rain', 'ring', 'multiply']);
export const LAYOUT_ENGINES = new Set([
  'hop',
  'rain',
  'ring',
  'multiply',
  'canon',
  'plinko',
  'sorting',
  'sortrace',
  'pendwave',
  'orbits',
  'pi',
  'rps',
  'spiro',
  'lissa',
  'epicycle',
  'times',
  'phyllo',
  'dpend',
  'lorenz',
  'galton',
  'race',
  'sieve',
  'chladni',
  'gravity',
  'polyrhythm',
  'torus3d',
  'escape',
  'chamfer',
]);

export const TEMPO_SCALE_PRESETS: readonly number[] = [0.75, 1, 1.25, 1.5, 1.75];

export const VOICE_OPTIONS: ReadonlyArray<{ id: Voice; labelZh: string }> = [
  { id: 'piano', labelZh: '三角钢琴 (Grand Piano)' },
  { id: 'harp', labelZh: '音乐会竖琴 (Harp)' },
  { id: 'musicbox', labelZh: '八音盒 (Music Box)' },
  { id: 'marimba', labelZh: '温暖马林巴 (Marimba)' },
  { id: 'kalimba', labelZh: '拇指琴 (Kalimba)' },
  { id: 'celesta', labelZh: '钢片琴 (Celesta)' },
  { id: 'rhodes', labelZh: '温暖电钢 (Rhodes)' },
  { id: 'bell', labelZh: '清亮钟琴 (Bell)' },
  { id: 'pizzicato', labelZh: '弦乐拨奏 (Pizzicato)' },
  { id: 'pluck', labelZh: '原声吉他拨弦 (Pluck)' },
  { id: 'click', labelZh: '清脆木击 (Click)' },
  { id: 'blip', labelZh: '柔和脉冲 (Blip)' },
  { id: 'thud', labelZh: '低频木鼓 (Thud)' },
  { id: 'pad', labelZh: '温暖铺底 (Pad)' },
  { id: 'tick', labelZh: '精密滴答 (Tick)' },
  { id: 'billiard', labelZh: '台球撞击 (Billiard)' },
  { id: 'pingpong', labelZh: '乒乓弹响 (Ping-Pong)' },
  { id: 'tennis', labelZh: '网球闷击 (Tennis)' },
];

export const SCALE_OPTIONS: ReadonlyArray<{ id: number; labelZh: string }> = [
  { id: 0, labelZh: 'C 大调五声音阶 (Pentatonic)' },
  { id: 1, labelZh: '多利亚调式 (Dorian)' },
  { id: 2, labelZh: '利底亚明亮调式 (Lydian)' },
  { id: 3, labelZh: '自然小调 (Natural Minor)' },
  { id: 4, labelZh: '日本平调子五声 (Hirajoshi)' },
  { id: 5, labelZh: '混合利底亚 (Mixolydian)' },
  { id: 6, labelZh: '和声小调 (Harmonic Minor)' },
  { id: 7, labelZh: '阴旋五声 (Insen)' },
];

export function clampTempoScale(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.round(Math.max(0.5, Math.min(2.5, value)) * 100) / 100;
}
