import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveRuntimeBuildInfo } from './build-info.ts';

test('resolveRuntimeBuildInfo prefers Render / GitHub commit env vars when present', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-info-env-'));
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.2.3' }), 'utf8');
    const info = resolveRuntimeBuildInfo({
      cwd: dir,
      startedAt: '2026-11-28T15:30:00.000Z',
      execGit: () => null,
      env: {
        NODE_ENV: 'production',
        RENDER_GIT_COMMIT: 'a1b2c3d4e5f6789012345678901234567890abcd',
        RENDER_GIT_BRANCH: 'main',
        RENDER_GIT_COMMIT_MESSAGE: 'feat: add spacing guardrail\nextra line',
      },
    });

    assert.equal(info.rev, 'a1b2c3d');
    assert.equal(info.short_sha, 'a1b2c3d');
    assert.equal(info.branch, 'main');
    assert.equal(info.commit_message, 'feat: add spacing guardrail');
    assert.equal(info.app_version, '1.2.3');
    assert.equal(info.source, 'env');
    assert.equal(info.env, 'production');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveRuntimeBuildInfo reads .git/HEAD and ref files when git CLI is unavailable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-info-gitfs-'));
  try {
    fs.mkdirSync(path.join(dir, '.git', 'refs', 'heads'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, '.git', 'refs', 'heads', 'main'),
      'deadbeef1234567890abcdef1234567890abcdef\n',
      'utf8'
    );

    const info = resolveRuntimeBuildInfo({
      cwd: dir,
      startedAt: '2026-11-28T15:30:00.000Z',
      execGit: () => null,
      env: {},
    });

    assert.equal(info.rev, 'deadbee');
    assert.equal(info.short_sha, 'deadbee');
    assert.equal(info.branch, 'main');
    assert.equal(info.source, 'git');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveRuntimeBuildInfo falls back to Vite dist bundle hash or code fingerprint cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-info-dist-'));
  try {
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'dist', 'index.html'),
      '<script type="module" src="/assets/index-K9xP4m2q.js"></script>',
      'utf8'
    );

    const distInfo = resolveRuntimeBuildInfo({
      cwd: dir,
      startedAt: '2026-11-28T15:30:00.000Z',
      execGit: () => null,
      env: { NODE_ENV: 'production' },
    });
    assert.equal(distInfo.rev, 'dist-K9xP4m2');
    assert.equal(distInfo.source, 'bundle');
    assert.ok(distInfo.built_at);

    fs.rmSync(path.join(dir, 'dist'), { recursive: true, force: true });
    fs.writeFileSync(path.join(dir, 'server.ts'), 'console.log("hi")', 'utf8');
    const fpInfo = resolveRuntimeBuildInfo({
      cwd: dir,
      startedAt: '2026-11-28T15:30:00.000Z',
      execGit: () => null,
      env: {},
    });
    assert.ok(fpInfo.rev.startsWith('dev-'));
    assert.equal(fpInfo.source, 'fingerprint');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
