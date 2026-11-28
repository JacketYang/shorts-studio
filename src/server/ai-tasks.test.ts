import assert from 'node:assert/strict';
import test from 'node:test';
import { AiTaskRunner } from './ai-tasks.ts';

test('AiTaskRunner runs tasks asynchronously without blocking and records completion or error', async () => {
  const runner = new AiTaskRunner(60_000);

  let release!: (val: { count: number }) => void;
  const gate = new Promise<{ count: number }>((resolve) => {
    release = resolve;
  });
  const started = runner.startTask(
    {
      kind: 'next_episode',
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      thinking_level: 'max',
    },
    () => gate
  );

  assert.equal(started.status, 'running');
  assert.equal(started.thinking_level, 'max');
  assert.equal(runner.getTask(started.id)?.status, 'running');

  release({ count: 3 });
  await new Promise((r) => setTimeout(r, 15));

  const done = runner.getTask(started.id);
  assert.equal(done?.status, 'completed');
  assert.deepEqual(done?.result, { count: 3 });

  const failed = runner.startTask(
    {
      kind: 'next_episode',
      provider: 'openai-compatible',
      model: 'o3',
      thinking_level: 'max',
    },
    async () => {
      throw new Error('Upstream error');
    }
  );
  await new Promise((r) => setTimeout(r, 15));
  const failedSnap = runner.getTask(failed.id);
  assert.equal(failedSnap?.status, 'failed');
  assert.equal(failedSnap?.error, 'Upstream error');
});
