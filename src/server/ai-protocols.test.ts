import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL_MELODIES } from '../domain/melodies.ts';
import { buildCustomVideoSpec } from '../domain/templates.ts';
import type { Channel, ChannelProfile, RemoteVideo, SpecRecord } from '../domain/types.ts';
import { validateImportPayload } from '../domain/videospec.ts';
import {
  buildThinkingCascade,
  callStructuredAi,
  extractJsonPayload,
  missingProviderKeyMessage,
  resolveServerAiKey,
} from './ai-protocols.ts';
import {
  buildDataDrivenExpansionDrafts,
  inferSeriesProfileFromSource,
} from './gemini.ts';
import { bindSecretsSource } from './secrets.ts';
import { DEFAULT_AI_CONFIG, normalizeAiConfig } from './store.ts';

test('buildThinkingCascade aligns max tier cleanly across OpenAI (xhigh -> max -> high), Anthropic, and Gemini', () => {
  const oaiMax = buildThinkingCascade('openai-compatible', 'max');
  assert.deepEqual(
    oaiMax.map((s) => s.value),
    ['xhigh', 'max', 'high', null]
  );

  const claudeMax = buildThinkingCascade('anthropic', 'max');
  assert.deepEqual(
    claudeMax.map((s) => s.value),
    [32000, 16000, 8192, null]
  );

  const geminiMax = buildThinkingCascade('gemini', 'max');
  assert.deepEqual(
    geminiMax.map((s) => s.value),
    [32768, 24576, 8192, null]
  );

  const offCascade = buildThinkingCascade('openai-compatible', 'off');
  assert.deepEqual(offCascade, [{ label: 'off', value: null }]);
});

test('resolveServerAiKey strictly isolates keys per provider without cross-vendor fallback', () => {
  const prevGem = process.env.GEMINI_API_KEY;
  const prevOai = process.env.CUSTOM_AI_API_KEY;
  const prevAnt = process.env.ANTHROPIC_API_KEY;
  try {
    delete process.env.GEMINI_API_KEY;
    delete process.env.CUSTOM_AI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;

    bindSecretsSource(() => ({
      gemini_api_key: '',
      custom_ai_api_key: 'sk-openai-only-secret',
      anthropic_api_key: '',
    }));

    assert.equal(resolveServerAiKey('openai-compatible'), 'sk-openai-only-secret');
    assert.equal(resolveServerAiKey('gemini'), null);
    assert.equal(resolveServerAiKey('anthropic'), null);
    assert.match(missingProviderKeyMessage('gemini'), /GEMINI_API_KEY/);
  } finally {
    bindSecretsSource(() => ({}));
    if (prevGem !== undefined) process.env.GEMINI_API_KEY = prevGem;
    if (prevOai !== undefined) process.env.CUSTOM_AI_API_KEY = prevOai;
    if (prevAnt !== undefined) process.env.ANTHROPIC_API_KEY = prevAnt;
  }
});

test('normalizeAiConfig preserves independent per-provider slots when switching active engine', () => {
  const cfg = normalizeAiConfig({
    ...DEFAULT_AI_CONFIG,
    provider: 'openai-compatible',
    base_url: 'https://api.deepseek.com/v1',
    model: 'deepseek-reasoner',
    thinking_level: 'high',
    providers: {
      gemini: {
        base_url: '',
        model: 'gemini-4-hydrogen',
        thinking_level: 'max',
      },
      'openai-compatible': {
        base_url: 'https://api.deepseek.com/v1',
        model: 'deepseek-reasoner',
        thinking_level: 'high',
      },
    },
  });

  assert.equal(cfg.provider, 'openai-compatible');
  assert.equal(cfg.model, 'deepseek-reasoner');
  assert.equal(cfg.providers?.gemini?.model, 'gemini-4-hydrogen');
  assert.equal(cfg.providers?.gemini?.thinking_level, 'max');
});

test('extractJsonPayload cleanly extracts JSON from fences and prose wrappers', () => {
  const fenced = 'Here is your output:\n```json\n[{"title":"A"},{"title":"B"}]\n```\nHope this helps!';
  assert.deepEqual(JSON.parse(extractJsonPayload(fenced)), [{ title: 'A' }, { title: 'B' }]);

  const wrappedObj = 'Result -> {"ok": true, "status": "ready"} end.';
  assert.deepEqual(JSON.parse(extractJsonPayload(wrappedObj)), { ok: true, status: 'ready' });
});

test('inferSeriesProfileFromSource detects series & auto-increments episode without collision', () => {
  const existingSpec = buildCustomVideoSpec({
    channelSlug: 'physics-music',
    template: 'melody-bounce',
    arena: 'hexagon',
    rule: 'split-on-bounce',
    melodyId: 'pd:canon-in-d',
    instrument: 'marimba',
    tempoBpm: 112,
    durationSec: 25,
    title: 'Canon in D Inside Hexagon — Part 2',
    hookLine: 'Can you name Canon in D?',
    seed: 202611,
    paletteFamily: 'neon',
    hookStyle: 'mystery',
    firstComment: 'Did you recognize it?',
    loopEnabled: true,
  });
  existingSpec.concept.series = {
    slug: 'melo-pd-canon-in-d',
    episode: 2,
    title: 'Canon in D Escalation',
  };
  const history: SpecRecord[] = [
    {
      id: 'spec-hist-2',
      channel_id: 'ch-1',
      spec: existingSpec,
      spec_hash: 'h2',
      schema_version: 'videospec/1',
      status: 'rendered',
      series_id: 'melo-pd-canon-in-d',
      episode: 2,
      created_at: '2026-11-20T00:00:00Z',
      updated_at: '2026-11-20T00:00:00Z',
    },
  ];

  const profile = inferSeriesProfileFromSource({
    sourceTitle: 'Canon in D Inside Hexagon',
    history,
    melodies: INITIAL_MELODIES,
  });

  assert.equal(profile.mechanic, 'melody-bounce');
  assert.equal(profile.musicPiece, 'pd:canon-in-d');
  assert.equal(profile.nextEpisodeStart, 3);
});

test('buildDataDrivenExpansionDrafts generates valid compliant 9:16 VideoSpecs grounded in winners', () => {
  const channel: Channel = {
    id: 'ch-physics-music',
    slug: 'physics-music',
    yt_channel_id: 'UC_TEST',
    title: 'Physics & Music',
    status: 'connected',
    api_audit_verified: true,
    gcp_project_ref: 'proj-1',
    created_at: '2026-11-01T00:00:00Z',
  };
  const profile: ChannelProfile = {
    channel_id: channel.id,
    locale: 'en',
    niche: 'Satisfying physics & public-domain melody simulations',
    brand: {
      primary_color: '#00F5D4',
      palette_family: 'neon',
      tone_rules: 'Concise, curious, non-spammy',
      forbidden_topics: ['politics', 'crypto'],
    },
    allowed_templates: ['melody-bounce', 'pendulum-wave', 'orbit-sync', 'ball-sort'],
    review_mode: 'L2',
    trust_level: 1,
    novelty_mode: 'warn',
    daily_cap: 3,
    is_new_channel: false,
    tz: 'Asia/Shanghai',
    posting_windows: [['18:00', '22:00']],
    ai_budget_monthly_usd: 15,
  };
  const remoteVideos: RemoteVideo[] = [
    {
      id: 'rv-win',
      channel_id: channel.id,
      yt_video_id: 'yt_win',
      title: 'Canon in D Hexagon Escalation',
      published_at: '2026-11-18T10:00:00Z',
      privacy: 'public',
      duration_sec: 26,
      is_legacy: false,
      series_tag: 'melody-bounce',
      views: 18000,
      engaged_views: 14000,
      avg_view_pct: 92,
      avg_view_sec: 24,
      stayed_to_watch_pct: 71,
      stayed_is_estimated: false,
      likes: 640,
      comments: 42,
      shares: 25,
      subs_gained: 48,
      subs_lost: 2,
      watch_hours: 120,
      performance_tier: 'breakout',
      last_synced: '2026-11-20T00:00:00Z',
    },
    {
      id: 'rv-low',
      channel_id: channel.id,
      yt_video_id: 'yt_low',
      title: 'Slow Abstract Pendulum',
      published_at: '2026-11-16T10:00:00Z',
      privacy: 'public',
      duration_sec: 32,
      is_legacy: false,
      series_tag: 'pendulum-wave',
      views: 420,
      engaged_views: 150,
      avg_view_pct: 40,
      avg_view_sec: 12,
      stayed_to_watch_pct: 24,
      stayed_is_estimated: false,
      likes: 5,
      comments: 0,
      shares: 0,
      subs_gained: 0,
      subs_lost: 0,
      watch_hours: 1.4,
      performance_tier: 'flop',
      last_synced: '2026-11-20T00:00:00Z',
    },
  ];

  const { specs, basis } = buildDataDrivenExpansionDrafts({
    channel,
    profile,
    melodies: INITIAL_MELODIES,
    history: [],
    remoteVideos,
    count: 3,
  });

  assert.equal(specs.length, 3);
  assert.equal(basis.topWinners[0].title, 'Canon in D Hexagon Escalation');
  assert.equal(basis.avoidedFormats[0].title, 'Slow Abstract Pendulum');

  const validated = validateImportPayload(
    { schema: 'specbatch/1', batch_id: 'expand-test', generated_at: new Date().toISOString(), items: specs },
    {
      channels: [channel],
      melodies: INITIAL_MELODIES,
      existingSpecHashesByChannel: new Map(),
      existingSpecKeysByChannel: new Map(),
    }
  );
  assert.equal(validated.issues.filter((i) => i.level === 'error').length, 0);
  assert.equal(validated.accepted.length, 3);
  for (const item of validated.accepted) {
    assert.equal(item.spec.format.aspect, '9:16');
    assert.equal(item.spec.format.width, 1080);
    assert.equal(item.spec.format.height, 1920);
  }
});

test('callStructuredAi formats non-JSON upstream errors cleanly and falls back fast when step-0 times out', async () => {
  const origFetch = globalThis.fetch;
  bindSecretsSource(() => ({ custom_ai_api_key: 'sk-test-key' }));
  try {
    // 1. Upstream proxy returning plain text 502 should produce readable error, never SyntaxError
    globalThis.fetch = (async () =>
      new Response('The sandbox upstream timed out', { status: 502 })) as typeof fetch;

    await assert.rejects(
      () =>
        callStructuredAi({
          aiConfig: {
            ...DEFAULT_AI_CONFIG,
            provider: 'openai-compatible',
            model: 'gpt-4o-mini',
            thinking_level: 'off',
          },
          prompt: 'hi',
          responseSchema: { type: 'OBJECT' },
        }),
      /上游返回非 JSON 响应 \(HTTP 502\): The sandbox upstream timed out/
    );

    // 2. Timeout on heavy step-0 jumps directly to fast omitted step and succeeds
    const seenEfforts: Array<string | undefined> = [];
    globalThis.fetch = (async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { reasoning_effort?: string };
      seenEfforts.push(body.reasoning_effort);
      if (body.reasoning_effort === 'xhigh') {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '[{"title":"Part 2"}]' } }],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const result = await callStructuredAi({
      aiConfig: {
        ...DEFAULT_AI_CONFIG,
        provider: 'openai-compatible',
        model: 'o3-mini',
        thinking_level: 'max',
      },
      prompt: 'generate sequel',
      expectArray: true,
      timeoutMs: 25_000,
      responseSchema: { type: 'ARRAY' },
    });

    assert.deepEqual(seenEfforts, ['xhigh', undefined]);
    assert.equal(result.appliedThinking, 'omitted');
    assert.deepEqual(JSON.parse(result.text), [{ title: 'Part 2' }]);
  } finally {
    globalThis.fetch = origFetch;
    bindSecretsSource(() => ({}));
  }
});

