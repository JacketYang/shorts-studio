import { GoogleGenAI } from '@google/genai';
import type { AiProviderConfig, AiProviderType, ThinkingLevel } from '../domain/types.ts';
import { DEFAULT_AI_CONFIG, normalizeAiConfig } from './store.ts';
import { resolveSecret, type SecretKey } from './secrets.ts';

export const GEMINI_MODEL_T1 = 'gemini-4-hydrogen';

export function providerSecretMeta(provider: AiProviderType): {
  secretKey: SecretKey;
  envName: string;
  label: string;
  providerLabel: string;
} {
  if (provider === 'anthropic') {
    return {
      secretKey: 'anthropic_api_key',
      envName: 'ANTHROPIC_API_KEY',
      label: 'Anthropic Key',
      providerLabel: 'Anthropic 原生协议',
    };
  }
  if (provider === 'openai-compatible') {
    return {
      secretKey: 'custom_ai_api_key',
      envName: 'CUSTOM_AI_API_KEY',
      label: 'OpenAI 兼容 Key',
      providerLabel: 'OpenAI 兼容接口',
    };
  }
  return {
    secretKey: 'gemini_api_key',
    envName: 'GEMINI_API_KEY',
    label: 'Gemini API Key',
    providerLabel: 'Gemini 原生接口',
  };
}

export function missingProviderKeyMessage(provider: AiProviderType): string {
  const meta = providerSecretMeta(provider);
  return `当前生效引擎为「${meta.providerLabel}」，未检测到对应的「${meta.label} (${meta.envName})」。请在「频道与设置 → AI 与凭据」填写对应 Key，或切换全站生效的 AI 引擎。`;
}

/**
 * 严格按协议隔离密钥：绝不跨厂商混用 Key（防止同时配置 Gemini 与 OpenAI Key 时误拿 A 厂商 Key 调 B 厂商报错）。
 */
export function resolveServerAiKey(provider: AiProviderType): string | null {
  const meta = providerSecretMeta(provider);
  return resolveSecret(meta.secretKey);
}

/**
 * 从模型输出中稳健提取 JSON（支持直接 JSON、代码块包裹、或前后带解释文字的 JSON 片段）。
 */
export function extractJsonPayload(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return trimmed;
  try {
    JSON.parse(trimmed);
    return trimmed;
  } catch {
    // continue
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  if (fenceMatch) {
    const inner = fenceMatch[1].trim();
    try {
      JSON.parse(inner);
      return inner;
    } catch {
      // continue to balanced search inside fence or whole string
    }
  }

  const scanSource = fenceMatch ? fenceMatch[1].trim() : trimmed;
  for (let start = 0; start < scanSource.length; start++) {
    const open = scanSource[start];
    if (open !== '{' && open !== '[') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < scanSource.length; i++) {
      const ch = scanSource[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) {
          const candidate = scanSource.slice(start, i + 1).trim();
          try {
            JSON.parse(candidate);
            return candidate;
          } catch {
            break;
          }
        }
      }
    }
  }

  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

export function stripJsonFence(text: string): string {
  return extractJsonPayload(text);
}

export function defaultModelForProvider(provider: AiProviderType): string {
  if (provider === 'anthropic') return 'claude-3-7-sonnet-20250219';
  if (provider === 'openai-compatible') return 'gpt-4o-mini';
  return GEMINI_MODEL_T1;
}

/**
 * Resolve ordered cascade of thinking parameters for each protocol.
 * For `max`, tries the highest provider-specific ceiling first (e.g. `xhigh` -> `max` -> `high`,
 * `32000` -> `16000` -> `8192`, `32768` -> `24576` -> `8192`) and falls back gracefully on 400/unsupported errors.
 */
export function buildThinkingCascade(
  provider: AiProviderType,
  level: ThinkingLevel
): Array<{ label: string; value: string | number | null }> {
  if (level === 'off') {
    return [{ label: 'off', value: null }];
  }

  if (provider === 'openai-compatible') {
    if (level === 'max') {
      return [
        { label: 'xhigh', value: 'xhigh' },
        { label: 'max', value: 'max' },
        { label: 'high', value: 'high' },
        { label: 'omitted', value: null },
      ];
    }
    return [
      { label: level, value: level },
      { label: 'omitted', value: null },
    ];
  }

  if (provider === 'anthropic') {
    if (level === 'max') {
      return [
        { label: 'budget:32000', value: 32000 },
        { label: 'budget:16000', value: 16000 },
        { label: 'budget:8192', value: 8192 },
        { label: 'omitted', value: null },
      ];
    }
    const budget = level === 'high' ? 16000 : level === 'medium' ? 4096 : 1024;
    return [
      { label: `budget:${budget}`, value: budget },
      { label: 'omitted', value: null },
    ];
  }

  // Gemini native
  if (level === 'max') {
    return [
      { label: 'budget:32768', value: 32768 },
      { label: 'budget:24576', value: 24576 },
      { label: 'budget:8192', value: 8192 },
      { label: 'omitted', value: null },
    ];
  }
  const budget = level === 'high' ? 16384 : level === 'medium' ? 4096 : 1024;
  return [
    { label: `budget:${budget}`, value: budget },
    { label: 'omitted', value: null },
  ];
}

function formatProviderFailure(provider: AiProviderType, rawMsg: string): string {
  const meta = providerSecretMeta(provider);
  return `[当前生效引擎: ${meta.providerLabel} · 凭据: ${meta.label}] ${rawMsg}`;
}

async function parseUpstreamJson<T>(res: Response): Promise<{ data: T | null; rawSnippet: string }> {
  const rawText = await res.text();
  const trimmed = rawText.trim();
  if (!trimmed) return { data: null, rawSnippet: '' };
  try {
    return { data: JSON.parse(trimmed) as T, rawSnippet: '' };
  } catch {
    const plain = trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return { data: null, rawSnippet: plain.slice(0, 180) };
  }
}

function isTimeoutLikeError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
    return /timed?\s*out|abort|ETIMEDOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT/i.test(err.message);
  }
  return /timed?\s*out|abort/i.test(String(err));
}

function isNonRetryableGeminiError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  return /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|UNAUTHENTICATED|401|403|404|NOT_FOUND|RESOURCE_EXHAUSTED|429/i.test(
    msg
  );
}

function computeAttemptTimeoutMs(deadlineMs: number): number {
  return Math.max(0, deadlineMs - Date.now());
}

export async function fetchAvailableAiModels(params: {
  provider: AiProviderType;
  base_url?: string;
}): Promise<{ models: string[]; endpoint: string }> {
  const provider = params.provider;
  const apiKey = resolveServerAiKey(provider);
  if (!apiKey) {
    throw new Error(missingProviderKeyMessage(provider));
  }

  const rawBase = (params.base_url ?? '').trim().replace(/\/+$/, '');

  if (provider === 'gemini') {
    const base = rawBase || 'https://generativelanguage.googleapis.com';
    const endpoint = `${base}/v1beta/models?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, { method: 'GET', signal: AbortSignal.timeout(12_000) });
    const parsed = await parseUpstreamJson<{ models?: Array<{ name?: string }>; error?: { message?: string } }>(res);
    const data = parsed.data;
    if (!res.ok || !data) {
      throw new Error(
        formatProviderFailure(
          provider,
          data?.error?.message ||
            (parsed.rawSnippet
              ? `上游返回非 JSON 响应 (HTTP ${res.status}): ${parsed.rawSnippet}`
              : `获取 Gemini 模型失败 (HTTP ${res.status})`)
        )
      );
    }
    const models = (data.models ?? [])
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
    return { models: Array.from(new Set(models)), endpoint: `${base}/v1beta/models` };
  }

  if (provider === 'anthropic') {
    const base = rawBase ? rawBase.replace(/\/v1(\/messages)?$/, '') : 'https://api.anthropic.com';
    const endpoint = `${base}/v1/models`;
    const res = await fetch(endpoint, {
      method: 'GET',
      signal: AbortSignal.timeout(12_000),
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
    });
    const parsed = await parseUpstreamJson<{ data?: Array<{ id?: string }>; error?: { message?: string } }>(res);
    const data = parsed.data;
    if (!res.ok || !data) {
      throw new Error(
        formatProviderFailure(
          provider,
          data?.error?.message ||
            (parsed.rawSnippet
              ? `上游返回非 JSON 响应 (HTTP ${res.status}): ${parsed.rawSnippet}`
              : `获取 Anthropic 模型失败 (HTTP ${res.status})`)
        )
      );
    }
    const models = (data.data ?? []).map((m) => String(m.id || '')).filter(Boolean);
    return { models: Array.from(new Set(models)), endpoint };
  }

  // OpenAI-compatible GET /models
  const base = rawBase ? rawBase.replace(/\/chat\/completions$/, '') : 'https://api.openai.com/v1';
  const endpoint = base.endsWith('/v1') || base.includes('/v1/') ? `${base}/models` : `${base}/v1/models`;
  const res = await fetch(endpoint, {
    method: 'GET',
    signal: AbortSignal.timeout(12_000),
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  });
  const parsed = await parseUpstreamJson<{ data?: Array<{ id?: string }>; error?: { message?: string } }>(res);
  const data = parsed.data;
  if (!res.ok || !data) {
    throw new Error(
      formatProviderFailure(
        provider,
        data?.error?.message ||
          (parsed.rawSnippet
            ? `上游返回非 JSON 响应 (HTTP ${res.status}): ${parsed.rawSnippet}`
            : `获取 OpenAI 兼容模型失败 (HTTP ${res.status})`)
      )
    );
  }
  const models = (data.data ?? []).map((m) => String(m.id || '')).filter(Boolean);
  return { models: Array.from(new Set(models)), endpoint };
}

export async function callStructuredAi(params: {
  aiConfig?: AiProviderConfig;
  systemInstruction?: string;
  prompt: string;
  responseSchema: Record<string, unknown>;
  expectArray?: boolean;
  timeoutMs?: number;
}): Promise<{
  text: string;
  tokensIn: number;
  tokensOut: number;
  model: string;
  appliedThinking: string;
}> {
  const cfg = normalizeAiConfig(params.aiConfig ?? DEFAULT_AI_CONFIG);
  const apiKey = resolveServerAiKey(cfg.provider);
  if (!apiKey) {
    throw new Error(missingProviderKeyMessage(cfg.provider));
  }

  const activeModel = cfg.model.trim() || defaultModelForProvider(cfg.provider);
  const cascade = buildThinkingCascade(cfg.provider, cfg.thinking_level);
  const totalBudgetMs = Math.max(8_000, params.timeoutMs ?? 180_000);
  const deadlineMs = Date.now() + totalBudgetMs;

  const formatTimeoutMessage = () =>
    formatProviderFailure(
      cfg.provider,
      `模型「${activeModel}」响应超时（超过 ${Math.round(totalBudgetMs / 1000)} 秒），请检查网络连接或上游接口状态后重试。`
    );

  if (cfg.provider === 'anthropic') {
    const rawBase = (cfg.base_url.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
    const endpoint = rawBase.endsWith('/messages')
      ? rawBase
      : rawBase.endsWith('/v1')
        ? `${rawBase}/messages`
        : `${rawBase}/v1/messages`;

    const sys = [
      params.systemInstruction ?? '',
      `Output strictly valid JSON ${params.expectArray ? 'array ([...])' : 'object ({...})'} with NO markdown fences or commentary.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    let lastError = 'Anthropic 接口调用失败';
    for (let i = 0; i < cascade.length; i++) {
      const attemptMs = computeAttemptTimeoutMs(deadlineMs);
      if (attemptMs < 3_000) {
        throw new Error(formatTimeoutMessage());
      }
      const step = cascade[i];
      const budget = typeof step.value === 'number' ? step.value : 0;
      const payload: Record<string, unknown> = {
        model: activeModel,
        max_tokens: budget > 0 ? budget + 4096 : 4096,
        system: sys,
        messages: [{ role: 'user', content: params.prompt }],
      };
      if (budget > 0) {
        payload.thinking = { type: 'enabled', budget_tokens: budget };
      } else {
        payload.temperature = 0.7;
      }

      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          signal: AbortSignal.timeout(attemptMs),
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify(payload),
        });
        const parsed = await parseUpstreamJson<{
          error?: { message?: string };
          content?: Array<{ type?: string; text?: string }>;
          usage?: { input_tokens?: number; output_tokens?: number };
        }>(res);
        const data = parsed.data;
        if (res.ok && data) {
          const textBlock = (data.content ?? []).find((b) => b.type === 'text' || typeof b.text === 'string');
          return {
            text: extractJsonPayload(textBlock?.text ?? (params.expectArray ? '[]' : '{}')),
            tokensIn: data.usage?.input_tokens ?? 900,
            tokensOut: data.usage?.output_tokens ?? 600,
            model: activeModel,
            appliedThinking: step.label,
          };
        }
        lastError =
          data?.error?.message ||
          (parsed.rawSnippet
            ? `上游返回非 JSON 响应 (HTTP ${res.status}): ${parsed.rawSnippet}`
            : `Anthropic 接口调用失败 (HTTP ${res.status})`);
        if (res.status !== 400 && res.status !== 422) {
          break;
        }
      } catch (err) {
        if (isTimeoutLikeError(err)) {
          lastError = formatTimeoutMessage();
          if (i < cascade.length - 1 && deadlineMs - Date.now() >= 4_000) {
            i = cascade.length - 2; // next iteration tries final fast omitted step
            continue;
          }
          throw new Error(lastError);
        }
        lastError = err instanceof Error ? err.message : 'Anthropic 网络请求失败';
        break;
      }
    }
    throw new Error(formatProviderFailure(cfg.provider, lastError));
  }

  if (cfg.provider === 'openai-compatible') {
    const rawBase = (cfg.base_url.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const endpoint = rawBase.endsWith('/chat/completions') ? rawBase : `${rawBase}/chat/completions`;
    const sys = [
      params.systemInstruction ?? '',
      `Output strictly valid JSON ${params.expectArray ? 'array ([...])' : 'object ({...})'} with NO markdown fences or commentary.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    let lastError = 'OpenAI 兼容接口调用失败';
    for (let i = 0; i < cascade.length; i++) {
      const attemptMs = computeAttemptTimeoutMs(deadlineMs);
      if (attemptMs < 3_000) {
        throw new Error(formatTimeoutMessage());
      }
      const step = cascade[i];
      const payload: Record<string, unknown> = {
        model: activeModel,
        temperature: 0.7,
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: params.prompt },
        ],
      };
      if (typeof step.value === 'string') {
        payload.reasoning_effort = step.value;
      }
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          signal: AbortSignal.timeout(attemptMs),
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(payload),
        });
        const parsed = await parseUpstreamJson<{
          error?: { message?: string };
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        }>(res);
        const data = parsed.data;
        if (res.ok && data) {
          return {
            text: extractJsonPayload(data.choices?.[0]?.message?.content ?? (params.expectArray ? '[]' : '{}')),
            tokensIn: data.usage?.prompt_tokens ?? 900,
            tokensOut: data.usage?.completion_tokens ?? 600,
            model: activeModel,
            appliedThinking: step.label,
          };
        }
        lastError =
          data?.error?.message ||
          (parsed.rawSnippet
            ? `上游返回非 JSON 响应 (HTTP ${res.status}): ${parsed.rawSnippet}`
            : `OpenAI 兼容接口调用失败 (HTTP ${res.status})`);
        if (res.status !== 400 && res.status !== 422) {
          break;
        }
      } catch (err) {
        if (isTimeoutLikeError(err)) {
          lastError = formatTimeoutMessage();
          if (i < cascade.length - 1 && deadlineMs - Date.now() >= 4_000) {
            i = cascade.length - 2; // next iteration tries final fast omitted step
            continue;
          }
          throw new Error(lastError);
        }
        lastError = err instanceof Error ? err.message : 'OpenAI 兼容接口网络请求失败';
        break;
      }
    }
    throw new Error(formatProviderFailure(cfg.provider, lastError));
  }

  // Gemini native
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      baseUrl: cfg.base_url.trim() || undefined,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  let lastErr: unknown;
  for (let i = 0; i < cascade.length; i++) {
    const attemptMs = computeAttemptTimeoutMs(deadlineMs);
    if (attemptMs < 3_000) {
      throw new Error(formatTimeoutMessage());
    }
    const step = cascade[i];
    const config: Record<string, unknown> = {
      systemInstruction: params.systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: params.responseSchema,
      abortSignal: AbortSignal.timeout(attemptMs),
      httpOptions: {
        timeout: attemptMs,
      },
    };
    if (typeof step.value === 'number' && step.value > 0) {
      config.thinkingConfig = { thinkingBudget: step.value };
    } else if (cfg.thinking_level === 'off') {
      config.thinkingConfig = { thinkingBudget: 0 };
    }
    try {
      const response = await ai.models.generateContent({
        model: activeModel,
        contents: params.prompt,
        config,
      });
      return {
        text: extractJsonPayload(response.text ?? (params.expectArray ? '[]' : '{}')),
        tokensIn: response.usageMetadata?.promptTokenCount ?? 1000,
        tokensOut: response.usageMetadata?.candidatesTokenCount ?? 700,
        model: activeModel,
        appliedThinking: step.label,
      };
    } catch (err) {
      lastErr = err;
      if (isTimeoutLikeError(err)) {
        if (i < cascade.length - 1 && deadlineMs - Date.now() >= 4_000) {
          i = cascade.length - 2; // jump directly to final fast step
          continue;
        }
        throw new Error(formatTimeoutMessage());
      }
      if (isNonRetryableGeminiError(err)) {
        break;
      }
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : 'Gemini 接口调用失败';
  throw new Error(formatProviderFailure(cfg.provider, msg));
}

export async function testAiConnection(aiConfigInput: Partial<AiProviderConfig>): Promise<{
  ok: boolean;
  provider: AiProviderType;
  model: string;
  thinking_level: ThinkingLevel;
  applied_thinking: string;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  reply: string;
}> {
  const cfg = normalizeAiConfig(aiConfigInput);
  const started = Date.now();
  const res = await callStructuredAi({
    aiConfig: cfg,
    systemInstruction: 'Return strictly valid JSON {"ok":true,"status":"ready"} with no extra commentary.',
    prompt: 'Connection health check. Reply with JSON {"ok":true,"status":"ready"}.',
    expectArray: false,
    timeoutMs: 90_000,
    responseSchema: {
      type: 'OBJECT',
      properties: {
        ok: { type: 'BOOLEAN' },
        status: { type: 'STRING' },
      },
      required: ['ok', 'status'],
    },
  });
  return {
    ok: true,
    provider: cfg.provider,
    model: res.model,
    thinking_level: cfg.thinking_level,
    applied_thinking: res.appliedThinking,
    latency_ms: Date.now() - started,
    tokens_in: res.tokensIn,
    tokens_out: res.tokensOut,
    reply: res.text.slice(0, 120),
  };
}
