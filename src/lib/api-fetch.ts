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

export interface UploadTaskProgress {
  phase: string;
  elapsed_ms: number;
}

/**
 * 发起支持后台异步上传与断网/502 恢复的发布请求：
 * 1. 服务端立即返回 202 + taskId，彻底绕开沙箱/反向代理 HTTP 超时（502/504）；
 * 2. 若初始请求或轮询期间出现短暂 502/503/504，自动查询同目标正在进行的任务并续接轮询，
 *    绝不误报失败导致用户重复点击把同一视频上传两次。
 */
export async function postUploadWithPolling<T = Record<string, unknown>>(
  url: string,
  body: Record<string, unknown>,
  options?: {
    targetKey?: string;
    fallbackError?: string;
    pollIntervalMs?: number;
    maxWaitMs?: number;
    onProgress?: (progress: UploadTaskProgress) => void;
  }
): Promise<SafeJsonResult<T>> {
  const fallbackError = options?.fallbackError ?? '上传发布失败';
  const pollIntervalMs = options?.pollIntervalMs ?? 1000;
  const maxWaitMs = options?.maxWaitMs ?? 300_000;

  let taskId: string | undefined;
  let initialPhase = '正在提交上传请求…';

  try {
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
        phase?: string;
      }
    >(initRes, fallbackError);

    if (!initParsed.ok) {
      const isGatewayBlip =
        initParsed.status === 502 || initParsed.status === 503 || initParsed.status === 504;
      if (isGatewayBlip && options?.targetKey) {
        try {
          const probeRes = await fetch(
            `/api/upload/tasks/by-target/${encodeURIComponent(options.targetKey)}`,
            { method: 'GET' }
          );
          if (probeRes.ok) {
            const probeJson = (await probeRes.json()) as {
              id?: string;
              status?: 'running' | 'completed' | 'failed';
              phase?: string;
              result?: T;
              error?: string;
            };
            if (probeJson.status === 'completed' && probeJson.result) {
              return { ok: true, status: 200, data: probeJson.result as T & { error?: string } };
            }
            if (probeJson.status === 'running' && probeJson.id) {
              taskId = probeJson.id;
              initialPhase = probeJson.phase || '检测到后台上传仍在进行，已自动恢复追踪…';
            }
          }
        } catch {
          // Fall through to original gateway error if recovery probe fails
        }
      }
      if (!taskId) {
        return initParsed;
      }
    } else {
      if (initParsed.status !== 202 || !initParsed.data.taskId) {
        return initParsed;
      }
      taskId = initParsed.data.taskId;
      initialPhase = initParsed.data.phase || '正在后台准备成片并上传至 YouTube…';
    }
  } catch (err) {
    if (options?.targetKey) {
      try {
        const probeRes = await fetch(
          `/api/upload/tasks/by-target/${encodeURIComponent(options.targetKey)}`,
          { method: 'GET' }
        );
        if (probeRes.ok) {
          const probeJson = (await probeRes.json()) as {
            id?: string;
            status?: 'running' | 'completed' | 'failed';
            phase?: string;
            result?: T;
          };
          if (probeJson.status === 'completed' && probeJson.result) {
            return { ok: true, status: 200, data: probeJson.result as T & { error?: string } };
          }
          if (probeJson.status === 'running' && probeJson.id) {
            taskId = probeJson.id;
            initialPhase = probeJson.phase || '网络波动，已自动恢复后台上传追踪…';
          }
        }
      } catch {
        // ignore
      }
    }
    if (!taskId) {
      return {
        ok: false,
        status: 0,
        data: {
          error: `${fallbackError}：${err instanceof Error ? err.message : '网络请求中断'}`,
        } as T & { error?: string },
      };
    }
  }

  options?.onProgress?.({ phase: initialPhase, elapsed_ms: 0 });

  const startedAt = Date.now();
  let consecutiveGlitches = 0;

  while (Date.now() - startedAt < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    try {
      const pollRes = await fetch(`/api/upload/tasks/${encodeURIComponent(taskId)}`, {
        method: 'GET',
      });
      const pollParsed = await readJsonResponse<{
        status?: 'running' | 'completed' | 'failed';
        phase?: string;
        elapsed_ms?: number;
        result?: T;
        error?: string;
      }>(pollRes, fallbackError);

      if (!pollParsed.ok) {
        if (pollParsed.status === 404) {
          return {
            ok: false,
            status: 404,
            data: { error: pollParsed.data.error ?? '上传任务状态丢失，请刷新后确认是否已上传' } as T & {
              error?: string;
            },
          };
        }
        consecutiveGlitches++;
        if (consecutiveGlitches >= 8) {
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
          phase: task.phase || '正在后台上传至 YouTube…',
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
      if (consecutiveGlitches >= 8) {
        return {
          ok: false,
          status: 0,
          data: {
            error: `${fallbackError}：${err instanceof Error ? err.message : '轮询上传状态失败'}`,
          } as T & { error?: string },
        };
      }
    }
  }

  return {
    ok: false,
    status: 408,
    data: {
      error: `${fallbackError}：后台上传等待超时（超过 ${Math.round(maxWaitMs / 1000)} 秒），请刷新队列确认是否已上传成功，切勿重复点击。`,
    } as T & { error?: string },
  };
}

