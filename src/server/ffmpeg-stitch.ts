export interface StitchInputMeta {
  path: string;
  durationSec: number;
  hasAudio: boolean;
  width?: number;
  height?: number;
  kind?: 'intro' | 'bumper' | 'chapter' | 'outro';
}

export interface ProbedMediaInfo {
  durationSec: number;
  audioDurationSec: number;
  hasVideo: boolean;
  hasAudio: boolean;
  videoPackets: number | null;
  audioPackets: number | null;
  width: number;
  height: number;
}

export interface PlannedStitchChunk {
  index: number;
  inputs: StitchInputMeta[];
  inputIndices: number[];
  fadeSec: number;
  fadeInHeadSec: number;
  fadeOutTailSec: number;
  expectedDurationSec: number;
}

export interface CompilationStitchPlan {
  width: number;
  height: number;
  fadeSec: number;
  chunks: PlannedStitchChunk[];
  inputStartOffsetsSec: number[];
  estimatedTotalSec: number;
}

export function computeCompilationFadeSec(inputs: Array<{ durationSec: number }>): number {
  if (inputs.length < 2) return 0;
  const minDur = Math.min(...inputs.map((x) => x.durationSec || 0));
  return minDur >= 1.8 ? 0.45 : 0;
}

function parseFrameRate(rateStr?: string): number {
  if (!rateStr || typeof rateStr !== 'string') return 0;
  const parts = rateStr.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return num / den;
    }
  }
  const single = Number(rateStr);
  return Number.isFinite(single) && single > 0 ? single : 0;
}

function parseNonNegativeInt(val: unknown): number | null {
  if (val === undefined || val === null || val === '' || val === 'N/A') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

export function parseFfprobeOutput(jsonText: string): ProbedMediaInfo {
  try {
    const parsed = JSON.parse(jsonText) as {
      format?: { duration?: string | number };
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        duration?: string | number;
        r_frame_rate?: string;
        avg_frame_rate?: string;
        nb_frames?: string | number;
        nb_read_packets?: string | number;
      }>;
    };
    const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
    const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');
    const formatDur = Number(parsed.format?.duration ?? 0);
    const videoDur = Number(vStream?.duration ?? 0);
    const audioDur = Number(aStream?.duration ?? 0);
    const videoPackets = parseNonNegativeInt(vStream?.nb_read_packets) ?? parseNonNegativeInt(vStream?.nb_frames);
    const audioPackets = parseNonNegativeInt(aStream?.nb_read_packets) ?? parseNonNegativeInt(aStream?.nb_frames);

    let durationSec = 0;

    if (Number.isFinite(videoDur) && videoDur > 0 && Number.isFinite(formatDur) && formatDur > 0) {
      // Prefer video duration if container duration is inflated by trailing silence/muxing slack
      durationSec = Math.min(videoDur, formatDur);
    } else if (Number.isFinite(videoDur) && videoDur > 0) {
      durationSec = videoDur;
    } else if (vStream && Number.isFinite(formatDur) && formatDur > 0) {
      durationSec = formatDur;
    } else if (vStream?.nb_read_packets) {
      const pkts = Number(vStream.nb_read_packets);
      const fps = parseFrameRate(vStream.avg_frame_rate) || parseFrameRate(vStream.r_frame_rate) || 30;
      if (Number.isFinite(pkts) && pkts > 0 && fps > 0) {
        durationSec = pkts / fps;
      }
    } else if (Number.isFinite(formatDur) && formatDur > 0) {
      durationSec = formatDur;
    }

    const audioDurationSec = Number.isFinite(audioDur) && audioDur > 0 ? audioDur : 0;
    const hasVideo = Boolean(vStream) && (videoPackets === null || videoPackets > 0);
    // Treat an audio stream header with 0 packets or near-zero duration (< 0.25s) as unusable so acrossfade never starves
    const hasAudio =
      Boolean(aStream) &&
      (audioPackets === null || audioPackets > 0) &&
      (audioDurationSec === 0 || audioDurationSec >= 0.25);

    return {
      durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
      audioDurationSec,
      hasVideo,
      hasAudio,
      videoPackets,
      audioPackets,
      width: Number(vStream?.width ?? 0) || 0,
      height: Number(vStream?.height ?? 0) || 0,
    };
  } catch {
    return {
      durationSec: 0,
      audioDurationSec: 0,
      hasVideo: false,
      hasAudio: false,
      videoPackets: null,
      audioPackets: null,
      width: 0,
      height: 0,
    };
  }
}

export function planCompilationStitch(
  inputs: StitchInputMeta[],
  options: {
    aspect: '16:9' | '9:16';
    resolution?: '720' | '1080';
    fadeSec?: number;
    maxChunkInputs?: number;
  }
): CompilationStitchPlan {
  const isLand = options.aspect === '16:9';
  const is1080 = options.resolution === '1080';
  const width = isLand ? (is1080 ? 1920 : 1280) : is1080 ? 1080 : 720;
  const height = isLand ? (is1080 ? 1080 : 720) : is1080 ? 1920 : 1280;
  const fadeSec =
    typeof options.fadeSec === 'number' ? Math.max(0, options.fadeSec) : computeCompilationFadeSec(inputs);
  const maxChunkInputs = Math.max(2, Math.min(8, options.maxChunkInputs ?? 5));

  const chunksRaw: Array<{ inputs: StitchInputMeta[]; inputIndices: number[] }> = [];
  let cursor = 0;
  while (cursor < inputs.length) {
    let end = Math.min(inputs.length, cursor + maxChunkInputs);
    // Avoid ending a multi-chunk piece right on a bumper card; push bumper to next chunk so boundary sits cleanly before bumper
    if (
      end < inputs.length &&
      end - cursor > 2 &&
      inputs[end - 1]?.kind === 'bumper' &&
      inputs[end]?.kind === 'chapter'
    ) {
      end -= 1;
    }
    // Avoid leaving a solitary 1-clip tail if we can pull 1 clip into the final chunk without exceeding maxChunkInputs+1
    if (inputs.length - end === 1 && end - cursor >= 3) {
      end -= 1;
    }
    const slice = inputs.slice(cursor, end);
    const idxs: number[] = [];
    for (let j = cursor; j < end; j++) idxs.push(j);
    chunksRaw.push({ inputs: slice, inputIndices: idxs });
    cursor = end;
  }

  const inputStartOffsetsSec: number[] = new Array(inputs.length).fill(0);
  let globalOffset = 0;

  const chunks: PlannedStitchChunk[] = chunksRaw.map((ch, idx) => {
    const canXfadeChunk =
      fadeSec > 0 &&
      ch.inputs.length >= 2 &&
      ch.inputs.every((x) => Math.max(0.5, x.durationSec) >= fadeSec * 2.8);
    const chunkFade = canXfadeChunk ? fadeSec : 0;

    let chunkCursor = 0;
    ch.inputs.forEach((inp, localIdx) => {
      const globalIdx = ch.inputIndices[localIdx];
      inputStartOffsetsSec[globalIdx] = globalOffset + chunkCursor;
      const dur = Math.max(1, inp.durationSec);
      chunkCursor += localIdx < ch.inputs.length - 1 ? Math.max(0.5, dur - chunkFade) : dur;
    });

    const isMultiChunk = chunksRaw.length > 1;
    const edgeFade = isMultiChunk && chunkCursor >= 2.0 ? 0.22 : 0;
    const fadeInHeadSec = isMultiChunk && idx > 0 ? edgeFade : 0;
    const fadeOutTailSec = isMultiChunk && idx < chunksRaw.length - 1 ? edgeFade : 0;
    globalOffset += chunkCursor;

    return {
      index: idx,
      inputs: ch.inputs,
      inputIndices: ch.inputIndices,
      fadeSec: chunkFade,
      fadeInHeadSec,
      fadeOutTailSec,
      expectedDurationSec: chunkCursor,
    };
  });

  return {
    width,
    height,
    fadeSec,
    chunks,
    inputStartOffsetsSec,
    estimatedTotalSec: globalOffset,
  };
}

function buildVideoNormChain(
  inputIdx: number,
  inp: StitchInputMeta,
  width: number,
  height: number,
  isLand: boolean,
  outLabel: string
): string {
  const exactMatch = inp.width === width && inp.height === height;
  const needsAmbientBlur =
    isLand && inp.width && inp.height && inp.width > 0 && inp.height > 0 && inp.width / inp.height < 1.25;

  if (exactMatch) {
    return `[${inputIdx}:v]setpts=PTS-STARTPTS,fps=30,setsar=1,settb=AVTB,format=yuv420p${outLabel}`;
  }
  if (needsAmbientBlur) {
    return (
      `[${inputIdx}:v]split=2[bg${inputIdx}][fg${inputIdx}];` +
      `[bg${inputIdx}]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},gblur=sigma=32,eq=brightness=-0.26:saturation=0.82[bgb${inputIdx}];` +
      `[fg${inputIdx}]scale=${width}:${height}:force_original_aspect_ratio=decrease[fgs${inputIdx}];` +
      `[bgb${inputIdx}][fgs${inputIdx}]overlay=(W-w)/2:(H-h)/2,setpts=PTS-STARTPTS,fps=30,setsar=1,settb=AVTB,format=yuv420p${outLabel}`
    );
  }
  return `[${inputIdx}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#0B1020,setpts=PTS-STARTPTS,fps=30,setsar=1,settb=AVTB,format=yuv420p${outLabel}`;
}

export function buildClipNormalizeFilterComplex(
  inp: StitchInputMeta,
  options: { width: number; height: number; aspect: '16:9' | '9:16'; forceSilence?: boolean }
): { filterComplex: string; videoMap: string; audioMap: string } {
  const dur = Math.max(0.5, inp.durationSec || 22);
  const vChain = buildVideoNormChain(0, inp, options.width, options.height, options.aspect === '16:9', '[outv]');
  const useAudio = inp.hasAudio && !options.forceSilence;
  const aChain = useAudio
    ? `[0:a]aresample=44100:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${dur.toFixed(3)},atrim=0:${dur.toFixed(3)},asetpts=PTS-STARTPTS[outa]`
    : `anullsrc=channel_layout=stereo:sample_rate=44100:d=${dur.toFixed(3)}[outa]`;
  return {
    filterComplex: `${vChain};${aChain}`,
    videoMap: '[outv]',
    audioMap: '[outa]',
  };
}

export function buildChunkFilterComplex(
  chunk: PlannedStitchChunk,
  options: { width: number; height: number; aspect: '16:9' | '9:16'; forceConcat?: boolean }
): { filterComplex: string; videoMap: string; audioMap: string } {
  const { width, height, aspect, forceConcat = false } = options;
  const isLand = aspect === '16:9';
  const filterParts: string[] = [];
  const concatRefs: string[] = [];

  chunk.inputs.forEach((inp, i) => {
    const dur = Math.max(0.5, inp.durationSec || 22);
    filterParts.push(buildVideoNormChain(i, inp, width, height, isLand, `[v${i}]`));

    if (inp.hasAudio) {
      filterParts.push(
        `[${i}:a]aresample=44100:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${dur.toFixed(3)},atrim=0:${dur.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`
      );
    } else {
      filterParts.push(`anullsrc=channel_layout=stereo:sample_rate=44100:d=${dur.toFixed(3)}[a${i}]`);
    }
    concatRefs.push(`[v${i}][a${i}]`);
  });

  const hasEdgeFades = chunk.fadeInHeadSec > 0 || chunk.fadeOutTailSec > 0;
  const rawOutV = hasEdgeFades ? '[chunkv_pre]' : '[outv]';
  const rawOutA = hasEdgeFades ? '[chunka_pre]' : '[outa]';

  const useXfade = !forceConcat && chunk.fadeSec > 0 && chunk.inputs.length >= 2;
  if (chunk.inputs.length === 1) {
    filterParts.push(`[v0]format=yuv420p${rawOutV}`);
    filterParts.push(`[a0]anull${rawOutA}`);
  } else if (useXfade) {
    let curV = '[v0]';
    let curA = '[a0]';
    let accDur = Math.max(0.5, chunk.inputs[0].durationSec);
    for (let i = 1; i < chunk.inputs.length; i++) {
      const isLast = i === chunk.inputs.length - 1;
      const curInputDur = Math.max(0.5, chunk.inputs[i].durationSec);
      const safeFade = Math.min(chunk.fadeSec, accDur * 0.4, curInputDur * 0.4);
      const offset = Math.max(0.1, Math.min(accDur - safeFade, accDur - 0.05));
      const outV = isLast ? '[outv_raw]' : `[vx${i}]`;
      const outA = isLast ? rawOutA : `[ax${i}]`;
      filterParts.push(
        `${curV}[v${i}]xfade=transition=fade:duration=${safeFade.toFixed(3)}:offset=${offset.toFixed(3)}${outV}`
      );
      filterParts.push(
        `${curA}[a${i}]acrossfade=d=${safeFade.toFixed(3)}:c1=tri:c2=tri${outA}`
      );
      curV = outV;
      curA = outA;
      accDur = offset + curInputDur;
    }
    filterParts.push(`[outv_raw]format=yuv420p${rawOutV}`);
  } else {
    filterParts.push(`${concatRefs.join('')}concat=n=${chunk.inputs.length}:v=1:a=1${rawOutV}${rawOutA}`);
  }

  if (hasEdgeFades) {
    const vEdges: string[] = [];
    const aEdges: string[] = [];
    const totalExpected = forceConcat
      ? chunk.inputs.reduce((sum, x) => sum + Math.max(0.5, x.durationSec), 0)
      : chunk.expectedDurationSec;
    if (chunk.fadeInHeadSec > 0) {
      const fadeIn = Math.min(chunk.fadeInHeadSec, Math.max(0.1, totalExpected * 0.2));
      vEdges.push(`fade=t=in:st=0:d=${fadeIn.toFixed(3)}`);
      aEdges.push(`afade=t=in:st=0:d=${fadeIn.toFixed(3)}`);
    }
    if (chunk.fadeOutTailSec > 0) {
      const fadeOut = Math.min(chunk.fadeOutTailSec, Math.max(0.1, totalExpected * 0.2));
      const tailStart = Math.max(0.2, totalExpected - fadeOut);
      vEdges.push(`fade=t=out:st=${tailStart.toFixed(3)}:d=${fadeOut.toFixed(3)}`);
      aEdges.push(`afade=t=out:st=${tailStart.toFixed(3)}:d=${fadeOut.toFixed(3)}`);
    }
    filterParts.push(`${rawOutV}${vEdges.join(',')},format=yuv420p[outv]`);
    filterParts.push(`${rawOutA}${aEdges.join(',')}[outa]`);
  }

  return {
    filterComplex: filterParts.join(';'),
    videoMap: '[outv]',
    audioMap: '[outa]',
  };
}

const FFMPEG_BANNER_LINE_RE =
  /^(ffmpeg version |Copyright \(c\)|built with |configuration:|lib(av|sw|postproc)\w+\s+|Input #\d+|Output #\d+|Metadata:|Duration:|Stream #\d+:\d+|Stream mapping:|Press \[q\]|frame=\s*\d+|size=\s*\d+|video:\d+kB|\s*(encoder|major_brand|minor_version|compatible_brands|creation_time|handler_name|vendor_id)\s*:)/i;

/**
 * 将 ffmpeg / python3 子进程抛出的冗长 ExecException 精简为可读、不撑爆 UI 的中文诊断信息，
 * 彻底过滤 3,000+ 字符的 -filter_complex 命令行参数与 `--enable-*` 编译横幅。
 */
export function formatSubprocessError(
  err: unknown,
  fallback = '后台合成执行失败',
  toolLabel: 'ffmpeg' | 'python3' = 'ffmpeg'
): string {
  const e = err as { code?: unknown; killed?: boolean; signal?: unknown; stderr?: unknown; message?: unknown } | null;
  const rawMessage = typeof e?.message === 'string' ? e.message : err instanceof Error ? err.message : String(err ?? '');
  const rawStderr = typeof e?.stderr === 'string' ? e.stderr : '';

  if (e?.code === 'ENOENT' || /spawn\s+(ffmpeg|python3)\s+ENOENT/i.test(rawMessage)) {
    return toolLabel === 'ffmpeg'
      ? '服务端未检测到 ffmpeg，无法完成 16:9 拼接。'
      : '服务端未检测到 python3 渲染环境，请优先在浏览器端渲染成片。';
  }

  if (
    e?.killed ||
    e?.signal === 'SIGTERM' ||
    e?.signal === 'SIGKILL' ||
    e?.code === 'ETIMEDOUT' ||
    /\bETIMEDOUT\b/i.test(rawMessage)
  ) {
    return toolLabel === 'ffmpeg'
      ? 'ffmpeg 合成超时或资源占用过高，请尝试减少章节数或切换 720p 后重试。'
      : '后台渲染脚本执行超时，请减少时长或改用浏览器端快速出片。';
  }

  let body = rawStderr.trim();
  if (!body) {
    // Strip Node execFile's leading "Command failed: ffmpeg -y -i ... \n" line
    const lines = rawMessage.split(/\r?\n/);
    const nonCmdLines = lines[0]?.startsWith('Command failed:') ? lines.slice(1) : lines;
    body = nonCmdLines.join('\n').trim();
  }

  const meaningful = body
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]+@\s*0x[0-9a-f]+\]\s*/gi, '').trim())
    .filter((line) => line.length > 0 && !FFMPEG_BANNER_LINE_RE.test(line));

  if (meaningful.length === 0) {
    const compact = rawMessage.replace(/^Command failed:\s*[^\n]+/i, '').trim();
    const text = compact || fallback;
    return text.length > 220 ? `${text.slice(0, 219)}…` : text;
  }

  const tail = meaningful.slice(-2).join(' | ');
  const prefixed = `${fallback}：${tail}`;
  return prefixed.length > 220 ? `${prefixed.slice(0, 219)}…` : prefixed;
}
