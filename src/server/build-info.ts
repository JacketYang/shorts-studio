import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface RuntimeBuildInfo {
  rev: string;
  short_sha: string | null;
  full_sha: string | null;
  branch: string | null;
  commit_message: string | null;
  commit_at: string | null;
  built_at: string | null;
  deployed_at: string | null;
  started_at: string;
  app_version: string;
  env: string;
  source: 'env' | 'git' | 'bundle' | 'fingerprint';
}

export interface ResolveBuildInfoOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  startedAt?: string;
  execGit?: (args: string[], cwd: string) => string | null;
}

function defaultExecGit(args: string[], cwd: string): string | null {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1500,
    });
    const trimmed = out.trim();
    return trimmed || null;
  } catch {
    return null;
  }
}

function readGitFromFiles(cwd: string): {
  fullSha: string | null;
  branch: string | null;
} {
  try {
    const gitDir = path.join(cwd, '.git');
    if (!fs.existsSync(gitDir)) return { fullSha: null, branch: null };
    const headPath = path.join(gitDir, 'HEAD');
    if (!fs.existsSync(headPath)) return { fullSha: null, branch: null };
    const headRaw = fs.readFileSync(headPath, 'utf8').trim();
    if (!headRaw) return { fullSha: null, branch: null };

    if (headRaw.startsWith('ref:')) {
      const refRel = headRaw.slice(4).trim();
      const branch = refRel.replace(/^refs\/heads\//, '') || null;
      const refFile = path.join(gitDir, refRel);
      if (fs.existsSync(refFile)) {
        const sha = fs.readFileSync(refFile, 'utf8').trim();
        return { fullSha: /^[0-9a-f]{7,40}$/i.test(sha) ? sha : null, branch };
      }
      const packedRefs = path.join(gitDir, 'packed-refs');
      if (fs.existsSync(packedRefs)) {
        const lines = fs.readFileSync(packedRefs, 'utf8').split('\n');
        for (const line of lines) {
          if (!line || line.startsWith('#') || line.startsWith('^')) continue;
          const [sha, refName] = line.trim().split(/\s+/);
          if (refName === refRel && sha && /^[0-9a-f]{7,40}$/i.test(sha)) {
            return { fullSha: sha, branch };
          }
        }
      }
      return { fullSha: null, branch };
    }

    return {
      fullSha: /^[0-9a-f]{7,40}$/i.test(headRaw) ? headRaw : null,
      branch: null,
    };
  } catch {
    return { fullSha: null, branch: null };
  }
}

function readPackageVersion(cwd: string): string {
  try {
    const pkgPath = path.join(cwd, 'package.json');
    if (!fs.existsSync(pkgPath)) return '0.0.0';
    const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    return typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function readDistBundleInfo(cwd: string): { bundleHash: string | null; builtAt: string | null } {
  try {
    const distHtml = path.join(cwd, 'dist', 'index.html');
    if (!fs.existsSync(distHtml)) return { bundleHash: null, builtAt: null };
    const stat = fs.statSync(distHtml);
    const html = fs.readFileSync(distHtml, 'utf8');
    const match = /assets\/index-([A-Za-z0-9_-]{6,16})\.(?:js|mjs)/i.exec(html);
    return {
      bundleHash: match?.[1] ?? null,
      builtAt: stat.mtime.toISOString(),
    };
  } catch {
    return { bundleHash: null, builtAt: null };
  }
}

function computeCodeFingerprint(cwd: string): string {
  const hash = crypto.createHash('sha1');
  const candidates = [
    path.join(cwd, 'package.json'),
    path.join(cwd, 'server.ts'),
    path.join(cwd, 'src', 'App.tsx'),
    path.join(cwd, 'dist', 'index.html'),
  ];
  let hits = 0;
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const st = fs.statSync(file);
      hash.update(`${path.basename(file)}:${st.size}:${Math.floor(st.mtimeMs)}\n`);
      hits++;
    } catch {
      // ignore
    }
  }
  if (hits === 0) return 'local';
  return hash.digest('hex').slice(0, 7);
}

function pickFirst(env: Record<string, string | undefined>, keys: string[]): string | null {
  for (const key of keys) {
    const v = env[key]?.trim();
    if (v) return v;
  }
  return null;
}

export function resolveRuntimeBuildInfo(options: ResolveBuildInfoOptions = {}): RuntimeBuildInfo {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const startedAt = options.startedAt ?? new Date().toISOString();
  const execGit = options.execGit ?? defaultExecGit;

  const envSha = pickFirst(env, [
    'BUILD_REV',
    'RENDER_GIT_COMMIT',
    'GITHUB_SHA',
    'RAILWAY_GIT_COMMIT_SHA',
    'VERCEL_GIT_COMMIT_SHA',
    'COMMIT_SHA',
    'SOURCE_VERSION',
  ]);
  const envBranch = pickFirst(env, [
    'BUILD_BRANCH',
    'RENDER_GIT_BRANCH',
    'GITHUB_REF_NAME',
    'RAILWAY_GIT_BRANCH',
    'VERCEL_GIT_COMMIT_REF',
    'GIT_BRANCH',
  ]);
  const envMsg = pickFirst(env, [
    'BUILD_COMMIT_MESSAGE',
    'RENDER_GIT_COMMIT_MESSAGE',
    'RAILWAY_GIT_COMMIT_MESSAGE',
    'VERCEL_GIT_COMMIT_MESSAGE',
  ]);
  const envBuildAt = pickFirst(env, ['BUILD_AT', 'COMMIT_AT', 'DEPLOYED_AT']);

  const gitShaCli = execGit(['rev-parse', 'HEAD'], cwd);
  const gitBranchCli = execGit(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  const gitCommitAtCli = execGit(['log', '-1', '--format=%cI'], cwd);
  const gitCommitMsgCli = execGit(['log', '-1', '--format=%s'], cwd);

  const fsGit = !gitShaCli ? readGitFromFiles(cwd) : { fullSha: null, branch: null };

  const fullShaRaw = envSha && envSha !== 'dev' ? envSha : gitShaCli ?? fsGit.fullSha;
  const fullSha = fullShaRaw ? fullShaRaw.trim() : null;
  const shortSha = fullSha ? fullSha.slice(0, 7) : null;
  const branch = envBranch ?? (gitBranchCli && gitBranchCli !== 'HEAD' ? gitBranchCli : fsGit.branch);
  const rawMsg = envMsg ?? gitCommitMsgCli ?? null;
  const commitMessage = rawMsg ? rawMsg.split('\n')[0].trim().slice(0, 90) : null;
  const commitAt = gitCommitAtCli ?? null;

  const { bundleHash, builtAt } = readDistBundleInfo(cwd);
  const appVersion = readPackageVersion(cwd);
  const nodeEnv = env.NODE_ENV || 'development';

  let rev: string;
  let source: RuntimeBuildInfo['source'];
  if (shortSha) {
    rev = shortSha;
    source = envSha && envSha !== 'dev' ? 'env' : 'git';
  } else if (bundleHash) {
    rev = `dist-${bundleHash.slice(0, 7)}`;
    source = 'bundle';
  } else {
    rev = `dev-${computeCodeFingerprint(cwd)}`;
    source = 'fingerprint';
  }

  const deployedAt = envBuildAt ?? builtAt ?? commitAt ?? startedAt;

  return {
    rev,
    short_sha: shortSha,
    full_sha: fullSha,
    branch: branch ?? null,
    commit_message: commitMessage,
    commit_at: commitAt,
    built_at: builtAt,
    deployed_at: deployedAt,
    started_at: startedAt,
    app_version: appVersion,
    env: nodeEnv,
    source,
  };
}

let cachedBuildInfo: RuntimeBuildInfo | null = null;

export function getRuntimeBuildInfo(): RuntimeBuildInfo {
  if (!cachedBuildInfo) {
    cachedBuildInfo = resolveRuntimeBuildInfo();
  }
  return cachedBuildInfo;
}
