export interface SafeJsonResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  data: T & { error?: string };
}

/**
 * 精简前端展示用错误文案：过滤 ffmpeg / subprocess 命令行参数炸屏、编译参数横幅，并限制最大展示长度。
 */
export function sanitizeUiErrorMessage(raw: unknown, fallback = '操作失败', maxLen = 360): string {
  const text = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : '';
  const trimmed = text.trim();
  if (!trimmed) return fallback;

  if (/Command failed:|ffmpeg version|-filter_complex|configuration:\s+--/i.test(trimmed)) {
    const cleaned = trimmed
      .split(/\r?\n/)
      .filter(
        (line) =>
          !/^(Command failed:|ffmpeg version |Copyright |built with |configuration:|lib(av|sw|postproc)\w+\s+|Input #\d+|Output #\d+|Metadata:|Duration:|Stream #\d+:\d+|Stream mapping:|Press \[q\]|frame=\s*\d+)/i.test(
            line.trim()
          )
      )
      .map((line) => line.replace(/\[[^\]]+@\s*0x[0-9a-f]+\]\s*/gi, '').trim())
      .filter(Boolean);
    const tail = cleaned.slice(-2).join(' | ') || fallback;
    return tail.length > maxLen ? `${tail.slice(0, maxLen - 1)}…` : tail;
  }

  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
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
    taskBaseUrl?: string;
    fallbackError?: string;
    pollIntervalMs?: number;
    maxWaitMs?: number;
    onProgress?: (progress: UploadTaskProgress) => void;
  }
): Promise<SafeJsonResult<T>> {
  const fallbackError = options?.fallbackError ?? '上传发布失败';
  const taskBaseUrl = (options?.taskBaseUrl ?? '/api/upload/tasks').replace(/\/$/, '');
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
            `${taskBaseUrl}/by-target/${encodeURIComponent(options.targetKey)}`,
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
          `${taskBaseUrl}/by-target/${encodeURIComponent(options.targetKey)}`,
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
      const pollRes = await fetch(`${taskBaseUrl}/${encodeURIComponent(taskId)}`, {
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

export async function postCompilationWithPolling<T = Record<string, unknown>>(
  url: string,
  body: Record<string, unknown>,
  options?: {
    channelId?: string;
    fallbackError?: string;
    pollIntervalMs?: number;
    maxWaitMs?: number;
    onProgress?: (progress: UploadTaskProgress) => void;
  }
): Promise<SafeJsonResult<T>> {
  return postUploadWithPolling<T>(url, body, {
    targetKey: options?.channelId ? `build:${options.channelId}` : undefined,
    taskBaseUrl: '/api/compilations/tasks',
    fallbackError: options?.fallbackError ?? '合成 16:9 长片失败',
    pollIntervalMs: options?.pollIntervalMs ?? 1200,
    maxWaitMs: options?.maxWaitMs ?? 480_000,
    onProgress: options?.onProgress,
  });
}

export interface BinaryUploadProgress {
  uploadedBytes: number;
  totalBytes: number;
  chunkIndex: number;
  totalChunks: number;
}

export interface PostBinaryOptions {
  /** 单次请求分片阈值与大小（默认 8 MiB，远低于 32 MiB 网关限制） */
  chunkBytes?: number;
  onProgress?: (progress: BinaryUploadProgress) => void;
  shouldCancel?: () => boolean;
}

const DEFAULT_BINARY_CHUNK_BYTES = 8 * 1024 * 1024;
const FALLBACK_413_CHUNK_BYTES = 4 * 1024 * 1024;

function appendQueryParams(url: string, params: Record<string, string | number>): string {
  const sep = url.includes('?') ? '&' : '?';
  const qs = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  return `${url}${sep}${qs}`;
}

function createChunkUploadId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `up-${Date.now().toString(36)}-${rand}`;
}

async function postSingleBinaryChunk<T = Record<string, unknown>>(
  url: string,
  body: Blob,
  contentType: string,
  fallbackError: string
): Promise<SafeJsonResult<T>> {
  let lastResult: SafeJsonResult<T> | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': contentType },
        body,
      });
      const parsed = await readJsonResponse<T>(res, fallbackError);
      if (parsed.ok) return parsed;
      lastResult = parsed;
      const isTransient = parsed.status === 502 || parsed.status === 503 || parsed.status === 504;
      if (!isTransient || attempt === 1) return parsed;
    } catch (err) {
      if (attempt === 1) {
        return {
          ok: false,
          status: 0,
          data: {
            error: `${fallbackError}：${err instanceof Error ? err.message : '网络中断'}`,
          } as T & { error?: string },
        };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
  return lastResult ?? { ok: false, status: 500, data: { error: fallbackError } as T & { error?: string } };
}

async function uploadBlobInChunks<T = Record<string, unknown>>(
  url: string,
  blob: Blob,
  contentType: string,
  fallbackError: string,
  chunkBytes: number,
  options?: PostBinaryOptions
): Promise<SafeJsonResult<T>> {
  const totalBytes = blob.size;
  const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkBytes));
  const uploadId = createChunkUploadId();
  let lastParsed: SafeJsonResult<T> | null = null;

  for (let i = 0; i < totalChunks; i++) {
    if (options?.shouldCancel?.()) {
      return {
        ok: false,
        status: 499,
        data: { error: 'cancelled' } as T & { error?: string },
      };
    }

    const start = i * chunkBytes;
    const end = Math.min(totalBytes, start + chunkBytes);
    const slice = blob.slice(start, end);
    const chunkUrl = appendQueryParams(url, {
      chunkUploadId: uploadId,
      chunkIndex: i,
      totalChunks,
    });

    const parsed = await postSingleBinaryChunk<T>(
      chunkUrl,
      slice,
      contentType,
      `${fallbackError}（分片 ${i + 1}/${totalChunks}）`
    );

    if (!parsed.ok) {
      if (parsed.status === 413) {
        return {
          ok: false,
          status: 413,
          data: {
            error: `${fallbackError}：单分片（${(slice.size / 1048576).toFixed(1)} MB）仍触发网关体积限制 (HTTP 413)，请改用 720p 分辨率或稍后重试。`,
          } as T & { error?: string },
        };
      }
      return parsed;
    }

    lastParsed = parsed;
    options?.onProgress?.({
      uploadedBytes: end,
      totalBytes,
      chunkIndex: i + 1,
      totalChunks,
    });
  }

  return lastParsed ?? { ok: false, status: 500, data: { error: fallbackError } as T & { error?: string } };
}

/**
 * 上传二进制媒体：
 * - 小于等于 8 MiB 时单次直传（遇 413 自动切分 4 MiB 分片重试）；
 * - 超过 8 MiB 时自动按 8 MiB 分片上传并由服务端流式合并，彻底规避 32 MiB 网关上传限制。
 */
export async function postBinaryWithRetry<T = Record<string, unknown>>(
  url: string,
  blob: Blob,
  contentType: string,
  fallbackError = '上传媒体失败',
  options?: PostBinaryOptions
): Promise<SafeJsonResult<T>> {
  const chunkBytes = Math.max(256 * 1024, options?.chunkBytes ?? DEFAULT_BINARY_CHUNK_BYTES);

  if (blob.size > chunkBytes) {
    return uploadBlobInChunks<T>(url, blob, contentType, fallbackError, chunkBytes, options);
  }

  const single = await postSingleBinaryChunk<T>(url, blob, contentType, fallbackError);
  if (single.ok) {
    options?.onProgress?.({
      uploadedBytes: blob.size,
      totalBytes: blob.size,
      chunkIndex: 1,
      totalChunks: 1,
    });
    return single;
  }

  if (single.status === 413 && blob.size > FALLBACK_413_CHUNK_BYTES) {
    return uploadBlobInChunks<T>(
      url,
      blob,
      contentType,
      fallbackError,
      FALLBACK_413_CHUNK_BYTES,
      options
    );
  }

  return single;
}



