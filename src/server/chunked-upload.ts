import fs from 'node:fs';
import path from 'node:path';

export interface ChunkUploadParams {
  uploadId: string;
  chunkIndex: number;
  totalChunks: number;
}

export type ChunkUploadResult =
  | {
      done: false;
      received: number;
      totalChunks: number;
    }
  | {
      done: true;
      bytes: number;
      targetPath: string;
    };

const UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const PART_PREFIX = 'upload-part-';
const PART_MAX_AGE_MS = 60 * 60 * 1000; // 1 hour
export const MAX_CHUNK_COUNT = 200;

export function parseChunkUploadParams(
  query: Record<string, unknown>
): ChunkUploadParams | null {
  const rawId = query.chunkUploadId;
  if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
    return null;
  }

  const uploadId = String(rawId).trim();
  if (!UPLOAD_ID_RE.test(uploadId)) {
    throw new Error('分片上传标识 (chunkUploadId) 格式无效');
  }

  const chunkIndex = Number(query.chunkIndex);
  const totalChunks = Number(query.totalChunks);

  if (
    !Number.isInteger(totalChunks) ||
    totalChunks < 1 ||
    totalChunks > MAX_CHUNK_COUNT
  ) {
    throw new Error(`分片总数 (totalChunks) 无效，需在 1–${MAX_CHUNK_COUNT} 之间`);
  }

  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
    throw new Error(`分片序号 (chunkIndex) 无效，需在 0–${totalChunks - 1} 之间`);
  }

  return { uploadId, chunkIndex, totalChunks };
}

function partFilePath(cacheDir: string, uploadId: string, chunkIndex: number): string {
  return path.join(
    cacheDir,
    `${PART_PREFIX}${uploadId}-${String(chunkIndex).padStart(4, '0')}.part`
  );
}

export function cleanupChunkParts(cacheDir: string, uploadId: string): void {
  if (!UPLOAD_ID_RE.test(uploadId)) return;
  try {
    const prefix = `${PART_PREFIX}${uploadId}-`;
    for (const name of fs.readdirSync(cacheDir)) {
      if (name.startsWith(prefix) && name.endsWith('.part')) {
        try {
          fs.unlinkSync(path.join(cacheDir, name));
        } catch {
          // best-effort cleanup
        }
      }
    }
  } catch {
    // ignore missing cacheDir
  }
}

export function pruneStaleChunkParts(cacheDir: string, nowMs = Date.now()): number {
  let removed = 0;
  try {
    for (const name of fs.readdirSync(cacheDir)) {
      if (!name.startsWith(PART_PREFIX) || !name.endsWith('.part')) continue;
      const fullPath = path.join(cacheDir, name);
      try {
        const stat = fs.statSync(fullPath);
        if (nowMs - stat.mtimeMs > PART_MAX_AGE_MS) {
          fs.unlinkSync(fullPath);
          removed++;
        }
      } catch {
        // ignore individual file race
      }
    }
  } catch {
    // ignore missing cacheDir
  }
  return removed;
}

function appendFileToFd(srcPath: string, dstFd: number): number {
  const CHUNK_SIZE = 1024 * 1024;
  const buf = Buffer.allocUnsafe(CHUNK_SIZE);
  const srcFd = fs.openSync(srcPath, 'r');
  let total = 0;
  try {
    while (true) {
      const bytesRead = fs.readSync(srcFd, buf, 0, CHUNK_SIZE, null);
      if (bytesRead <= 0) break;
      let written = 0;
      while (written < bytesRead) {
        written += fs.writeSync(dstFd, buf, written, bytesRead - written);
      }
      total += bytesRead;
    }
  } finally {
    fs.closeSync(srcFd);
  }
  return total;
}

export function writeOrAssembleChunk(params: {
  cacheDir: string;
  upload: ChunkUploadParams;
  chunkBuffer: Buffer;
  targetPath: string;
}): ChunkUploadResult {
  const { cacheDir, upload, chunkBuffer, targetPath } = params;
  fs.mkdirSync(cacheDir, { recursive: true });

  if (upload.chunkIndex === 0) {
    pruneStaleChunkParts(cacheDir);
  }

  const currentPart = partFilePath(cacheDir, upload.uploadId, upload.chunkIndex);
  fs.writeFileSync(currentPart, chunkBuffer);

  if (upload.chunkIndex < upload.totalChunks - 1) {
    return {
      done: false,
      received: upload.chunkIndex + 1,
      totalChunks: upload.totalChunks,
    };
  }

  // Final chunk arrived — verify all parts exist before assembling
  const parts: string[] = [];
  for (let i = 0; i < upload.totalChunks; i++) {
    const p = partFilePath(cacheDir, upload.uploadId, i);
    if (!fs.existsSync(p)) {
      throw new Error(`分片 ${i + 1}/${upload.totalChunks} 缺失，请重新上传该视频切片。`);
    }
    parts.push(p);
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const assemblingPath = `${targetPath}.${upload.uploadId}.assembling`;
  let totalBytes = 0;
  let dstFd: number | null = null;
  try {
    dstFd = fs.openSync(assemblingPath, 'w');
    for (const p of parts) {
      totalBytes += appendFileToFd(p, dstFd);
    }
    fs.closeSync(dstFd);
    dstFd = null;
    fs.renameSync(assemblingPath, targetPath);
  } catch (err) {
    if (dstFd !== null) {
      try {
        fs.closeSync(dstFd);
      } catch {
        // ignore
      }
    }
    try {
      if (fs.existsSync(assemblingPath)) fs.unlinkSync(assemblingPath);
    } catch {
      // ignore
    }
    throw err;
  } finally {
    cleanupChunkParts(cacheDir, upload.uploadId);
  }

  return {
    done: true,
    bytes: totalBytes,
    targetPath,
  };
}
