import assert from 'node:assert/strict';
import test from 'node:test';
import {
  postAiWithPolling,
  postBinaryWithRetry,
  postCompilationWithPolling,
  postUploadWithPolling,
  readJsonResponse,
  sanitizeUiErrorMessage,
} from './api-fetch.ts';

test('readJsonResponse handles non-JSON sandbox timeout plain text cleanly', async () => {
  const res = new Response('The sandbox failed to respond in time.', {
    status: 504,
    headers: { 'Content-Type': 'text/plain' },
  });
  const parsed = await readJsonResponse(res, '生成下一集失败');
  assert.equal(parsed.ok, false);
  assert.equal(parsed.status, 504);
  assert.match(parsed.data.error ?? '', /网关或沙箱响应超时/);
  assert.match(parsed.data.error ?? '', /The sandbox failed to respond/);
});

test('readJsonResponse handles HTML gateway errors and valid JSON responses cleanly', async () => {
  const htmlRes = new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', {
    status: 502,
    headers: { 'Content-Type': 'text/html' },
  });
  const htmlParsed = await readJsonResponse(htmlRes, '请求失败');
  assert.equal(htmlParsed.ok, false);
  assert.match(htmlParsed.data.error ?? '', /502 Bad Gateway/);

  const jsonRes = new Response(JSON.stringify({ ok: true, count: 3 }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
  const jsonParsed = await readJsonResponse<{ ok?: boolean; count?: number }>(jsonRes, '请求失败');
  assert.equal(jsonParsed.ok, true);
  assert.equal(jsonParsed.data.count, 3);
});

test('postAiWithPolling handles 202 async task creation, running progress, and final result', async () => {
  const origFetch = globalThis.fetch;
  let pollCount = 0;
  const seenProgress: number[] = [];

  try {
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url === '/api/ai/next-episode') {
        return new Response(
          JSON.stringify({
            async: true,
            taskId: 'aitask-demo',
            status: 'running',
            provider: 'gemini',
            model: 'gemini-4-hydrogen',
            thinking_level: 'max',
          }),
          { status: 202, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/ai/tasks/aitask-demo') {
        pollCount++;
        if (pollCount === 1) {
          return new Response(
            JSON.stringify({
              id: 'aitask-demo',
              status: 'running',
              provider: 'gemini',
              model: 'gemini-4-hydrogen',
              thinking_level: 'max',
              elapsed_ms: 1200,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            id: 'aitask-demo',
            status: 'completed',
            result: { created: [{ id: 'spec-1' }], model: 'gemini-4-hydrogen', cost_usd: 0.002 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const res = await postAiWithPolling<{ created?: Array<{ id: string }>; model?: string }>(
      '/api/ai/next-episode',
      { channelId: 'ch-1' },
      {
        pollIntervalMs: 10,
        onProgress: (p) => seenProgress.push(p.elapsed_ms),
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.data.created?.length, 1);
    assert.equal(res.data.model, 'gemini-4-hydrogen');
    assert.deepEqual(seenProgress, [0, 1200]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('postUploadWithPolling recovers cleanly from initial 502 gateway blip and mid-poll 502s without failing', async () => {
  const origFetch = globalThis.fetch;
  let pollStep = 0;
  const phases: string[] = [];

  try {
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url === '/api/videos/vid-1/publish') {
        return new Response('<html>502 Bad Gateway</html>', {
          status: 502,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      if (url === '/api/upload/tasks/by-target/video%3Avid-1') {
        return new Response(
          JSON.stringify({
            id: 'uptask-rec-1',
            status: 'running',
            phase: '正在向 YouTube 上传视频分片…',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/upload/tasks/uptask-rec-1') {
        pollStep++;
        if (pollStep === 1) {
          return new Response('502 sandbox temporary unavailable', { status: 502 });
        }
        return new Response(
          JSON.stringify({
            id: 'uptask-rec-1',
            status: 'completed',
            result: { video: { id: 'vid-1', yt_video_id: 'ytReal999', state: 'published' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const res = await postUploadWithPolling<{ video?: { yt_video_id?: string } }>(
      '/api/videos/vid-1/publish',
      { action: 'publish_now' },
      {
        targetKey: 'video:vid-1',
        pollIntervalMs: 5,
        onProgress: (p) => phases.push(p.phase),
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.data.video?.yt_video_id, 'ytReal999');
    assert.ok(phases.length >= 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('postCompilationWithPolling polls /api/compilations/tasks and postBinaryWithRetry retries once on 502', async () => {
  const origFetch = globalThis.fetch;
  let binCalls = 0;

  try {
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url === '/api/compilations/chapters?ext=mp4') {
        binCalls++;
        if (binCalls === 1) {
          return new Response('502 Bad Gateway', { status: 502 });
        }
        return new Response(JSON.stringify({ ok: true, fileName: 'ch-1.mp4', durationSec: 24 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/compilations/build-from-chapters') {
        return new Response(
          JSON.stringify({
            async: true,
            taskId: 'cmptask-1',
            status: 'running',
            phase: 'ffmpeg 拼接中',
          }),
          { status: 202, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/compilations/tasks/cmptask-1') {
        return new Response(
          JSON.stringify({
            id: 'cmptask-1',
            status: 'completed',
            result: { compilation: { id: 'cmp-ok', title: '16:9 Test', duration_sec: 180 } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const up = await postBinaryWithRetry<{ fileName?: string }>(
      '/api/compilations/chapters?ext=mp4',
      new Blob(['mp4data'], { type: 'video/mp4' }),
      'video/mp4',
      '上传章节失败'
    );
    assert.equal(up.ok, true);
    assert.equal(up.data.fileName, 'ch-1.mp4');
    assert.equal(binCalls, 2);

    const build = await postCompilationWithPolling<{ compilation?: { id: string } }>(
      '/api/compilations/build-from-chapters',
      { channelId: 'ch-1', chapters: [] },
      { channelId: 'ch-1', pollIntervalMs: 5 }
    );
    assert.equal(build.ok, true);
    assert.equal(build.data.compilation?.id, 'cmp-ok');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('sanitizeUiErrorMessage strips giant ffmpeg CLI dumps and clamps long errors', () => {
  const dump =
    'Command failed: ffmpeg -y -i a.mp4 -filter_complex "' +
    '[0:v]scale=1920:1080[v0];'.repeat(40) +
    '" out.mp4\nffmpeg version 4.4.2\nconfiguration: --enable-gpl\nInvalid data found when processing input';
  const clean = sanitizeUiErrorMessage(dump, '拼接失败');
  assert.ok(clean.length <= 360);
  assert.ok(!clean.includes('-filter_complex'));
  assert.ok(!clean.includes('configuration:'));
  assert.match(clean, /Invalid data found/);

  const longNormal = 'X'.repeat(500);
  assert.equal(sanitizeUiErrorMessage(longNormal).length, 360);
});

test('postBinaryWithRetry chunks large blobs and retries on HTTP 502 per chunk', async () => {
  const origFetch = globalThis.fetch;
  const receivedChunks: Array<{ idx: number; total: number; uploadId: string; text: string }> = [];
  let failedOnce = false;
  const progressEvents: number[] = [];

  try {
    globalThis.fetch = (async (input, init) => {
      const u = new URL(String(input), 'http://localhost');
      const uploadId = u.searchParams.get('chunkUploadId') ?? '';
      const idx = Number(u.searchParams.get('chunkIndex'));
      const total = Number(u.searchParams.get('totalChunks'));
      const bodyBlob = init?.body as Blob;
      const text = await bodyBlob.text();

      if (idx === 1 && !failedOnce) {
        failedOnce = true;
        return new Response('502 Bad Gateway', { status: 502 });
      }
      receivedChunks.push({ idx, total, uploadId, text });
      if (idx < total - 1) {
        return new Response(JSON.stringify({ ok: true, chunked: true, received: idx + 1, totalChunks: total }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, fileName: 'assembled.mp4', durationSec: 45 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const payload = 'A'.repeat(300_000) + 'B'.repeat(300_000) + 'C'.repeat(100_000);
    const res = await postBinaryWithRetry<{ fileName?: string }>(
      '/api/compilations/chapters?ext=mp4',
      new Blob([payload], { type: 'video/mp4' }),
      'video/mp4',
      '上传阶段 1 失败',
      {
        chunkBytes: 300_000,
        onProgress: (p) => progressEvents.push(p.chunkIndex),
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.data.fileName, 'assembled.mp4');
    assert.equal(receivedChunks.length, 3);
    assert.deepEqual(progressEvents, [1, 2, 3]);
    assert.equal(receivedChunks[0].uploadId, receivedChunks[2].uploadId);
    assert.equal(receivedChunks.map((c) => c.text).join(''), payload);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('postBinaryWithRetry falls back to 4 MiB chunks if single-shot request returns HTTP 413', async () => {
  const origFetch = globalThis.fetch;
  const seenUrls: string[] = [];

  try {
    globalThis.fetch = (async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (!url.includes('chunkUploadId=')) {
        return new Response('Uploads through a published port are limited to 32 MiB', { status: 413 });
      }
      const u = new URL(url, 'http://localhost');
      const idx = Number(u.searchParams.get('chunkIndex'));
      const total = Number(u.searchParams.get('totalChunks'));
      if (idx < total - 1) {
        return new Response(JSON.stringify({ ok: true, chunked: true, received: idx + 1, totalChunks: total }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, fileName: 'fallback-ok.mp4' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const blob = new Blob([new Uint8Array(5 * 1024 * 1024)], { type: 'video/mp4' });
    const res = await postBinaryWithRetry<{ fileName?: string }>(
      '/api/compilations/chapters?ext=mp4',
      blob,
      'video/mp4',
      '上传失败'
    );

    assert.equal(res.ok, true);
    assert.equal(res.data.fileName, 'fallback-ok.mp4');
    // 1 single-shot 413 + 2 chunks of 4 MiB / 1 MiB
    assert.equal(seenUrls.length, 3);
    assert.ok(!seenUrls[0].includes('chunkUploadId='));
    assert.ok(seenUrls[1].includes('chunkIndex=0&totalChunks=2'));
    assert.ok(seenUrls[2].includes('chunkIndex=1&totalChunks=2'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

