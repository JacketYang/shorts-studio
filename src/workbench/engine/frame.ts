import { FONT, clamp, easeOut } from './util.ts';
import type { Ctx, LayoutSpec, Scene, Theme } from './types.ts';
import { PORTRAIT_LAYOUT } from './types.ts';

function wrap(ctx: Ctx, s: string, maxW: number): string[] {
  const words = s.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? cur + ' ' + w : w;
    if (ctx.measureText(test).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else cur = test;
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawStageBackground(ctx: Ctx, theme: Theme, layout: LayoutSpec, t: number, duration: number) {
  const w = layout.w;
  const h = layout.h;
  const isLand = layout.kind === 'landscape';
  const cy = isLand ? Math.round(h * 0.52) : Math.round(h * 0.47);
  const u = duration > 0 ? clamp(t / duration, 0, 1) : 0;

  // Base full-bleed background gradient (kept before any stroke/arc so bounds trackers ignore backdrop)
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, theme.bg[0]);
  g.addColorStop(1, theme.bg[1]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Subtle living ambient light drift synchronized to timeline progress
  const auraX = w * (0.5 + 0.12 * Math.sin(u * Math.PI * 2));
  const auraY = cy + (isLand ? 36 : 70) * Math.cos(u * Math.PI * 2);
  const auraR = Math.max(w, h) * (theme.isLight ? 0.42 : 0.52);
  const aura = ctx.createRadialGradient(auraX, auraY, 24, auraX, auraY, auraR);
  if (theme.isLight) {
    aura.addColorStop(0, 'rgba(255,255,255,0.42)');
    aura.addColorStop(1, 'rgba(255,255,255,0)');
  } else {
    aura.addColorStop(0, 'rgba(255,255,255,0.06)');
    aura.addColorStop(0.55, 'rgba(255,255,255,0.015)');
    aura.addColorStop(1, 'rgba(0,0,0,0.22)');
  }
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, w, h);

  if (theme.style === 'paper') {
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1.5;
    for (let x = 60; x < w; x += 60) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 60; y < h; y += 60) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    // Minimal Swiss corner registration ticks
    ctx.strokeStyle = theme.muted;
    ctx.lineWidth = 2.5;
    for (const [cx, cy2, dx, dy] of [
      [36, 36, 26, 26],
      [w - 36, 36, -26, 26],
      [36, h - 36, 26, -26],
      [w - 36, h - 36, -26, -26],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(cx + dx, cy2);
      ctx.lineTo(cx, cy2);
      ctx.lineTo(cx, cy2 + dy);
      ctx.stroke();
    }
  } else if (theme.style === 'blueprint') {
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    for (let x = 45; x < w; x += 45) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 45; y < h; y += 45) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.strokeStyle = theme.muted;
    ctx.lineWidth = 2;
    ctx.strokeRect(28, 28, w - 56, h - 56);
    // Subtle corner engineering ticks
    ctx.beginPath();
    ctx.moveTo(42, cy);
    ctx.lineTo(66, cy);
    ctx.moveTo(w - 66, cy);
    ctx.lineTo(w - 42, cy);
    ctx.stroke();
  } else if (theme.style === 'oscilloscope') {
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1.5;
    for (let x = 90; x < w; x += 90) {
      ctx.beginPath();
      ctx.moveTo(x, isLand ? 128 : 60);
      ctx.lineTo(x, h - (isLand ? 48 : 60));
      ctx.stroke();
    }
    for (let y = isLand ? 150 : 90; y < h - 40; y += 90) {
      ctx.beginPath();
      ctx.moveTo(40, y);
      ctx.lineTo(w - 40, y);
      ctx.stroke();
    }
    ctx.save();
    ctx.globalAlpha = isLand ? 0.28 : 0.7;
    ctx.strokeStyle = theme.muted;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w / 2, isLand ? 132 : 80);
    ctx.lineTo(w / 2, h - (isLand ? 48 : 80));
    ctx.moveTo(60, cy);
    ctx.lineTo(w - 60, cy);
    ctx.stroke();
    ctx.restore();
  } else if (theme.style === 'bauhaus') {
    ctx.strokeStyle = theme.muted;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(64, isLand ? 124 : 92);
    ctx.lineTo(w - 64, isLand ? 124 : 92);
    ctx.moveTo(64, isLand ? h - 44 : h - 96);
    ctx.lineTo(w - 64, isLand ? h - 44 : h - 96);
    ctx.stroke();
  } else {
    ctx.strokeStyle = theme.muted;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(32, 32, w - 64, h - 64);
  }
}

export interface FrameChapterBadge {
  index: number;
  total: number;
  label?: string;
}

export function drawFrame(
  ctx: Ctx,
  scene: Scene,
  theme: Theme,
  hook: string,
  t: number,
  layout: LayoutSpec = PORTRAIT_LAYOUT,
  chapter?: FrameChapterBadge
) {
  const w = layout.w;
  const h = layout.h;
  const isLand = layout.kind === 'landscape';
  drawStageBackground(ctx, theme, layout, t, scene.duration);
  ctx.save();
  scene.draw(ctx, t);
  ctx.restore();

  if (isLand && chapter) {
    ctx.save();
    ctx.font = `700 22px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = theme.accentInk;
    ctx.fillText(`CHAPTER ${String(chapter.index).padStart(2, '0')} / ${String(chapter.total).padStart(2, '0')}`, 64, 58);
    if (scene.duration > 0) {
      ctx.textAlign = 'right';
      ctx.fillStyle = theme.subInk;
      ctx.fillText(`${Math.min(t, scene.duration).toFixed(1)}s / ${scene.duration.toFixed(0)}s`, w - 64, 58);
    }
    ctx.restore();
  }

  if (hook && !scene.hideHook) {
    ctx.save();
    ctx.font = `800 ${isLand ? 42 : 64}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let lines = wrap(ctx, hook, isLand ? (chapter ? 1080 : 1460) : 920);
    if (lines.length > 2) {
      ctx.font = `800 ${isLand ? 36 : 52}px ${FONT}`;
      lines = wrap(ctx, hook, isLand ? (chapter ? 1160 : 1540) : 940);
    }
    const pop = easeOut(clamp(t / 0.28, 0, 1));
    const a = 0.9 + 0.1 * pop;
    ctx.globalAlpha = a;
    if (!theme.isLight) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = 10;
    } else {
      ctx.shadowColor = 'rgba(255,255,255,0.65)';
      ctx.shadowBlur = 6;
    }
    ctx.fillStyle = theme.ink;
    const lh = lines.length > 2 ? (isLand ? 40 : 60) : (isLand ? 46 : 72);
    const y0 = (isLand ? 58 : 236) - ((lines.length - 1) * lh) / 2 + (1 - pop) * -6;
    lines.slice(0, isLand ? 2 : 3).forEach((l, i) => ctx.fillText(l, w / 2, y0 + i * lh));
    ctx.restore();
  }
  if (scene.duration > 0 && !scene.hideHudBar) {
    const p = clamp(t / scene.duration, 0, 1);
    const barW = isLand ? 960 : 540;
    const barX = (w - barW) / 2;
    const barY = isLand ? 108 : 314;
    ctx.save();
    ctx.globalAlpha = theme.isLight ? 0.24 : 0.28;
    ctx.fillStyle = theme.muted;
    ctx.fillRect(barX, barY, barW, 5);
    ctx.globalAlpha = 0.92;
    ctx.fillStyle = p > 0.88 ? theme.successInk : theme.accentInk;
    ctx.fillRect(barX, barY, Math.max(8, barW * p), 5);
    ctx.restore();
  }
  void h;
}
