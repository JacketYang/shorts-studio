import { drawFrame, type FrameChapterBadge } from './frame.ts';
import { makeAudioBuffer } from './audio.ts';
import type { LayoutSpec, Scene, Theme } from './types.ts';
import { PORTRAIT_LAYOUT } from './types.ts';

export interface PreviewHandle {
  stop: () => void;
}

/** 在 canvas 上循环预览（带声音） */
export function startPreview(
  canvas: HTMLCanvasElement,
  scene: Scene,
  theme: Theme,
  hook: string,
  withSound: boolean,
  layout: LayoutSpec = PORTRAIT_LAYOUT,
  chapter?: FrameChapterBadge
): PreviewHandle {
  const ctx = canvas.getContext('2d')!;
  let stopped = false;
  let ac: AudioContext | null = null;
  let src: AudioBufferSourceNode | null = null;
  let t0 = performance.now();
  let buf: AudioBuffer | null = null;
  const startAudio = () => {
    if (!withSound || !buf) return;
    try {
      src?.stop();
    } catch { /* noop */ }
    ac = ac ?? new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    ac.resume();
    src = ac.createBufferSource();
    src.buffer = buf;
    src.connect(ac.destination);
    src.start();
  };
  if (withSound) {
    buf = makeAudioBuffer(
      scene.audio,
      scene.duration,
      scene.echo ?? true,
      scene.seamlessLoop ? 0.01 : 0.25
    );
    startAudio();
  }
  t0 = performance.now();
  let rafId = 0;
  const loop = () => {
    if (stopped) return;
    let t = (performance.now() - t0) / 1000;
    if (scene.seamlessLoop && scene.duration > 0) {
      if (t >= scene.duration) {
        const wraps = Math.floor(t / scene.duration);
        t0 += wraps * scene.duration * 1000;
        t = t % scene.duration;
        startAudio();
      }
    } else if (t > scene.duration + 0.6) {
      t0 = performance.now();
      t = 0;
      startAudio();
    }
    ctx.setTransform(canvas.width / layout.w, 0, 0, canvas.height / layout.h, 0, 0);
    ctx.save();
    drawFrame(ctx, scene, theme, hook, Math.min(t, scene.duration), layout, chapter);
    ctx.restore();
    rafId = requestAnimationFrame(loop);
  };
  loop();
  return {
    stop() {
      stopped = true;
      cancelAnimationFrame(rafId);
      try {
        src?.stop();
      } catch { /* noop */ }
      ac?.close();
    },
  };
}

export function drawStill(
  canvas: HTMLCanvasElement,
  scene: Scene,
  theme: Theme,
  hook: string,
  t: number,
  layout: LayoutSpec = PORTRAIT_LAYOUT,
  chapter?: FrameChapterBadge
) {
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(canvas.width / layout.w, 0, 0, canvas.height / layout.h, 0, 0);
  ctx.save();
  drawFrame(ctx, scene, theme, hook, t, layout, chapter);
  ctx.restore();
}
