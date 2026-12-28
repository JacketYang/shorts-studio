import type { AudioEvent, BallSkin, Ctx, Theme } from './types.ts';

export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
export const easeOut = (t: number) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
export const TAU = Math.PI * 2;

export function mulberry32(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash(a: number, b = 0) {
  let h = Math.imul(a + 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return ((h >>> 0) % 100000) / 100000;
}

export const hsl = (h: number, s: number, l: number, a = 1) =>
  `hsla(${((h % 360) + 360) % 360},${s}%,${l}%,${a})`;

export const THEMES: Theme[] = [
  {
    name: 'Drafting Paper',
    labelZh: '制图纸白',
    style: 'paper',
    isLight: true,
    bg: ['#F7F4EC', '#EFE9DA'],
    ink: '#1A1917',
    subInk: '#5C564D',
    accentInk: '#B44318',
    muted: 'rgba(26,25,23,0.18)',
    grid: 'rgba(26,25,23,0.055)',
    successInk: '#15803D',
    accent: ['#C2410C', '#1D4ED8', '#0F766E', '#B45309', '#6D28D9', '#BE123C', '#047857', '#374151'],
  },
  {
    name: 'MIT Blueprint',
    labelZh: '工程蓝图',
    style: 'blueprint',
    isLight: false,
    bg: ['#0A192F', '#112240'],
    ink: '#F0F6FF',
    subInk: '#93B4D4',
    accentInk: '#64FFDA',
    muted: 'rgba(147,180,212,0.22)',
    grid: 'rgba(100,255,218,0.065)',
    successInk: '#64FFDA',
    accent: ['#64FFDA', '#38BDF8', '#FBBF24', '#FB7185', '#A78BFA', '#34D399', '#F97316', '#E2E8F0'],
  },
  {
    name: 'Swiss Bauhaus',
    labelZh: '包豪斯',
    style: 'bauhaus',
    isLight: true,
    bg: ['#FAF8F4', '#F1EDE3'],
    ink: '#121212',
    subInk: '#525252',
    accentInk: '#D62828',
    muted: 'rgba(18,18,18,0.17)',
    grid: 'rgba(18,18,18,0.045)',
    successInk: '#166534',
    accent: ['#D62828', '#003049', '#F77F00', '#2A9D8F', '#E09F3E', '#4361EE', '#111111', '#9E2A2B'],
  },
  {
    name: 'Phosphor Scope',
    labelZh: '示波器绿',
    style: 'oscilloscope',
    isLight: false,
    bg: ['#04110B', '#082016'],
    ink: '#DCFCE7',
    subInk: '#86EFAC',
    accentInk: '#4ADE80',
    muted: 'rgba(134,239,172,0.2)',
    grid: 'rgba(74,222,128,0.075)',
    successInk: '#34D399',
    accent: ['#4ADE80', '#22D3EE', '#FACC15', '#A3E635', '#2DD4BF', '#FB923C', '#38BDF8', '#E879F9'],
  },
  {
    name: 'Warm Obsidian',
    labelZh: '暖曜黑金',
    style: 'editorial',
    isLight: false,
    bg: ['#121214', '#1D1B20'],
    ink: '#F5F3EE',
    subInk: '#A8A29E',
    accentInk: '#E5A93C',
    muted: 'rgba(245,243,238,0.18)',
    grid: 'rgba(229,169,60,0.05)',
    successInk: '#6EE7B7',
    accent: ['#E5A93C', '#E07A5F', '#81B29A', '#60A5FA', '#F2CC8F', '#C084FC', '#F472B6', '#38BDF8'],
  },
  {
    name: 'Nordic Slate',
    labelZh: '北欧极简灰',
    style: 'paper',
    isLight: true,
    bg: ['#F1F5F9', '#E2E8F0'],
    ink: '#0F172A',
    subInk: '#475569',
    accentInk: '#0369A1',
    muted: 'rgba(15,23,42,0.18)',
    grid: 'rgba(15,23,42,0.055)',
    successInk: '#15803D',
    accent: ['#0284C7', '#E11D48', '#0D9488', '#D97706', '#4F46E5', '#1E293B', '#059669', '#9333EA'],
  },
  {
    name: 'Botanical Studio',
    labelZh: '博物植物志',
    style: 'bauhaus',
    isLight: true,
    bg: ['#F3F6F0', '#E6ECE1'],
    ink: '#1B2A21',
    subInk: '#4A6052',
    accentInk: '#B45309',
    muted: 'rgba(27,42,33,0.18)',
    grid: 'rgba(27,42,33,0.05)',
    successInk: '#15803D',
    accent: ['#2D6A4F', '#C85A32', '#D97706', '#2B5B84', '#7F4F24', '#6D28D9', '#40916C', '#BC4749'],
  },
  {
    name: 'Concert Velvet',
    labelZh: '音乐厅丝绒',
    style: 'concert',
    isLight: false,
    bg: ['#160E24', '#26173D'],
    ink: '#FAF5FF',
    subInk: '#C4B5FD',
    accentInk: '#FBBF24',
    muted: 'rgba(250,245,255,0.2)',
    grid: 'rgba(251,191,36,0.045)',
    successInk: '#6EE7B7',
    accent: ['#FBBF24', '#F472B6', '#38BDF8', '#34D399', '#A78BFA', '#FB7185', '#2DD4BF', '#FDE68A'],
  },
];

export const pal = (th: Theme, i: number) => th.accent[((i % th.accent.length) + th.accent.length) % th.accent.length];

export function seriesColor(th: Theme, i: number, total: number, preferPalette = false): string {
  if (preferPalette || th.style === 'bauhaus' || th.style === 'paper') {
    return pal(th, i);
  }
  const frac = total > 1 ? i / total : 0.5;
  const hue = (frac * 290 + (th.style === 'blueprint' ? 165 : th.style === 'oscilloscope' ? 115 : 0)) % 360;
  return hsl(hue, th.isLight ? 72 : 82, th.isLight ? 42 : 62);
}

export function halo(ctx: Ctx, x: number, y: number, r: number, color: string, alpha = 0.5) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  const a = ctx.globalAlpha;
  ctx.globalAlpha = a * alpha;
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = a;
}

export interface BallSkinMeta {
  id: BallSkin;
  labelZh: string;
  swatch: string;
}

export const BALL_SKINS: ReadonlyArray<BallSkinMeta> = [
  { id: 'classic', labelZh: '经典光球', swatch: 'radial-gradient(circle at 32% 30%, #ffffff, #38bdf8 48%, #0369a1 100%)' },
  { id: 'billiard', labelZh: '台球桌球', swatch: 'radial-gradient(circle at 32% 28%, #ffffff 0%, #dc2626 30%, #7f1d1d 100%)' },
  { id: 'tennis', labelZh: '毛毡网球', swatch: 'radial-gradient(circle at 32% 28%, #f4ff81 0%, #c6e618 52%, #6b8808 100%)' },
  { id: 'pingpong', labelZh: '乒乓球', swatch: 'radial-gradient(circle at 32% 28%, #fff1df 0%, #fb923c 48%, #b44308 100%)' },
  { id: 'marble', labelZh: '玻璃弹珠', swatch: 'radial-gradient(circle at 30% 28%, #ffffff 0%, #34d399 42%, #0f766e 100%)' },
];

const BALL_SKIN_SET = new Set<string>(BALL_SKINS.map((s) => s.id));
let activeBallSkin: BallSkin = 'classic';
let activeSkinSlots: Map<string, number> = new Map();

export function normalizeBallSkin(value: unknown): BallSkin {
  return typeof value === 'string' && BALL_SKIN_SET.has(value) ? (value as BallSkin) : 'classic';
}

export function getActiveBallSkin(): BallSkin {
  return activeBallSkin;
}

export function withBallSkin<T>(skin: BallSkin, fn: () => T): T {
  const prevSkin = activeBallSkin;
  const prevSlots = activeSkinSlots;
  activeBallSkin = normalizeBallSkin(skin);
  activeSkinSlots = new Map();
  try {
    return fn();
  } finally {
    activeBallSkin = prevSkin;
    activeSkinSlots = prevSlots;
  }
}

function getSkinSlot(color: string): number {
  const existing = activeSkinSlots.get(color);
  if (existing !== undefined) return existing;
  const next = activeSkinSlots.size;
  activeSkinSlots.set(color, next);
  return next;
}

function hashColorString(color: string): number {
  let h = 2166136261;
  for (let i = 0; i < color.length; i++) {
    h ^= color.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function ballSkinColor(color: string): string {
  if (activeBallSkin === 'billiard') {
    const slot = getSkinSlot(color);
    return BILLIARD_PALETTE[slot % BILLIARD_PALETTE.length].hex;
  }
  if (activeBallSkin === 'tennis') {
    return '#C8E61E';
  }
  if (activeBallSkin === 'pingpong') {
    const slot = getSkinSlot(color);
    return slot % 2 === 0 ? '#F97316' : '#ECE6DA';
  }
  return color;
}

const BILLIARD_PALETTE: ReadonlyArray<{ num: number; hex: string; stripe: boolean }> = [
  { num: 1, hex: '#EAB308', stripe: false },
  { num: 2, hex: '#1D4ED8', stripe: false },
  { num: 3, hex: '#DC2626', stripe: false },
  { num: 4, hex: '#5B21B6', stripe: false },
  { num: 5, hex: '#EA580C', stripe: false },
  { num: 6, hex: '#15803D', stripe: false },
  { num: 7, hex: '#7F1D1D', stripe: false },
  { num: 8, hex: '#171717', stripe: false },
  { num: 9, hex: '#EAB308', stripe: true },
  { num: 10, hex: '#1D4ED8', stripe: true },
  { num: 11, hex: '#DC2626', stripe: true },
  { num: 12, hex: '#5B21B6', stripe: true },
  { num: 13, hex: '#EA580C', stripe: true },
  { num: 14, hex: '#15803D', stripe: true },
  { num: 15, hex: '#7F1D1D', stripe: true },
];

function drawBilliardBall(ctx: Ctx, x: number, y: number, r: number, color: string, isLight: boolean) {
  const h = hashColorString(color);
  const slot = getSkinSlot(color);
  const info = BILLIARD_PALETTE[slot % BILLIARD_PALETTE.length];
  const tilt = ((h % 100) / 100 - 0.5) * 0.55;

  ctx.save();
  // Grounded contact shadow
  ctx.fillStyle = isLight ? 'rgba(15,23,42,0.22)' : 'rgba(0,0,0,0.42)';
  ctx.beginPath();
  ctx.arc(x + r * 0.16, y + r * 0.22, r * 1.02, 0, TAU);
  ctx.fill();

  // Clip sphere body
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.clip();

  // Base fill (ivory for stripe, rich phenolic resin for solid)
  ctx.fillStyle = info.stripe ? '#F7F2E7' : info.hex;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);

  if (info.stripe) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);
    ctx.fillStyle = info.hex;
    ctx.fillRect(-r * 1.2, -r * 0.56, r * 2.4, r * 1.12);
    ctx.restore();
  }

  // Spherical ambient shading
  const shade = ctx.createRadialGradient(x - r * 0.34, y - r * 0.38, r * 0.08, x, y, r * 1.04);
  shade.addColorStop(0, 'rgba(255,255,255,0.24)');
  shade.addColorStop(0.45, 'rgba(255,255,255,0)');
  shade.addColorStop(0.78, 'rgba(0,0,0,0.22)');
  shade.addColorStop(1, 'rgba(0,0,0,0.52)');
  ctx.fillStyle = shade;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);

  // Number badge (only when large enough to read cleanly)
  if (r >= 8.5) {
    const badgeR = r * 0.44;
    const bx = x + Math.sin(tilt) * r * 0.08;
    const by = y - Math.cos(tilt) * r * 0.04;
    ctx.fillStyle = '#FAF7F0';
    ctx.beginPath();
    ctx.arc(bx, by, badgeR, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#141414';
    ctx.font = `900 ${Math.max(6, Math.round(r * 0.54))}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(info.num), bx, by + r * 0.02);
  }

  // Sharp phenolic lacquer highlight window
  ctx.save();
  ctx.translate(x - r * 0.32, y - r * 0.36);
  ctx.rotate(-0.68);
  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.24, r * 0.13, 0, 0, TAU);
  ctx.fill();
  ctx.restore();

  // Subtle lower-right rim bounce
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = Math.max(0.8, r * 0.06);
  ctx.beginPath();
  ctx.arc(x, y, r * 0.94, 0.25, 1.45);
  ctx.stroke();

  ctx.restore();

  // Crisp outer edge
  ctx.save();
  ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.34)' : 'rgba(255,255,255,0.18)';
  ctx.lineWidth = Math.max(1, r * 0.06);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

function drawTennisBall(ctx: Ctx, x: number, y: number, r: number, color: string, isLight: boolean) {
  const h = hashColorString(color);
  const rot = ((h % 360) * Math.PI) / 180;

  ctx.save();
  // Grounded contact shadow
  ctx.fillStyle = isLight ? 'rgba(15,23,42,0.2)' : 'rgba(0,0,0,0.4)';
  ctx.beginPath();
  ctx.arc(x + r * 0.15, y + r * 0.2, r * 1.03, 0, TAU);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.clip();

  // Optic chartreuse felt gradient
  const felt = ctx.createRadialGradient(x - r * 0.34, y - r * 0.36, r * 0.08, x + r * 0.08, y + r * 0.08, r * 1.08);
  felt.addColorStop(0, '#F3FF72');
  felt.addColorStop(0.42, '#CBE91E');
  felt.addColorStop(0.78, '#8FB20B');
  felt.addColorStop(1, '#556C06');
  ctx.fillStyle = felt;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);

  // Deterministic felt fuzz micro-texture (zero flicker across frames)
  const specks = Math.min(28, Math.max(8, Math.round(r * 0.9)));
  for (let i = 0; i < specks; i++) {
    const a = hash(h, i * 2) * TAU;
    const dist = Math.sqrt(hash(h, i * 2 + 1)) * r * 0.88;
    const sx = x + Math.cos(a) * dist;
    const sy = y + Math.sin(a) * dist;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,220,0.28)' : 'rgba(65,86,4,0.22)';
    ctx.fillRect(sx, sy, Math.max(1, r * 0.07), Math.max(1, r * 0.07));
  }

  // Twin curved white rubber seams with subtle recessed groove
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  const seamW = Math.max(1.0, r * 0.095);
  for (const dir of [-1, 1]) {
    ctx.strokeStyle = 'rgba(62,78,6,0.34)';
    ctx.lineWidth = seamW * 1.4;
    ctx.beginPath();
    ctx.arc(dir * r * 1.02, 0, r * 0.72, 0, TAU);
    ctx.stroke();

    ctx.strokeStyle = '#F8FAFC';
    ctx.lineWidth = seamW;
    ctx.beginPath();
    ctx.arc(dir * r * 1.02, 0, r * 0.72, 0, TAU);
    ctx.stroke();
  }
  ctx.restore();

  ctx.restore();

  // Soft fuzzy edge contour
  ctx.save();
  ctx.strokeStyle = isLight ? 'rgba(72,92,8,0.42)' : 'rgba(232,255,112,0.34)';
  ctx.lineWidth = Math.max(1, r * 0.07);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

function drawPingPongBall(ctx: Ctx, x: number, y: number, r: number, color: string, isLight: boolean) {
  const h = hashColorString(color);
  const slot = getSkinSlot(color);
  const isOrange = slot % 2 === 0;
  const rot = ((h % 100) / 100 - 0.5) * 0.85;

  ctx.save();
  // Grounded shadow
  ctx.fillStyle = isLight ? 'rgba(15,23,42,0.18)' : 'rgba(0,0,0,0.36)';
  ctx.beginPath();
  ctx.arc(x + r * 0.14, y + r * 0.19, r * 1.02, 0, TAU);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.clip();

  // Matte-satin ABS shell gradient
  const shell = ctx.createRadialGradient(x - r * 0.36, y - r * 0.38, r * 0.08, x + r * 0.1, y + r * 0.1, r * 1.1);
  if (isOrange) {
    shell.addColorStop(0, '#FFE4C2');
    shell.addColorStop(0.26, '#FF9635');
    shell.addColorStop(0.68, '#F97316');
    shell.addColorStop(1, '#B44308');
  } else {
    shell.addColorStop(0, '#FFFFFF');
    shell.addColorStop(0.45, '#F5F0E6');
    shell.addColorStop(0.82, '#DDD6C7');
    shell.addColorStop(1, '#B7AEA0');
  }
  ctx.fillStyle = shell;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);

  // Subtle curved equatorial manufacturing seam
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.strokeStyle = isOrange ? 'rgba(120,42,4,0.22)' : 'rgba(100,92,80,0.22)';
  ctx.lineWidth = Math.max(0.8, r * 0.045);
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 1.04, r * 0.24, 0, 0, Math.PI);
  ctx.stroke();

  // Tiny clean tournament stamp on bigger balls
  if (r >= 13) {
    ctx.fillStyle = isOrange ? 'rgba(255,255,255,0.62)' : 'rgba(220,38,38,0.62)';
    ctx.font = `800 ${Math.max(5, Math.round(r * 0.26))}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('★★★', 0, -r * 0.34);
  }
  ctx.restore();

  // Soft satin highlight (intentionally broad, not glassy mirror)
  ctx.fillStyle = 'rgba(255,255,255,0.34)';
  ctx.beginPath();
  ctx.arc(x - r * 0.3, y - r * 0.32, r * 0.28, 0, TAU);
  ctx.fill();

  ctx.restore();

  ctx.save();
  ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.22)' : 'rgba(255,255,255,0.22)';
  ctx.lineWidth = Math.max(1, r * 0.06);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

function drawMarbleBall(ctx: Ctx, x: number, y: number, r: number, color: string, haloR: number, isLight: boolean) {
  const h = hashColorString(color);
  const rot = ((h % 360) * Math.PI) / 180;

  ctx.save();
  if (isLight) {
    // Grounded shadow + tiny refracted caustic spot
    ctx.fillStyle = 'rgba(15,23,42,0.18)';
    ctx.beginPath();
    ctx.arc(x + r * 0.14, y + r * 0.2, r * 1.02, 0, TAU);
    ctx.fill();
    halo(ctx, x + r * 0.22, y + r * 0.32, r * 0.65, color, 0.32);
  } else if (haloR > 0) {
    halo(ctx, x, y, r * Math.min(haloR, 1.9), color, 0.28);
  }

  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.clip();

  // Translucent jewel glass base
  const glass = ctx.createRadialGradient(x - r * 0.28, y - r * 0.3, r * 0.06, x, y, r * 1.02);
  glass.addColorStop(0, '#FFFFFF');
  glass.addColorStop(0.24, color);
  glass.addColorStop(0.76, color);
  glass.addColorStop(1, 'rgba(10,14,24,0.88)');
  ctx.fillStyle = glass;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);

  // Internal cat's-eye glass swirl ribbons
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.62)';
  ctx.lineWidth = Math.max(1.2, r * 0.22);
  ctx.beginPath();
  ctx.moveTo(-r * 0.72, -r * 0.18);
  ctx.bezierCurveTo(-r * 0.2, r * 0.42, r * 0.25, -r * 0.46, r * 0.76, r * 0.18);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255,255,255,0.3)';
  ctx.lineWidth = Math.max(1, r * 0.11);
  ctx.beginPath();
  ctx.moveTo(-r * 0.65, r * 0.22);
  ctx.bezierCurveTo(-r * 0.1, -r * 0.32, r * 0.22, r * 0.38, r * 0.66, -r * 0.24);
  ctx.stroke();
  ctx.restore();

  // Crisp upper-left glass specular dot
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.beginPath();
  ctx.arc(x - r * 0.36, y - r * 0.36, Math.max(1.2, r * 0.16), 0, TAU);
  ctx.fill();

  // Soft lower-right internal caustic reflection
  ctx.fillStyle = 'rgba(255,255,255,0.34)';
  ctx.beginPath();
  ctx.arc(x + r * 0.32, y + r * 0.34, Math.max(1.2, r * 0.22), 0, TAU);
  ctx.fill();

  ctx.restore();

  // Subtle rim thickness ring
  ctx.save();
  ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.28)' : 'rgba(255,255,255,0.34)';
  ctx.lineWidth = Math.max(1, r * 0.08);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

export function ball(ctx: Ctx, x: number, y: number, r: number, color: string, haloR = 2.6, isLight = false) {
  if (r <= 0.5) return;
  if (activeBallSkin === 'billiard') {
    drawBilliardBall(ctx, x, y, r, color, isLight);
    return;
  }
  if (activeBallSkin === 'tennis') {
    drawTennisBall(ctx, x, y, r, color, isLight);
    return;
  }
  if (activeBallSkin === 'pingpong') {
    drawPingPongBall(ctx, x, y, r, color, isLight);
    return;
  }
  if (activeBallSkin === 'marble') {
    drawMarbleBall(ctx, x, y, r, color, haloR, isLight);
    return;
  }
  if (isLight) {
    ctx.save();
    ctx.fillStyle = 'rgba(15,23,42,0.14)';
    ctx.beginPath();
    ctx.arc(x + r * 0.14, y + r * 0.18, r * 1.02, 0, TAU);
    ctx.fill();
    const g = ctx.createRadialGradient(x - r * 0.32, y - r * 0.35, r * 0.08, x, y, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.28, color);
    g.addColorStop(1, color);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(18,18,18,0.28)';
    ctx.lineWidth = Math.max(1.2, r * 0.1);
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (haloR > 0) halo(ctx, x, y, r * Math.min(haloR, 2.0), color, 0.26);
  const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.32, color);
  g.addColorStop(1, color);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

export function rrect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export const FONT = '"Inter","Segoe UI","Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif';

export function text(ctx: Ctx, s: string, x: number, y: number, size: number, color: string, opts: { align?: CanvasTextAlign; weight?: number; alpha?: number } = {}) {
  ctx.save();
  ctx.font = `${opts.weight ?? 800} ${size}px ${FONT}`;
  ctx.textAlign = opts.align ?? 'center';
  ctx.textBaseline = 'middle';
  ctx.globalAlpha *= opts.alpha ?? 1;
  ctx.fillStyle = color;
  ctx.fillText(s, x, y);
  ctx.restore();
}

export const SCALES: { name: string; intervals: number[] }[] = [
  { name: 'Pentatonic', intervals: [0, 2, 4, 7, 9] },
  { name: 'Dorian', intervals: [0, 2, 3, 5, 7, 9, 10] },
  { name: 'Lydian', intervals: [0, 2, 4, 6, 7, 9, 11] },
  { name: 'Natural Minor', intervals: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'Hirajoshi', intervals: [0, 2, 3, 7, 8] },
  { name: 'Mixolydian', intervals: [0, 2, 4, 5, 7, 9, 10] },
  { name: 'Harmonic Minor', intervals: [0, 2, 3, 5, 7, 8, 11] },
  { name: 'Insen', intervals: [0, 1, 5, 7, 10] },
];

export function scaleFreqs(scaleIdx: number, root: number, count: number): number[] {
  const iv = SCALES[((scaleIdx % SCALES.length) + SCALES.length) % SCALES.length].intervals;
  const len = iv.length;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    out.push(root * Math.pow(2, (iv[i % len] + 12 * Math.floor(i / len)) / 12));
  }
  return out;
}

export function pentatonic(root: number, count: number): number[] {
  return scaleFreqs(0, root, count);
}

export function ambient(
  rng: () => number,
  dur: number,
  rate: number,
  root = 261.63,
  voice: AudioEvent['voice'] = 'bell',
  scaleIdx = 0
): AudioEvent[] {
  const sc = scaleFreqs(scaleIdx, root / 2, 16);
  const ev: AudioEvent[] = [];
  let idx = 7;
  for (let t = 0.08; t < dur - 0.8; t += 1 / rate) {
    idx = clamp(idx + Math.floor(rng() * 5) - 2, 0, sc.length - 1);
    ev.push({ t: t + rng() * 0.04, f: sc[idx], voice, v: 0.48, pan: rng() - 0.5 });
  }
  ev.push({ t: 0.06, f: root / 4, voice: 'pad', d: Math.max(2, dur - 0.5), v: 0.42 });
  return ev;
}

/** Binary search: last index i such that arr[i] <= x, -1 if none */
export function lastLE(arr: ArrayLike<number>, x: number) {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= x) { ans = m; lo = m + 1; } else hi = m - 1;
  }
  return ans;
}

export const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US');

export function drawHudCard(
  ctx: Ctx,
  theme: Theme,
  x: number,
  y: number,
  w: number,
  h: number,
  kicker?: string
) {
  ctx.save();
  ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.68)' : 'rgba(10,16,32,0.52)';
  rrect(ctx, x, y, w, h, 22);
  ctx.fill();
  ctx.strokeStyle = theme.muted;
  ctx.lineWidth = 2;
  ctx.stroke();
  if (kicker) {
    text(ctx, kicker, x + 32, y + 36, 22, theme.accentInk, { align: 'left', weight: 800, alpha: 0.92 });
    ctx.strokeStyle = theme.muted;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x + 28, y + 62);
    ctx.lineTo(x + w - 28, y + 62);
    ctx.stroke();
  }
  ctx.restore();
}

export function shockwave(
  ctx: Ctx,
  x: number,
  y: number,
  ageNorm: number,
  maxRadius: number,
  color: string,
  lineWidth = 4
) {
  if (ageNorm < 0 || ageNorm > 1) return;
  const p = easeOut(ageNorm);
  const alpha = (1 - ageNorm) * (1 - ageNorm);
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.2, lineWidth * (1 - ageNorm * 0.6));
  ctx.globalAlpha *= alpha * 0.78;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(4, maxRadius * p), 0, TAU);
  ctx.stroke();
  if (ageNorm < 0.72) {
    const p2 = easeOut(clamp(ageNorm * 0.65, 0, 1));
    ctx.globalAlpha *= 0.45;
    ctx.lineWidth = Math.max(1, lineWidth * 0.55);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(3, maxRadius * p2 * 0.68), 0, TAU);
    ctx.stroke();
  }
  ctx.restore();
}

export function ribbonTrail(
  ctx: Ctx,
  pts: ReadonlyArray<readonly [number, number]>,
  maxWidth: number,
  color: string,
  isLight: boolean
) {
  const n = pts.length;
  if (n < 2) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const buckets = 6;
  for (let b = 0; b < buckets; b++) {
    const i0 = Math.floor((b / buckets) * (n - 1));
    const i1 = Math.min(n - 1, Math.ceil(((b + 1) / buckets) * (n - 1)));
    if (i1 <= i0) continue;
    const frac = (b + 1) / buckets;
    ctx.globalAlpha = (isLight ? 0.14 : 0.18) + frac * (isLight ? 0.58 : 0.7);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.4, maxWidth * (0.2 + 0.8 * frac));
    ctx.beginPath();
    ctx.moveTo(pts[i0][0], pts[i0][1]);
    for (let i = i0 + 1; i <= i1; i++) {
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.stroke();
  }
  ctx.restore();
}


