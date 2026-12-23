import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildChunkFilterComplex,
  buildClipNormalizeFilterComplex,
  computeCompilationFadeSec,
  formatSubprocessError,
  parseFfprobeOutput,
  planCompilationStitch,
  type StitchInputMeta,
} from './ffmpeg-stitch.ts';

test('parseFfprobeOutput prefers video duration and falls back to packet count on headerless WebM', () => {
  const normal = parseFfprobeOutput(
    JSON.stringify({
      format: { duration: '24.500000' },
      streams: [
        { codec_type: 'video', width: 1920, height: 1080, duration: '24.000000', nb_frames: '720' },
        { codec_type: 'audio', duration: '24.000000', nb_frames: '1034' },
      ],
    })
  );
  assert.equal(normal.durationSec, 24);
  assert.equal(normal.hasVideo, true);
  assert.equal(normal.hasAudio, true);
  assert.equal(normal.videoPackets, 720);
  assert.equal(normal.audioPackets, 1034);
  assert.equal(normal.width, 1920);
  assert.equal(normal.height, 1080);

  const webmNoDur = parseFfprobeOutput(
    JSON.stringify({
      format: {},
      streams: [
        { codec_type: 'video', width: 1280, height: 720, avg_frame_rate: '30/1', nb_read_packets: '75' },
        { codec_type: 'audio', nb_read_packets: '126' },
      ],
    })
  );
  assert.equal(webmNoDur.durationSec, 2.5);
  assert.equal(webmNoDur.hasVideo, true);
  assert.equal(webmNoDur.hasAudio, true);
  assert.equal(webmNoDur.width, 1280);
});

test('parseFfprobeOutput flags audio-only files and zero-packet/ultra-short audio streams', () => {
  const audioOnly = parseFfprobeOutput(
    JSON.stringify({
      format: { duration: '2.250917' },
      streams: [{ codec_type: 'audio', duration: '2.250917', nb_read_packets: '38' }],
    })
  );
  assert.equal(audioOnly.hasVideo, false);
  assert.equal(audioOnly.hasAudio, true);

  const zeroAudioPkts = parseFfprobeOutput(
    JSON.stringify({
      format: { duration: '3.6' },
      streams: [
        { codec_type: 'video', width: 1920, height: 1080, duration: '3.6', nb_read_packets: '108' },
        { codec_type: 'audio', duration: '0.000000', nb_read_packets: '0' },
      ],
    })
  );
  assert.equal(zeroAudioPkts.hasVideo, true);
  assert.equal(zeroAudioPkts.hasAudio, false);

  const tinyAudio = parseFfprobeOutput(
    JSON.stringify({
      format: { duration: '3.6' },
      streams: [
        { codec_type: 'video', width: 1920, height: 1080, duration: '3.6', nb_read_packets: '108' },
        { codec_type: 'audio', duration: '0.050000', nb_read_packets: '3' },
      ],
    })
  );
  assert.equal(tinyAudio.hasVideo, true);
  assert.equal(tinyAudio.hasAudio, false);

  const malformed = parseFfprobeOutput('not json');
  assert.equal(malformed.hasVideo, false);
  assert.equal(malformed.hasAudio, false);
  assert.equal(malformed.durationSec, 0);
});

test('planCompilationStitch splits 17 segments into bounded chunks without orphaning bumpers', () => {
  const inputs: StitchInputMeta[] = [
    { path: '/tmp/intro.mp4', durationSec: 3.6, hasAudio: true, width: 1920, height: 1080, kind: 'intro' },
  ];
  for (let i = 1; i <= 8; i++) {
    if (i > 1) {
      inputs.push({ path: `/tmp/b${i}.mp4`, durationSec: 2.3, hasAudio: true, width: 1920, height: 1080, kind: 'bumper' });
    }
    inputs.push({ path: `/tmp/c${i}.mp4`, durationSec: 24, hasAudio: true, width: 1920, height: 1080, kind: 'chapter' });
  }
  inputs.push({ path: '/tmp/outro.mp4', durationSec: 4.0, hasAudio: true, width: 1920, height: 1080, kind: 'outro' });
  assert.equal(inputs.length, 17);

  const plan = planCompilationStitch(inputs, { aspect: '16:9', resolution: '1080', maxChunkInputs: 5 });
  assert.equal(plan.width, 1920);
  assert.equal(plan.height, 1080);
  assert.ok(plan.chunks.length >= 4 && plan.chunks.length <= 5);
  for (const ch of plan.chunks) {
    assert.ok(ch.inputs.length >= 2 && ch.inputs.length <= 5, `chunk ${ch.index} size=${ch.inputs.length}`);
  }
  for (let i = 0; i < plan.chunks.length - 1; i++) {
    const last = plan.chunks[i].inputs[plan.chunks[i].inputs.length - 1];
    assert.notEqual(last.kind, 'bumper');
    assert.ok(plan.chunks[i].fadeOutTailSec > 0);
    assert.ok(plan.chunks[i + 1].fadeInHeadSec > 0);
  }
  assert.equal(plan.chunks[0].fadeInHeadSec, 0);
  assert.equal(plan.chunks[plan.chunks.length - 1].fadeOutTailSec, 0);
  assert.equal(plan.inputStartOffsetsSec.length, 17);
  assert.equal(plan.inputStartOffsetsSec[0], 0);
});

test('buildChunkFilterComplex normalizes timebase, pads audio, and supports forceConcat fallback', () => {
  const inputs: StitchInputMeta[] = [
    { path: '/tmp/land.mp4', durationSec: 12, hasAudio: true, width: 1920, height: 1080, kind: 'chapter' },
    { path: '/tmp/port.mp4', durationSec: 15, hasAudio: false, width: 1080, height: 1920, kind: 'chapter' },
  ];
  const plan = planCompilationStitch(inputs, { aspect: '16:9', resolution: '1080', maxChunkInputs: 5 });
  assert.equal(plan.chunks.length, 1);

  const built = buildChunkFilterComplex(plan.chunks[0], { width: 1920, height: 1080, aspect: '16:9' });
  assert.ok(!built.filterComplex.includes('[0:v]scale='));
  assert.ok(built.filterComplex.includes('setpts=PTS-STARTPTS,fps=30,setsar=1,settb=AVTB,format=yuv420p[v0]'));
  assert.ok(built.filterComplex.includes('gblur=sigma=32'));
  assert.ok(built.filterComplex.includes('first_pts=0'));
  assert.ok(built.filterComplex.includes('apad=whole_dur=12.000,atrim=0:12.000'));
  assert.ok(built.filterComplex.includes('anullsrc=channel_layout=stereo'));
  assert.ok(built.filterComplex.includes('xfade=transition=fade:duration=0.450:offset=11.550'));
  assert.equal(computeCompilationFadeSec(inputs), 0.45);

  const concatBuilt = buildChunkFilterComplex(plan.chunks[0], {
    width: 1920,
    height: 1080,
    aspect: '16:9',
    forceConcat: true,
  });
  assert.ok(!concatBuilt.filterComplex.includes('xfade='));
  assert.ok(!concatBuilt.filterComplex.includes('acrossfade='));
  assert.ok(concatBuilt.filterComplex.includes('concat=n=2:v=1:a=1'));

  const normSilent = buildClipNormalizeFilterComplex(inputs[0], {
    width: 1920,
    height: 1080,
    aspect: '16:9',
    forceSilence: true,
  });
  assert.ok(normSilent.filterComplex.includes('anullsrc=channel_layout=stereo'));
});

test('ffmpeg chunk filter always emits both video and audio packets even with tiny audio & mixed codecs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffstitch-test-'));
  try {
    const tinyWebm = path.join(dir, 'tiny.webm');
    const normMp4 = path.join(dir, 'norm.mp4');
    const outTs = path.join(dir, 'out.ts');

    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=red:s=640x360:d=2.2:r=30',
        '-f',
        'lavfi',
        '-i',
        'sine=f=440:d=0.01:r=44100',
        '-c:v',
        'libvpx',
        '-deadline',
        'realtime',
        '-c:a',
        'libopus',
        tinyWebm,
      ],
      { stdio: 'pipe', timeout: 15_000 }
    );
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=360x640:d=2.4:r=25',
        '-f',
        'lavfi',
        '-i',
        'sine=f=550:d=2.4:r=44100',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-c:a',
        'aac',
        normMp4,
      ],
      { stdio: 'pipe', timeout: 15_000 }
    );

    const inputs: StitchInputMeta[] = [
      { path: tinyWebm, durationSec: 2.2, hasAudio: true, width: 640, height: 360, kind: 'intro' },
      { path: tinyWebm, durationSec: 2.2, hasAudio: true, width: 640, height: 360, kind: 'bumper' },
      { path: normMp4, durationSec: 2.4, hasAudio: true, width: 360, height: 640, kind: 'chapter' },
    ];
    const plan = planCompilationStitch(inputs, { aspect: '16:9', resolution: '720', maxChunkInputs: 5 });
    // Force an edge fade as well to exercise full multi-chunk filtergraph
    const chunk = { ...plan.chunks[0], fadeOutTailSec: 0.22 };
    const built = buildChunkFilterComplex(chunk, { width: 1280, height: 720, aspect: '16:9' });

    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        tinyWebm,
        '-i',
        tinyWebm,
        '-i',
        normMp4,
        '-filter_complex',
        built.filterComplex,
        '-map',
        built.videoMap,
        '-map',
        built.audioMap,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-vsync',
        'cfr',
        '-r',
        '30',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-f',
        'mpegts',
        outTs,
      ],
      { stdio: 'pipe', timeout: 30_000 }
    );

    const probedJson = execFileSync(
      'ffprobe',
      ['-v', 'error', '-count_packets', '-show_entries', 'format=duration:stream=codec_type,nb_read_packets', '-of', 'json', outTs],
      { encoding: 'utf8', timeout: 15_000 }
    );
    const probed = parseFfprobeOutput(probedJson);
    assert.equal(probed.hasVideo, true);
    assert.equal(probed.hasAudio, true);
    assert.ok((probed.videoPackets ?? 0) >= 150, `expected >=150 video packets, got ${probed.videoPackets}`);
    assert.ok((probed.audioPackets ?? 0) >= 200, `expected >=200 audio packets, got ${probed.audioPackets}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('formatSubprocessError strips ffmpeg CLI filter dumps and configuration banner noise', () => {
  const massiveCli =
    'Command failed: ffmpeg -y -i /tmp/a.mp4 -i /tmp/b.mp4 -filter_complex "' +
    '[0:v]scale=1920:1080[v0];'.repeat(80) +
    '" -map [outv] /tmp/out.mp4\n' +
    'ffmpeg version 4.4.2-0ubuntu0.22.04.1 Copyright (c) 2000-2021 the FFmpeg developers\n' +
    '  built with gcc 11 (Ubuntu 11.4.0-1ubuntu1~22.04.3)\n' +
    '  configuration: --prefix=/usr --enable-gpl --enable-libx264 --enable-libvpx\n' +
    '  libavutil      56. 70.100 / 56. 70.100\n' +
    '  libavcodec     58.134.100 / 58.134.100\n' +
    "Input #0, mov,mp4,m4a, from '/tmp/a.mp4':\n" +
    '  Stream #0:0: Video: h264\n' +
    '[Parsed_xfade_4 @ 0x55a1bc20] First input link main timebase do not match\n' +
    'Conversion failed!\n';

  const formatted = formatSubprocessError({ message: massiveCli }, '拼接 16:9 长片失败');
  assert.ok(formatted.length <= 220);
  assert.ok(!formatted.includes('-filter_complex'));
  assert.ok(!formatted.includes('configuration:'));
  assert.ok(!formatted.includes('libavutil'));
  assert.ok(formatted.includes('Conversion failed!'));

  const timeoutFormatted = formatSubprocessError({ killed: true, signal: 'SIGTERM', message: 'Command failed: ffmpeg ...' });
  assert.ok(timeoutFormatted.includes('超时'));
});
