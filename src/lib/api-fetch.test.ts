import assert from 'node:assert/strict';
import test from 'node:test';
import { postAiWithPolling, readJsonResponse } from './api-fetch.ts';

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
