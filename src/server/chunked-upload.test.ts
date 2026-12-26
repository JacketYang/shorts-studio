import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  parseChunkUploadParams,
  pruneStaleChunkParts,
  writeOrAssembleChunk,
} from './chunked-upload';

test('parseChunkUploadParams returns null when omitted and rejects malformed values', () => {
  assert.equal(parseChunkUploadParams({ ext: 'mp4' }), null);
  assert.equal(parseChunkUploadParams({ chunkUploadId: '   ' }), null);

  assert.deepEqual(
    parseChunkUploadParams({
      chunkUploadId: 'up-abc12345',
      chunkIndex: '0',
      totalChunks: '3',
    }),
    { uploadId: 'up-abc12345', chunkIndex: 0, totalChunks: 3 }
  );

  assert.throws(() =>
    parseChunkUploadParams({
      chunkUploadId: '../bad/id',
      chunkIndex: '0',
      totalChunks: '2',
    })
  );
  assert.throws(() =>
    parseChunkUploadParams({
      chunkUploadId: 'up-valid-1234',
      chunkIndex: '2',
      totalChunks: '2',
    })
  );
  assert.throws(() =>
    parseChunkUploadParams({
      chunkUploadId: 'up-valid-1234',
      chunkIndex: '0',
      totalChunks: '0',
    })
  );
});

test('writeOrAssembleChunk writes parts safely, handles retry overwrite, assembles exact bytes, and cleans up', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunked-up-test-'));
  try {
    const cacheDir = path.join(tmpDir, 'cache');
    const outPath = path.join(tmpDir, 'out', 'final.mp4');
    const uploadId = 'up-test-987654';

    const c0 = Buffer.from('AAAA-part0-');
    const c1Bad = Buffer.from('WRONG');
    const c1Good = Buffer.from('BBBB-part1-');
    const c2 = Buffer.from('CCCC-part2');

    const r0 = writeOrAssembleChunk({
      cacheDir,
      upload: { uploadId, chunkIndex: 0, totalChunks: 3 },
      chunkBuffer: c0,
      targetPath: outPath,
    });
    assert.deepEqual(r0, { done: false, received: 1, totalChunks: 3 });

    // Simulate a retry overwriting chunk 1
    writeOrAssembleChunk({
      cacheDir,
      upload: { uploadId, chunkIndex: 1, totalChunks: 3 },
      chunkBuffer: c1Bad,
      targetPath: outPath,
    });
    writeOrAssembleChunk({
      cacheDir,
      upload: { uploadId, chunkIndex: 1, totalChunks: 3 },
      chunkBuffer: c1Good,
      targetPath: outPath,
    });

    const r2 = writeOrAssembleChunk({
      cacheDir,
      upload: { uploadId, chunkIndex: 2, totalChunks: 3 },
      chunkBuffer: c2,
      targetPath: outPath,
    });
    assert.equal(r2.done, true);
    if (r2.done) {
      assert.equal(r2.bytes, c0.length + c1Good.length + c2.length);
    }

    const assembled = fs.readFileSync(outPath);
    assert.deepEqual(assembled, Buffer.concat([c0, c1Good, c2]));

    // All .part files should be cleaned up
    const remainingParts = fs.readdirSync(cacheDir).filter((f) => f.endsWith('.part'));
    assert.equal(remainingParts.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('writeOrAssembleChunk throws on missing earlier part and pruneStaleChunkParts deletes old parts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunked-stale-test-'));
  try {
    const cacheDir = path.join(tmpDir, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const outPath = path.join(tmpDir, 'final.mp4');

    assert.throws(() =>
      writeOrAssembleChunk({
        cacheDir,
        upload: { uploadId: 'up-missing-001', chunkIndex: 1, totalChunks: 2 },
        chunkBuffer: Buffer.from('last'),
        targetPath: outPath,
      })
    );

    const stalePart = path.join(cacheDir, 'upload-part-old123456-0000.part');
    fs.writeFileSync(stalePart, 'stale');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(stalePart, twoHoursAgo, twoHoursAgo);

    const pruned = pruneStaleChunkParts(cacheDir);
    assert.equal(pruned, 1);
    assert.equal(fs.existsSync(stalePart), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
