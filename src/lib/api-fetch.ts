export interface SafeJsonResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  data: T & { error?: string };
}

/**
 * 安全解析后端 JSON 响应：即使网关/沙箱返回纯文本或 HTML 错误页（例如 "The sandbox..." / 502 / 504），
 * 也不会抛出 "Unexpected token ... is not valid JSON"，而是返回结构化中文错误提示。
 */
export async function readJsonResponse<T = Record<string, unknown>>(
  res: Response,
  fallbackError = '请求失败'
): Promise<SafeJsonResult<T>> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch (err) {
    return {
      ok: false,
      status: res.status,
      data: {
        error: `${fallbackError}（读取响应失败：${err instanceof Error ? err.message : '网络中断'}）`,
      } as T & { error?: string },
    };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: res.ok,
      status: res.status,
      data: (res.ok
        ? {}
        : { error: `${fallbackError} (HTTP ${res.status})` }) as T & { error?: string },
    };
  }

  try {
    const parsed = JSON.parse(trimmed) as T & { error?: string };
    if (parsed && typeof parsed === 'object') {
      return { ok: res.ok, status: res.status, data: parsed };
    }
    return {
      ok: res.ok,
      status: res.status,
      data: (res.ok ? ({ value: parsed } as unknown) : { error: `${fallbackError} (HTTP ${res.status})` }) as T & {
        error?: string;
      },
    };
  } catch {
    const plain = trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const snippet = plain.slice(0, 140) || `HTTP ${res.status}`;
    const looksLikeGatewayTimeout =
      res.status === 502 ||
      res.status === 503 ||
      res.status === 504 ||
      /sandbox|timed?\s*out|bad gateway|gateway|upstream/i.test(plain);

    const error = looksLikeGatewayTimeout
      ? `网关或沙箱响应超时/暂不可用 (HTTP ${res.status}：${snippet})。请稍后重试。`
      : `${fallbackError} (HTTP ${res.status}：${snippet})`;

    return {
      ok: false,
      status: res.status,
      data: { error } as T & { error?: string },
    };
  }
}

export interface AiTaskProgress {
  provider?: string;
  model?: string;
  thinking_level?: string;
  elapsed_ms: number;
}

/**
 * 发起支持后台异步执行的 AI 请求：服务端立即返回 202 + taskId，
 * 客户端每秒短轮询 /api/ai/tasks/:id 获取最终结果，既保留 100% 完整思考档位性能，
 * 又彻底避免单次 HTTP 长连接触发网关/沙箱超时。
 */
export async function postAiWithPolling<T = Record<string, unknown>>(
  url: string,
  body: Record<string, unknown>,
  options?: {
    fallbackError?: string;
    pollIntervalMs?: number;
    maxWaitMs?: number;
    onProgress?: (progress: AiTaskProgress) => void;
  }
): Promise<SafeJsonResult<T>> {
  const fallbackError = options?.fallbackError ?? 'AI 请求失败';
  const pollIntervalMs = options?.pollIntervalMs ?? 1000;
  const maxWaitMs = options?.maxWaitMs ?? 210_000;

  const initRes = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, async: true }),
  });

  const initParsed = await readJsonResponse<
    T & {
      async?: boolean;
      taskId?: string;
      status?: string;
      provider?: string;
      model?: string;
      thinking_level?: string;
    }
  >(initRes, fallbackError);

  if (!initParsed.ok) {
    return initParsed;
  }

  const taskId = initParsed.data.taskId;
  if (initParsed.status !== 202 || !taskId) {
    return initParsed;
  }

  options?.onProgress?.({
    provider: initParsed.data.provider,
    model: initParsed.data.model,
    thinking_level: initParsed.data.thinking_level,
    elapsed_ms: 0,
  });

  const startedAt = Date.now();
  let consecutiveGlitches = 0;

  while (Date.now() - startedAt < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    try {
      const pollRes = await fetch(`/api/ai/tasks/${encodeURIComponent(taskId)}`, {
        method: 'GET',
      });
      const pollParsed = await readJsonResponse<{
        status?: 'running' | 'completed' | 'failed';
        provider?: string;
        model?: string;
        thinking_level?: string;
        elapsed_ms?: number;
        result?: T;
        error?: string;
      }>(pollRes, fallbackError);

      if (!pollParsed.ok) {
        if (pollParsed.status === 404) {
          return {
            ok: false,
            status: 404,
            data: { error: pollParsed.data.error ?? 'AI 任务状态丢失，请重试' } as T & { error?: string },
          };
        }
        consecutiveGlitches++;
        if (consecutiveGlitches >= 4) {
          return {
            ok: false,
            status: pollParsed.status,
            data: { error: pollParsed.data.error ?? fallbackError } as T & { error?: string },
          };
        }
        continue;
      }

      consecutiveGlitches = 0;
      const task = pollParsed.data;
      if (task.status === 'running') {
        options?.onProgress?.({
          provider: task.provider,
          model: task.model,
          thinking_level: task.thinking_level,
          elapsed_ms: task.elapsed_ms ?? Date.now() - startedAt,
        });
        continue;
      }

      if (task.status === 'failed') {
        return {
          ok: false,
          status: 400,
          data: { error: task.error ?? fallbackError } as T & { error?: string },
        };
      }

      if (task.status === 'completed') {
        return {
          ok: true,
          status: 200,
          data: (task.result ?? {}) as T & { error?: string },
        };
      }
    } catch (err) {
      consecutiveGlitches++;
      if (consecutiveGlitches >= 4) {
        return {
          ok: false,
          status: 0,
          data: {
            error: `${fallbackError}：${err instanceof Error ? err.message : '轮询任务状态失败'}`,
          } as T & { error?: string },
        };
      }
    }
  }

  return {
    ok: false,
    status: 408,
    data: { error: `${fallbackError}：后台任务等待超时（超过 ${Math.round(maxWaitMs / 1000)} 秒）` } as T & {
      error?: string;
    },
  };
}
