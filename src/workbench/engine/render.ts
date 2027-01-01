import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from 'mediabunny';
import { drawFrame, type FrameChapterBadge } from './frame.ts';
import { makeAudioBuffer, SR } from './audio.ts';
import type { LayoutSpec, Scene, Theme } from './types.ts';
import { LANDSCAPE_LAYOUT, PORTRAIT_LAYOUT } from './types.ts';

export interface RenderOpts {
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  onProgress: (p: number, stage: string) => void;
  token: { cancelled: boolean };
  chapter?: FrameChapterBadge;
}

export interface RenderResult {
  blob: Blob;
  ext: 'mp4' | 'webm';
  note: string;
}

const yieldUI = () =>
  new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });

export function webCodecsAvailable() {
  return typeof VideoEncoder !== 'undefined' && typeof AudioEncoder !== 'undefined';
}

export async function renderVideo(scene: Scene, theme: Theme, hook: string, o: RenderOpts): Promise<RenderResult> {
  o.onProgress(0, '合成音频');
  await yieldUI();
  const audio = makeAudioBuffer(
    scene.audio,
    scene.duration,
    scene.echo ?? true,
    scene.seamlessLoop ? 0.01 : 0.25
  );
  if (webCodecsAvailable()) {
    try {
      return await encodeWebCodecs(scene, theme, hook, audio, o);
    } catch (e) {
      if ((e as Error).message === 'cancelled') throw e;
      console.warn('WebCodecs 失败，改用实时录制', e);
    }
  }
  return recordRealtime(scene, theme, hook, audio, o);
}

function makeCanvas(o: RenderOpts) {
  const canvas = document.createElement('canvas');
  canvas.width = o.width;
  canvas.height = o.height;
  const ctx = canvas.getContext('2d', { alpha: false })!;
  return { canvas, ctx };
}

async function encodeWebCodecs(scene: Scene, theme: Theme, hook: string, audio: AudioBuffer, o: RenderOpts): Promise<RenderResult> {
  const { canvas, ctx } = makeCanvas(o);
  const combos: { fmt: 'mp4' | 'webm'; v: string[]; a: string[] }[] = [
    { fmt: 'mp4', v: ['avc', 'vp9', 'av1', 'hevc'], a: ['aac', 'opus', 'mp3'] },
    { fmt: 'webm', v: ['vp9', 'vp8', 'av1'], a: ['opus', 'vorbis'] },
  ];
  let chosen: { fmt: 'mp4' | 'webm'; vc: string; ac: string } | null = null;
  for (const c of combos) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vc = await getFirstEncodableVideoCodec(c.v as any, { width: o.width, height: o.height, bitrate: o.bitrate });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ac = await getFirstEncodableAudioCodec(c.a as any, { numberOfChannels: 2, sampleRate: SR, bitrate: 128e3 });
    if (vc && ac) {
      chosen = { fmt: c.fmt, vc, ac };
      break;
    }
  }
  if (!chosen) throw new Error('no encodable codec');
  const output = new Output({
    format: chosen.fmt === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vs = new CanvasSource(canvas, { codec: chosen.vc as any, bitrate: o.bitrate, keyFrameInterval: 2 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const as = new AudioBufferSource({ codec: chosen.ac as any, bitrate: 128e3 });
  output.addVideoTrack(vs, { frameRate: o.fps });
  output.addAudioTrack(as);
  await output.start();
  o.onProgress(0.02, '编码音频');
  await as.add(audio);
  const layout: LayoutSpec = o.width > o.height ? LANDSCAPE_LAYOUT : PORTRAIT_LAYOUT;
  const total = Math.max(1, Math.round(scene.duration * o.fps));
  ctx.setTransform(o.width / layout.w, 0, 0, o.height / layout.h, 0, 0);
  try {
    for (let i = 0; i < total; i++) {
      if (o.token.cancelled) {
        await output.cancel();
        throw new Error('cancelled');
      }
      ctx.save();
      drawFrame(ctx, scene, theme, hook, i / o.fps, layout, o.chapter);
      ctx.restore();
      await vs.add(i / o.fps, 1 / o.fps);
      if (i % 5 === 0) {
        o.onProgress(0.05 + 0.93 * (i / total), '渲染画面');
        await yieldUI();
      }
    }
    o.onProgress(0.98, '封装文件');
    await output.finalize();
    const buf = output.target.buffer!;
    if (!buf || buf.byteLength < 1024) {
      throw new Error('encoded output is empty');
    }
    const ext = chosen.fmt;
    return {
      blob: new Blob([buf], { type: ext === 'mp4' ? 'video/mp4' : 'video/webm' }),
      ext,
      note: `${chosen.fmt.toUpperCase()} · ${chosen.vc}/${chosen.ac}`,
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function recordRealtime(scene: Scene, theme: Theme, hook: string, audio: AudioBuffer, o: RenderOpts): Promise<RenderResult> {
  const layout: LayoutSpec = o.width > o.height ? LANDSCAPE_LAYOUT : PORTRAIT_LAYOUT;
  const { canvas, ctx } = makeCanvas(o);
  ctx.setTransform(o.width / layout.w, 0, 0, o.height / layout.h, 0, 0);
  // Avoid bare 'video/mp4' (can emit audio-only MP4 with 0 video frames in Chromium).
  // Prefer 'video/webm' before codec-pinned ',opus' strings which can return 0 bytes in some Chromium builds.
  const cands = [
    'video/webm',
    'video/webm;codecs=vp8',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/mp4;codecs=avc1.640028,mp4a.40.2',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  ];
  const mime = cands.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m));
  if (!mime) throw new Error('当前浏览器不支持视频导出，请使用最新版 Chrome / Edge');

  // Paint frame 0 before captureStream() so the video track always produces packets immediately
  ctx.save();
  drawFrame(ctx, scene, theme, hook, 0, layout, o.chapter);
  ctx.restore();

  const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ac = new AC();
  await ac.resume();
  const dest = ac.createMediaStreamDestination();
  const src = ac.createBufferSource();
  src.buffer = audio;
  src.connect(dest);
  const stream = canvas.captureStream(o.fps);
  dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
  try {
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: o.bitrate, audioBitsPerSecond: 128000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<void>((res) => (rec.onstop = () => res()));
    rec.start(500);
    const t0 = performance.now();
    src.start();
    await new Promise<void>((resolve) => {
      let rafId = 0;
      let timerId = 0;
      let finished = false;
      const step = () => {
        if (finished) return;
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (timerId) {
          clearTimeout(timerId);
          timerId = 0;
        }
        const t = (performance.now() - t0) / 1000;
        if (o.token.cancelled || t >= scene.duration) {
          finished = true;
          resolve();
          return;
        }
        ctx.save();
        drawFrame(ctx, scene, theme, hook, t, layout, o.chapter);
        ctx.restore();
        o.onProgress(t / scene.duration, '实时录制中');
        rafId = requestAnimationFrame(step);
        timerId = window.setTimeout(step, 50);
      };
      step();
    });
    if (rec.state === 'recording') {
      try {
        rec.requestData();
      } catch {
        // ignore if unsupported
      }
      rec.stop();
    }
    await done;
    if (o.token.cancelled) throw new Error('cancelled');
    const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type: mime.split(';')[0] });
    if (blob.size < 1024) {
      throw new Error('实时录制未生成有效视频数据，请改用最新版 Chrome / Edge 重试');
    }
    return { blob, ext, note: `实时录制 ${mime.split(';')[0]}` };
  } finally {
    stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
    try {
      await ac.close();
    } catch {
      // ignore
    }
    canvas.width = 0;
    canvas.height = 0;
  }
}
