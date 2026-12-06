import type { AudioEvent, Ctx, Scene, Theme } from './types.ts';
import { FONT, TAU, clamp, drawHudCard, easeOut, rrect, text } from './util.ts';

function wrapLines(ctx: Ctx, str: string, maxWidth: number): string[] {
  const tokens = str.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const lines: string[] = [];
  let cur = '';

  const pushWrappedToken = (tok: string) => {
    for (const ch of Array.from(tok)) {
      const test = cur + ch;
      if (ctx.measureText(test).width > maxWidth && cur) {
        lines.push(cur);
        cur = ch;
      } else {
        cur = test;
      }
    }
  };

  for (const w of tokens) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width <= maxWidth) {
      cur = test;
    } else if (ctx.measureText(w).width > maxWidth) {
      if (cur) {
        lines.push(cur);
        cur = '';
      }
      pushWrappedToken(w);
    } else {
      if (cur) lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

export interface EpisodeIntroChapterItem {
  index: number;
  title: string;
  engineLabel: string;
  durationSec: number;
}

export function buildEpisodeIntroScene(params: {
  title: string;
  subtitle: string;
  theme: Theme;
  totalDurationLabel: string;
  chapters: EpisodeIntroChapterItem[];
  durationSec?: number;
}): Scene {
  const duration = clamp(params.durationSec ?? 3.6, 2.5, 6.0);
  const { theme } = params;
  const chs = params.chapters.slice(0, 10);

  const audio: AudioEvent[] = [
    { t: 0.05, f: 130.81, voice: 'pad', d: duration - 0.15, v: 0.34, pan: 0 },
    { t: 0.12, f: 261.63, voice: 'rhodes', v: 0.42, pan: -0.22 },
    { t: 0.38, f: 329.63, voice: 'celesta', v: 0.42, pan: -0.06 },
    { t: 0.68, f: 392.0, voice: 'celesta', v: 0.46, pan: 0.12 },
    { t: 1.05, f: 523.25, voice: 'bell', v: 0.44, pan: 0.24 },
    { t: 1.65, f: 659.25, voice: 'celesta', v: 0.34, pan: 0 },
  ];

  return {
    duration,
    audio,
    echo: true,
    hideHudBar: true,
    draw(ctx: Ctx, t: number) {
      const w = 1920;
      const h = 1080;
      const u = clamp(t / duration, 0, 1);
      const fadeIn = easeOut(clamp(t / 0.45, 0, 1));
      const fadeOut = t > duration - 0.45 ? clamp((duration - t) / 0.45, 0, 1) : 1;
      const masterAlpha = fadeIn * fadeOut;

      ctx.save();
      ctx.globalAlpha = masterAlpha;

      // Architectural left frame & accent rule
      ctx.strokeStyle = theme.muted;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(96, 120);
      ctx.lineTo(w - 96, 120);
      ctx.moveTo(96, h - 104);
      ctx.lineTo(w - 96, h - 104);
      ctx.stroke();

      // Left column: Episode Title & Summary
      const leftX = 112;
      const maxTitleW = 880;
      text(ctx, 'WIDESCREEN EDITION · CURATED EPISODE', leftX, 200, 24, theme.accentInk, {
        align: 'left',
        weight: 800,
      });

      ctx.font = `800 60px ${FONT}`;
      let titleLines = wrapLines(ctx, params.title, maxTitleW);
      let fontSize = 60;
      if (titleLines.length > 3) {
        fontSize = 48;
        ctx.font = `800 ${fontSize}px ${FONT}`;
        titleLines = wrapLines(ctx, params.title, maxTitleW);
      }
      const lineH = fontSize * 1.18;
      titleLines.slice(0, 4).forEach((ln, idx) => {
        text(ctx, ln, leftX, 295 + idx * lineH, fontSize, theme.ink, {
          align: 'left',
          weight: 800,
        });
      });

      const afterTitleY = 295 + Math.min(4, titleLines.length) * lineH + 34;
      ctx.font = `500 26px ${FONT}`;
      const subLines = wrapLines(ctx, params.subtitle, maxTitleW);
      subLines.slice(0, 3).forEach((ln, idx) => {
        text(ctx, ln, leftX, afterTitleY + idx * 38, 26, theme.subInk, {
          align: 'left',
          weight: 500,
        });
      });

      // Metric strip
      const metricY = 795;
      drawHudCard(ctx, theme, leftX, metricY, 880, 124);
      text(ctx, `${params.chapters.length} CHAPTERS`, leftX + 44, metricY + 46, 26, theme.accentInk, {
        align: 'left',
        weight: 800,
      });
      text(ctx, `RUNTIME ${params.totalDurationLabel}`, leftX + 340, metricY + 46, 26, theme.ink, {
        align: 'left',
        weight: 800,
      });
      text(ctx, '16:9 · 60Hz STEREO', leftX + 640, metricY + 46, 24, theme.subInk, {
        align: 'left',
        weight: 700,
      });
      // Smooth intro progress bar inside metric strip
      ctx.fillStyle = theme.muted;
      rrect(ctx, leftX + 44, metricY + 84, 792, 10, 5);
      ctx.fill();
      ctx.fillStyle = theme.accentInk;
      rrect(ctx, leftX + 44, metricY + 84, Math.max(12, 792 * u), 10, 5);
      ctx.fill();

      // Right column: Chapter Index Roadmap Card
      const rx = 1068;
      const ry = 165;
      const rw = 740;
      const rh = 754;
      drawHudCard(ctx, theme, rx, ry, rw, rh, 'EPISODE CHAPTER INDEX');

      const rowStartY = ry + 112;
      const rowStep = Math.min(62, (rh - 140) / Math.max(1, chs.length));
      chs.forEach((ch, idx) => {
        const reveal = easeOut(clamp((t - (0.18 + idx * 0.14)) / 0.35, 0, 1));
        const y = rowStartY + idx * rowStep;
        const isFirst = idx === 0;
        ctx.save();
        ctx.globalAlpha = masterAlpha * reveal;
        if (isFirst) {
          ctx.fillStyle = theme.isLight ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.08)';
          rrect(ctx, rx + 24, y - rowStep * 0.4, rw - 48, rowStep * 0.8, 10);
          ctx.fill();
        }
        text(ctx, String(ch.index).padStart(2, '0'), rx + 54, y, 22, isFirst ? theme.accentInk : theme.subInk, {
          align: 'left',
          weight: 800,
        });
        const cleanTitle = ch.title.length > 34 ? `${ch.title.slice(0, 33)}…` : ch.title;
        text(ctx, cleanTitle, rx + 104, y, 22, isFirst ? theme.ink : theme.subInk, {
          align: 'left',
          weight: isFirst ? 800 : 600,
        });
        text(ctx, `${ch.durationSec}s`, rx + rw - 44, y, 20, theme.subInk, {
          align: 'right',
          weight: 700,
        });
        ctx.restore();
      });

      text(ctx, 'SEAMLESS CHAPTER TRANSITIONS · NO MID-ROLL CUTS', w / 2, h - 54, 20, theme.subInk, {
        weight: 700,
      });
      ctx.restore();
    },
  };
}

export function buildChapterBumperScene(params: {
  chapterIndex: number;
  totalChapters: number;
  title: string;
  hook: string;
  engineLabel: string;
  theme: Theme;
  durationSec?: number;
}): Scene {
  const duration = clamp(params.durationSec ?? 2.3, 1.8, 4.0);
  const { theme } = params;

  const audio: AudioEvent[] = [
    { t: 0.08, f: 196.0, voice: 'rhodes', v: 0.34, pan: -0.2 },
    { t: 0.24, f: 293.66, voice: 'celesta', v: 0.38, pan: 0.12 },
    { t: 0.56, f: 392.0, voice: 'bell', v: 0.32, pan: 0.25 },
  ];

  return {
    duration,
    audio,
    echo: true,
    hideHudBar: true,
    draw(ctx: Ctx, t: number) {
      const w = 1920;
      const h = 1080;
      const cx = w / 2;
      const cy = h / 2;
      const fadeIn = easeOut(clamp(t / 0.35, 0, 1));
      const fadeOut = t > duration - 0.35 ? clamp((duration - t) / 0.35, 0, 1) : 1;
      const alpha = fadeIn * fadeOut;

      ctx.save();
      ctx.globalAlpha = alpha;

      // Subtle watermark chapter numeral
      text(
        ctx,
        String(params.chapterIndex).padStart(2, '0'),
        cx,
        cy - 12,
        420,
        theme.muted,
        { weight: 800, alpha: theme.isLight ? 0.32 : 0.24 }
      );

      // Center framing plate
      const cardW = 1340;
      const cardH = 440;
      drawHudCard(ctx, theme, cx - cardW / 2, cy - cardH / 2, cardW, cardH);

      const numStr = `CHAPTER ${String(params.chapterIndex).padStart(2, '0')} OF ${String(params.totalChapters).padStart(2, '0')}`;
      text(ctx, `UP NEXT · ${numStr}`, cx, cy - 134, 26, theme.accentInk, { weight: 800 });

      const ruleW = 460 * easeOut(clamp(t / 0.55, 0, 1));
      ctx.strokeStyle = theme.accentInk;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(cx - ruleW / 2, cy - 90);
      ctx.lineTo(cx + ruleW / 2, cy - 90);
      ctx.stroke();

      ctx.font = `800 54px ${FONT}`;
      const lines = wrapLines(ctx, params.title, cardW - 140);
      const fSize = lines.length > 2 ? 44 : 52;
      const lh = fSize * 1.22;
      const baseTitleY = lines.length > 1 ? cy - 22 : cy - 8;
      lines.slice(0, 2).forEach((ln, idx) => {
        text(ctx, ln, cx, baseTitleY + idx * lh, fSize, theme.ink, { weight: 800 });
      });

      const metaText = params.hook
        ? `${params.hook} · ${params.engineLabel}`
        : params.engineLabel;
      text(ctx, metaText, cx, cy + 132, 26, theme.subInk, { weight: 600 });

      ctx.restore();
    },
  };
}

export function buildEpisodeOutroScene(params: {
  title: string;
  chaptersCount: number;
  totalDurationLabel: string;
  theme: Theme;
  durationSec?: number;
}): Scene {
  const duration = clamp(params.durationSec ?? 4.0, 2.8, 6.0);
  const { theme } = params;

  const audio: AudioEvent[] = [
    { t: 0.06, f: 130.81, voice: 'pad', d: duration - 0.35, v: 0.3, pan: 0 },
    { t: 0.14, f: 523.25, voice: 'bell', v: 0.38, pan: -0.2 },
    { t: 0.42, f: 392.0, voice: 'rhodes', v: 0.36, pan: 0.15 },
    { t: 0.78, f: 329.63, voice: 'celesta', v: 0.34, pan: -0.1 },
    { t: 1.18, f: 261.63, voice: 'bell', v: 0.42, pan: 0 },
  ];

  return {
    duration,
    audio,
    echo: true,
    hideHudBar: true,
    draw(ctx: Ctx, t: number) {
      const w = 1920;
      const h = 1080;
      const cx = w / 2;
      const fadeIn = easeOut(clamp(t / 0.45, 0, 1));
      const fadeOut = t > duration - 0.4 ? clamp((duration - t) / 0.4, 0, 1) : 1;
      ctx.save();
      ctx.globalAlpha = fadeIn * fadeOut;

      text(ctx, 'EPISODE COMPLETE · THANK YOU FOR WATCHING', cx, 130, 26, theme.accentInk, {
        weight: 800,
      });
      const cleanTitle = params.title.length > 68 ? `${params.title.slice(0, 67)}…` : params.title;
      text(ctx, cleanTitle, cx, 198, 42, theme.ink, { weight: 800 });
      text(
        ctx,
        `${params.chaptersCount} Deterministic Simulations · ${params.totalDurationLabel} Total Runtime`,
        cx,
        258,
        24,
        theme.subInk,
        { weight: 600 }
      );

      // Left & Right YouTube End-Screen safe element frames (16:9 standard positions)
      const boxW = 580;
      const boxH = 340;
      const boxY = 395;
      const leftBoxX = 140;
      const rightBoxX = w - 140 - boxW;

      for (const [bx, label, sub] of [
        [leftBoxX, 'NEXT SIMULATION', 'Recommended Full Episode'],
        [rightBoxX, 'PLAYLIST & ARCHIVE', 'Watch More Physics & Music'],
      ] as const) {
        drawHudCard(ctx, theme, bx, boxY, boxW, boxH);
        ctx.save();
        ctx.setLineDash([10, 8]);
        ctx.strokeStyle = theme.accentInk;
        ctx.globalAlpha *= 0.65;
        ctx.lineWidth = 2.5;
        rrect(ctx, bx + 20, boxY + 20, boxW - 40, boxH - 40, 16);
        ctx.stroke();
        ctx.restore();
        text(ctx, label, bx + boxW / 2, boxY + boxH / 2 - 14, 28, theme.ink, { weight: 800 });
        text(ctx, sub, bx + boxW / 2, boxY + boxH / 2 + 28, 20, theme.subInk, { weight: 600 });
      }

      // Center channel emblem ring
      const pulse = 1 + 0.04 * Math.sin(t * TAU * 0.8);
      ctx.save();
      ctx.strokeStyle = theme.accentInk;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, boxY + boxH / 2, 108 * pulse, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = theme.isLight ? 'rgba(255,255,255,0.72)' : 'rgba(15,23,42,0.72)';
      ctx.beginPath();
      ctx.arc(cx, boxY + boxH / 2, 102, 0, TAU);
      ctx.fill();
      text(ctx, 'SUBSCRIBE', cx, boxY + boxH / 2 - 10, 26, theme.ink, { weight: 800 });
      text(ctx, 'NEW EPISODES', cx, boxY + boxH / 2 + 24, 18, theme.accentInk, { weight: 700 });
      ctx.restore();

      text(ctx, 'DETERMINISTIC PHYSICS & PROCEDURAL STEREO AUDIO', cx, h - 88, 22, theme.subInk, {
        weight: 700,
      });

      ctx.restore();
    },
  };
}
