import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChunkFilterComplex,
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
        { codec_type: 'video', width: 1920, height: 1080, duration: '24.000000' },
        { codec_type: 'audio' },
      ],
    })
  );
  assert.equal(normal.durationSec, 24);
  assert.equal(normal.hasAudio, true);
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
  assert.equal(webmNoDur.hasAudio, true);
  assert.equal(webmNoDur.width, 1280);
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
  // Every intermediate chunk should avoid ending on a bumper card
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

test('buildChunkFilterComplex skips scale on exact 1080p match and applies ambient blur for 9:16 in 16:9', () => {
  const inputs: StitchInputMeta[] = [
    { path: '/tmp/land.mp4', durationSec: 12, hasAudio: true, width: 1920, height: 1080, kind: 'chapter' },
    { path: '/tmp/port.mp4', durationSec: 15, hasAudio: false, width: 1080, height: 1920, kind: 'chapter' },
  ];
  const plan = planCompilationStitch(inputs, { aspect: '16:9', resolution: '1080', maxChunkInputs: 5 });
  assert.equal(plan.chunks.length, 1);
  const built = buildChunkFilterComplex(plan.chunks[0], { width: 1920, height: 1080, aspect: '16:9' });
  assert.ok(!built.filterComplex.includes('[0:v]scale='));
  assert.ok(built.filterComplex.includes('gblur=sigma=32'));
  assert.ok(built.filterComplex.includes('anullsrc=channel_layout=stereo'));
  assert.ok(built.filterComplex.includes('xfade=transition=fade:duration=0.450:offset=11.550'));
  assert.equal(computeCompilationFadeSec(inputs), 0.45);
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
    'Input #0, mov,mp4,m4a, from \'/tmp/a.mp4\':\n' +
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
