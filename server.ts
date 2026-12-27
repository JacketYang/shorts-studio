import 'dotenv/config';
import express from 'express';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseStudioCsv, scoreChannelVideos } from './src/domain/analytics.ts';
import { buildDeterministicCommentReply } from './src/domain/daily-todo.ts';
import {
  isOwnerAuthoredComment,
  reconcileChannelRecordsWithRemote,
} from './src/domain/reconcile-local.ts';
import { auditPublishMetadata, sanitizeMetadataCandidate, sanitizeYoutubeSnippet } from './src/domain/metadata-guard.ts';
import { checkPublishSpacing, computeQuotaSummary, getPacificDateString, YOUTUBE_QUOTA_COSTS } from './src/domain/quota.ts';
import { FIXTURE_BALL_SORT, FIXTURE_MELODY_BOUNCE, FIXTURE_ORBIT_SYNC, FIXTURE_PENDULUM_WAVE, TEMPLATE_REGISTRY } from './src/domain/templates.ts';
import type { AiProviderType, Channel, ChannelProfile, CompilationChapter, CompilationRecord, QaReport, RejectionReasonTag, RenderRecord, SpecRecord, VideoRecord } from './src/domain/types.ts';
import {
  IdeaBatchSchema,
  MelodyEntrySchema,
  ReferenceChannelsSchema,
  TrendImportSchema,
  VIDEO_SPEC_JSON_SCHEMA,
  validateImportPayload,
} from './src/domain/videospec.ts';
import { encryptSecret, verifyOAuthState, verifyWorkerSignature } from './src/server/crypto.ts';
import { getRuntimeBuildInfo } from './src/server/build-info.ts';
import {
  SECRET_ENV_MAP,
  SECRET_LABELS,
  applySecretPatch,
  describeSecret,
  type SecretKey,
} from './src/server/secrets.ts';
import {
  draftCommentReplyWithGemini,
  fetchAvailableAiModels,
  generateDataDrivenExpansionSpecs,
  generateNextEpisodeSpecsWithGemini,
  generateSpecBatchWithGemini,
  rewriteMetadataBatchWithAi,
  runVisualQaWithGemini,
  suggestIdeaBatchWithGemini,
  testAiConnection,
} from './src/server/gemini.ts';
import { missingProviderKeyMessage, resolveServerAiKey } from './src/server/ai-protocols.ts';
import { AiTaskRunner } from './src/server/ai-tasks.ts';
import {
  checkRealVideoAlreadyUploaded,
  reconcileStaleUploadingVideos,
  UploadTaskRunner,
} from './src/server/upload-tasks.ts';
import {
  buildChunkFilterComplex,
  buildClipNormalizeFilterComplex,
  computeCompilationFadeSec,
  formatSubprocessError,
  parseFfprobeOutput,
  planCompilationStitch,
  type ProbedMediaInfo,
  type StitchInputMeta,
} from './src/server/ffmpeg-stitch.ts';
import {
  parseChunkUploadParams,
  writeOrAssembleChunk,
} from './src/server/chunked-upload.ts';
import {
  cleanupStorageArtifacts,
  normalizeDbConfig,
  normalizeStorageConfig,
  resolveMediaDirectories,
  scanStorageArtifacts,
  testStorageConnection,
  uploadArtifactToStorage,
} from './src/server/storage.ts';
import {
  approveAndScheduleRender,
  deleteChannelFromDb,
  deleteRenderCascade,
  deleteSpecCascade,
  deleteIdea,
  enqueueWorkbenchItems,
  executeRenderForSpec,
  expandIdeaRecordToSpec,
  getChannelDataStats,
  getChannelScopedState,
  idempotentUploadVideo,
  loadDb,
  mergeWorkspaceSnapshot,
  normalizeAiConfig,
  pruneStaleMockRemoteVideos,
  recomputePendingRenderNovelty,
  reopenRejectedSpec,
  resolveDbPath,
  runCronTick,
  saveDb,
  setWorkbenchPublishedLink,
  updateSpecCreative,
} from './src/server/store.ts';
import {
  applySyncScheduleUpdate,
  isChannelSyncDue,
  recordAutoSyncOutcome,
} from './src/server/auto-sync.ts';
import {
  applyAutopilotConfigUpdate,
  formatAutopilotSummary,
  isChannelAutopilotDue,
  normalizeAutopilotConfig,
  selectDueAutoPublishVideos,
  selectEligibleAutoReplyComments,
} from './src/server/autopilot.ts';
import {
  buildSanitizedSnapshot,
  encryptVaultFromDb,
  isEncryptedVaultPayload,
  mergeEncryptedVault,
} from './src/server/vault.ts';
import { buildCatalog } from './src/workbench/catalog/catalog.ts';
import { reconcileRemoteVideosToWorkbench } from './src/workbench/reconcile.ts';
import {
  addVideoToYoutubePlaylist,
  buildYoutubeAuthUrl,
  clearAccessTokenCache,
  deleteYoutubeVideo,
  exchangeCodeForYoutubeTokens,
  fetchAuthorizedYoutubeChannel,
  fetchChannelCommentsFromYoutube,
  getValidAccessTokenForChannel,
  moderateYoutubeComment,
  pollReferenceChannelOutliers,
  postFirstCommentOnYoutube,
  replyToYoutubeComment,
  resumableUploadVideoToYoutube,
  searchChannelByQuery,
  syncRemoteVideosFromYoutubeApi,
  updateYoutubeVideoMetadata,
  updateYoutubeVideoPrivacy,
  uploadThumbnailToYoutube,
  verifyYoutubeVideoPublicStatus,
  YoutubeAuthError,
} from './src/server/youtube.ts';

const execFileAsync = promisify(execFile);

/**
 * T14：读取渲染器写出的 <id>.qa.json。文件不存在或格式错误时返回 null
 * （旧视频没有这个文件，属于正常情况，不能报错）。
 */
function readQaReport(file: string): QaReport | null {
  try {
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as QaReport;
    if (!raw || !Array.isArray(raw.checks)) return null;
    return raw;
  } catch {
    return null;
  }
}

/**
 * T14：把渲染后自动 QA 合并进 RenderRecord。
 *
 * - auto_qa 存完整报告
 * - qa_score 是 0–1 的通过率
 * - qa_checks 里同名的项被自动 QA 覆盖（自动 QA 是实测，比 sim 预估更可信），
 *   没同名的追加在后面
 */
function mergeAutoQa(render: RenderRecord, qa: QaReport | null): void {
  if (!qa) return;
  const autoNames = new Set(qa.checks.map((c) => c.name));
  const kept = render.qa_checks.filter((c) => !autoNames.has(c.name));
  render.qa_checks = [...kept, ...qa.checks];
  render.auto_qa = qa;
  render.qa_score = qa.qa_score;
  // error 级自动检查全部通过，且原有 error 检查也通过，才算整体通过
  render.qa_passed = qa.qa_passed && render.qa_checks.filter((c) => c.severity === 'error').every((c) => c.passed);
}

async function ensureRenderedMp4(
  renderId: string,
  spec: SpecRecord['spec'],
  melodies: ReturnType<typeof loadDb>['melodies'],
  storageConfig: ReturnType<typeof loadDb>['storage_config'],
  renderRecord?: RenderRecord
): Promise<{ mp4File: string; ext: 'mp4' | 'webm'; remoteUrl: string | null; qa: QaReport | null }> {
  const dirs = resolveMediaDirectories(storageConfig);
  const specFile = path.join(dirs.cacheDir, `${renderId}.json`);
  const mp4File = path.join(dirs.rendersDir, `${renderId}.mp4`);
  const webmFile = path.join(dirs.rendersDir, `${renderId}.webm`);
  const legacyMp4 = path.resolve(process.cwd(), 'data', 'tmp-renders', `${renderId}.mp4`);
  if (!fs.existsSync(mp4File) && fs.existsSync(legacyMp4)) {
    fs.copyFileSync(legacyMp4, mp4File);
  }
  if (fs.existsSync(mp4File)) {
    const qa = readQaReport(path.join(dirs.rendersDir, `${renderId}.qa.json`));
    return { mp4File, ext: 'mp4', remoteUrl: renderRecord?.remote_url ?? null, qa };
  }
  if (fs.existsSync(webmFile)) {
    const qa = readQaReport(path.join(dirs.rendersDir, `${renderId}.qa.json`));
    return { mp4File: webmFile, ext: 'webm', remoteUrl: renderRecord?.remote_url ?? null, qa };
  }

  if (renderRecord?.remote_url) {
    return {
      mp4File: '',
      ext: renderRecord.media_ext ?? 'mp4',
      remoteUrl: renderRecord.remote_url,
      qa: readQaReport(path.join(dirs.rendersDir, `${renderId}.qa.json`)),
    };
  }

  if (renderRecord?.worker === 'browser-workbench') {
    throw new Error('该工坊视频尚未在浏览器端渲染并上传成片，请先点击「渲染成片并存入生产线存储」。');
  }

  let remoteUrl: string | null = null;
  if (!fs.existsSync(mp4File)) {
    const melId = spec.audio.music?.melody_ref.source === 'library' ? spec.audio.music.melody_ref.id : undefined;
    const melody = melodies.find((m) => m.id === melId);
    fs.writeFileSync(specFile, JSON.stringify({ spec, melody }), 'utf8');
    try {
      await execFileAsync('python3', [path.resolve(process.cwd(), 'workers/render/render_worker.py'), specFile, mp4File], {
        timeout: 240_000,
      });
    } catch (pyErr: unknown) {
      const msg = pyErr instanceof Error ? pyErr.message : String(pyErr);
      if (msg.includes('No module named')) {
        throw new Error('当前环境缺少 numpy/Pillow Python 依赖，无法按需导出；请在「制作与渲染」使用浏览器渲染并存入成片。');
      }
      throw new Error(formatSubprocessError(pyErr, 'Python 渲染脚本执行失败', 'python3'));
    }
    if (storageConfig.driver !== 'local') {
      try {
        const uploaded = await uploadArtifactToStorage({
          cfg: storageConfig,
          localFilePath: mp4File,
          category: 'renders',
          fileName: `${renderId}.mp4`,
        });
        remoteUrl = uploaded.remoteUrl;
      } catch {
        // Keep local MP4 usable even if background cloud sync fails
      }
    }
  }
  // T14：读取渲染器写出的 <renderId>.qa.json（不存在则返回 null）
  const qa = readQaReport(path.join(dirs.rendersDir, `${renderId}.qa.json`));
  return { mp4File, ext: 'mp4', remoteUrl, qa };
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '5mb' }));

  app.get('/privacy', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Shorts Studio — Privacy Policy / 隐私政策</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 48px auto; padding: 0 20px; line-height: 1.65; color: #0f172a; }
    h1 { font-size: 24px; margin-bottom: 8px; }
    h2 { font-size: 16px; margin-top: 24px; }
    .meta { color: #64748b; font-size: 13px; margin-bottom: 24px; }
  </style>
</head>
<body>
  <h1>Shorts Studio Privacy Policy (隐私政策)</h1>
  <div class="meta">Effective Date: 2026-11-13 · Contact: fu86871@gmail.com</div>
  <p>Shorts Studio is a creator-operated multi-channel YouTube workflow tool for deterministic physics/music video rendering, scheduling, analytics snapshots, and comment management.</p>
  <h2>1. Google / YouTube Data Accessed</h2>
  <p>When you explicitly authorize a YouTube channel via Google OAuth 2.0, Shorts Studio stores an encrypted OAuth refresh token (AES-256-GCM) solely to upload user-approved videos, update video privacy/metadata/playlists, and read channel performance analytics and comments for your own authorized channels.</p>
  <h2>2. Limited Use &amp; Non-Disclosure</h2>
  <p>Shorts Studio adheres to the Google API Services User Data Policy, including the Limited Use requirements. Your YouTube API data and OAuth tokens are never sold, shared with third parties, or used to train external models.</p>
  <h2>3. Token Deletion &amp; Revocation</h2>
  <p>You can click "Disconnect &amp; Delete Credentials" inside the Channels &amp; Settings page at any time to immediately erase encrypted refresh tokens from local storage, or revoke access in your Google Account security settings.</p>
</body>
</html>`);
  });

  app.get('/terms', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Shorts Studio — Terms of Service / 服务条款</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 48px auto; padding: 0 20px; line-height: 1.65; color: #0f172a; }
    h1 { font-size: 24px; margin-bottom: 8px; }
    h2 { font-size: 16px; margin-top: 24px; }
    .meta { color: #64748b; font-size: 13px; margin-bottom: 24px; }
  </style>
</head>
<body>
  <h1>Shorts Studio Terms of Service (服务条款)</h1>
  <div class="meta">Effective Date: 2026-11-13 · Contact: fu86871@gmail.com</div>
  <p>By using Shorts Studio, you agree to comply with the YouTube Terms of Service and Google API Services Terms of Service.</p>
  <h2>1. Authorized Ownership</h2>
  <p>You may only connect YouTube channels that you own or are explicitly authorized to manage. All uploaded media, titles, descriptions, and comments remain your sole responsibility.</p>
  <h2>2. Original &amp; Compliant Content</h2>
  <p>Shorts Studio enforces novelty guards, public-domain/CC0/original melody license checks, and quota ledgers to help creators avoid repetitive or copyright-infringing uploads.</p>
  <h2>3. Availability</h2>
  <p>This software is provided as-is for creator operations; YouTube API quota limits and OAuth Testing-mode 7-day token lifetimes are governed by Google Cloud Platform.</p>
</body>
</html>`);
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'shorts-studio',
      timestamp: new Date().toISOString(),
      build: getRuntimeBuildInfo(),
    });
  });

  app.get('/api/state', (req, res) => {
    const db = loadDb();
    const channelId = typeof req.query.channelId === 'string' ? req.query.channelId : db.channels[0]?.id;
    const scoped = getChannelScopedState(db, channelId);
    const dirs = resolveMediaDirectories(db.storage_config);

    const hydratedRenders = scoped.renders.map((r) => {
      if (r.media_ready && r.media_bytes) return r;
      if (r.worker === 'browser-workbench' && r.media_ready === false && !r.media_uploaded_at && !r.remote_url) {
        return r;
      }
      const mp4 = path.join(dirs.rendersDir, `${r.id}.mp4`);
      const webm = path.join(dirs.rendersDir, `${r.id}.webm`);
      const legacy = path.resolve(process.cwd(), 'data', 'tmp-renders', `${r.id}.mp4`);
      const existing = fs.existsSync(mp4)
        ? { path: mp4, ext: 'mp4' as const }
        : fs.existsSync(webm)
          ? { path: webm, ext: 'webm' as const }
          : fs.existsSync(legacy)
            ? { path: legacy, ext: 'mp4' as const }
            : null;
      if (existing) {
        const size = fs.statSync(existing.path).size;
        return {
          ...r,
          media_ready: true,
          media_ext: r.media_ext ?? existing.ext,
          media_bytes: r.media_bytes ?? size,
        };
      }
      if (r.remote_url) {
        return { ...r, media_ready: true };
      }
      return r;
    });

    const hydratedCompilations = scoped.compilations.map((c) => {
      const mp4 = path.join(dirs.compilationsDir, `${c.id}.mp4`);
      const legacy = path.resolve(process.cwd(), 'data', 'tmp-compilations', `${c.id}.mp4`);
      const localPath = fs.existsSync(mp4) ? mp4 : fs.existsSync(legacy) ? legacy : null;
      if (localPath) {
        return {
          ...c,
          file_ready: true,
          file_bytes: fs.statSync(localPath).size,
        };
      }
      if (c.remote_url) {
        return {
          ...c,
          file_ready: true,
          file_bytes: c.file_bytes ?? null,
        };
      }
      return {
        ...c,
        file_ready: false,
        file_bytes: null,
      };
    });

    res.json({
      ...scoped,
      renders: hydratedRenders,
      compilations: hydratedCompilations,
      _build: getRuntimeBuildInfo(),
    });
  });

  app.get('/api/templates', (_req, res) => {
    res.json({
      schema: VIDEO_SPEC_JSON_SCHEMA,
      templates: Object.values(TEMPLATE_REGISTRY).map((t) => ({
        key: t.key,
        version: t.version,
        name: t.name,
        description: t.description,
        status: t.status,
        events: t.events,
        allowedAxes: t.allowedAxes,
        jsonSchema: t.jsonSchema,
      })),
      fixtures: {
        melodyBounce: FIXTURE_MELODY_BOUNCE,
        ballSort: FIXTURE_BALL_SORT,
        pendulumWave: FIXTURE_PENDULUM_WAVE,
        orbitSync: FIXTURE_ORBIT_SYNC,
      },
    });
  });

  // ---------------------------------------------------------------------------
  // Real YouTube OAuth 2.0 Popup Flow (docs 06 §2 + AI Studio iframe pattern)
  // ---------------------------------------------------------------------------
  app.get('/api/auth/youtube/url', (req, res) => {
    try {
      const db = loadDb();
      const channelId = typeof req.query.channelId === 'string' ? req.query.channelId : db.channels[0]?.id;
      if (!channelId || !db.channels.some((c) => c.id === channelId)) {
        return res.status(404).json({ error: '频道不存在' });
      }
      const { url, redirectUri } = buildYoutubeAuthUrl(channelId);
      res.json({ url, redirectUri });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '生成 YouTube 授权链接失败' });
    }
  });


  // OAuth 回调收尾页：无论成功失败都 postMessage 回 opener，前端统一处理
  const sendOauthResultPage = (
    res: express.Response,
    payload: Record<string, unknown>,
    message: string,
    status = 200
  ) => {
    const safe = JSON.stringify(payload).replace(/</g, '\\u003c');
    res.status(status).send(`<!doctype html><html><head><meta charset="utf-8"><title>Shorts Studio</title>
      <style>body{font-family:system-ui,-apple-system,sans-serif;padding:32px;color:#0f172a}
      .box{max-width:440px;margin:40px auto;text-align:center}
      .i{font-size:40px;line-height:1}</style></head>
      <body><div class="box"><div class="i">${payload.type === 'YT_OAUTH_SUCCESS' ? '✅' : '⚠️'}</div>
      <p>${message}</p></div>
      <script>
        try {
          if (window.opener) {
            window.opener.postMessage(${safe}, '*');
            setTimeout(function(){ window.close(); }, 400);
          } else {
            window.location.href = '/';
          }
        } catch (e) {}
      </script></body></html>`);
  };

  const handleYoutubeOAuthCallback = async (req: express.Request, res: express.Response) => {
    try {
      const { code, state, error } = req.query;
      if (error) {
        return sendOauthResultPage(res, { type: 'YT_OAUTH_ERROR', error: String(error) }, '授权被取消或拒绝。', 400);
      }
      if (typeof code !== 'string' || typeof state !== 'string') {
        return sendOauthResultPage(res, { type: 'YT_OAUTH_ERROR', error: 'missing_code_or_state' }, '缺少 code 或 state 参数。', 400);
      }
      const parsedState = verifyOAuthState<{ channelId: string; ts: number }>(state);
      if (!parsedState?.channelId) {
        return sendOauthResultPage(res, { type: 'YT_OAUTH_ERROR', error: 'invalid_state' }, 'OAuth state 校验失败，请返回工作台重试。', 400);
      }

      const db = loadDb();
      const channel = db.channels.find((c) => c.id === parsedState.channelId);
      if (!channel) {
        return sendOauthResultPage(res, { type: 'YT_OAUTH_ERROR', error: 'channel_not_found' }, '目标频道不存在。', 404);
      }

      const tokens = await exchangeCodeForYoutubeTokens(code);
      const ytInfo = await fetchAuthorizedYoutubeChannel(tokens.access_token);

      // Enforce docs 06 §2: same yt_channel_id cannot connect to two different channels
      const conflict = db.channels.find(
        (other) => other.id !== channel.id && other.oauth_connected && other.yt_channel_id === ytInfo.yt_channel_id
      );
      if (conflict) {
        return res
          .status(409)
          .send(`<p>YouTube 频道 ${ytInfo.yt_channel_id} 已绑定至工作台频道 "${conflict.slug}"，禁止重复绑定。</p>`);
      }

      channel.yt_channel_id = ytInfo.yt_channel_id;
      channel.title = ytInfo.title;
      if (tokens.refresh_token) {
        channel.oauth_refresh_token_enc = encryptSecret(tokens.refresh_token);
      }
      channel.oauth_connected = Boolean(channel.oauth_refresh_token_enc || tokens.refresh_token);
      channel.oauth_connected_at = new Date().toISOString();
      channel.token_scopes = tokens.scope ? tokens.scope.split(' ') : [];
      if (channel.status === 'reauth_required' || channel.status === 'paused') {
        channel.status = channel.api_audit_verified ? 'connected' : 'audit_pending';
      }
      clearAccessTokenCache(channel.id);

      db.audit_log.unshift({
        id: `aud-${Date.now().toString(36)}`,
        channel_id: channel.id,
        actor: 'oauth@youtube',
        action: 'youtube_channel_connected',
        entity: ytInfo.yt_channel_id,
        payload: { title: ytInfo.title, scopes_count: channel.token_scopes.length },
        at: new Date().toISOString(),
      });
      saveDb(db);

      sendOauthResultPage(
        res,
        {
          type: 'YT_OAUTH_SUCCESS',
          channelId: channel.id,
          ytChannelId: ytInfo.yt_channel_id,
          title: ytInfo.title,
        },
        'YouTube 频道授权成功，正在返回工作台…'
      );
    } catch (err: unknown) {
      sendOauthResultPage(
        res,
        { type: 'YT_OAUTH_ERROR', error: err instanceof Error ? err.message : '未知错误' },
        'YouTube OAuth 回调失败，请返回工作台重试。',
        500
      );
    }
  };

  app.get(['/api/auth/youtube/callback', '/api/auth/youtube/callback/'], handleYoutubeOAuthCallback);

  app.post('/api/channels/:id/disconnect', (req, res) => {
    const db = loadDb();
    const channel = db.channels.find((c) => c.id === req.params.id);
    if (!channel) return res.status(404).json({ error: 'Channel not found' });
    channel.oauth_connected = false;
    channel.oauth_connected_at = null;
    channel.oauth_refresh_token_enc = null;
    channel.token_scopes = [];
    clearAccessTokenCache(channel.id);
    db.audit_log.unshift({
      id: `aud-${Date.now().toString(36)}`,
      channel_id: channel.id,
      actor: 'operator@shorts-studio',
      action: 'youtube_credentials_deleted',
      entity: channel.yt_channel_id,
      payload: { reason: 'manual_disconnect' },
      at: new Date().toISOString(),
    });
    saveDb(db);
    res.json({ disconnected: true });
  });

  const syncInFlightChannels = new Set<string>();

  async function executeChannelRemoteSync(
    channelId: string,
    trigger: 'manual' | 'scheduled'
  ): Promise<{
    syncedCount: number;
    quotaUsed: number;
    analyticsMatchedCount: number;
    analyticsSource: string;
    analyticsWarning?: string;
    analyticsEnableUrl?: string;
    analyticsNeedsReauth?: boolean;
    reconciledWorkbenchCount: number;
    reconciledVideos: number;
    sync_schedule: ReturnType<typeof recordAutoSyncOutcome>;
  }> {
    if (syncInFlightChannels.has(channelId)) {
      throw new Error('该频道正在同步中，请稍候片刻再试。');
    }
    syncInFlightChannels.add(channelId);
    try {
      const db = loadDb();
      const channel = db.channels.find((c) => c.id === channelId);
      if (!channel) throw new Error('Channel not found');
      if (!channel.oauth_connected || !channel.oauth_refresh_token_enc) {
        throw new Error('请先在「频道与设置」中点击「连接 YouTube 频道 (OAuth)」完成授权。');
      }

      try {
        const accessToken = await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc);
        const {
          videos,
          quotaUsed,
          analyticsMatchedCount,
          analyticsSource,
          analyticsWarning,
          analyticsEnableUrl,
          analyticsNeedsReauth,
        } = await syncRemoteVideosFromYoutubeApi({
          channelId: channel.id,
          accessToken,
        });

        const freshDb = loadDb();
        const freshChannel = freshDb.channels.find((c) => c.id === channelId);
        if (!freshChannel) throw new Error('Channel not found');

        const nowIso = new Date().toISOString();
        const datePt = getPacificDateString();
        freshDb.quota_ledger.push({
          id: `ql-sync-${Date.now().toString(36)}`,
          project_ref: freshChannel.gcp_project_ref,
          channel_id: freshChannel.id,
          date_pt: datePt,
          units: quotaUsed,
          op: 'videos.list',
          ref: trigger === 'scheduled' ? 'channel-auto-sync' : 'channel-sync',
          created_at: nowIso,
        });

        const others = freshDb.remote_videos.filter((v) => v.channel_id !== freshChannel.id);
        const hasRealSyncVideos = videos.some((v) => !v.yt_video_id.startsWith('YT_'));
        const existingMap = new Map(
          freshDb.remote_videos
            .filter((v) => v.channel_id === freshChannel.id && (!hasRealSyncVideos || !v.yt_video_id.startsWith('YT_')))
            .map((v) => [v.yt_video_id, v])
        );
        for (const rv of videos) {
          const prev = existingMap.get(rv.yt_video_id);
          const merged = { ...rv };
          if (!merged.retention_curve && prev?.retention_curve?.length) {
            merged.retention_curve = prev.retention_curve;
          }
          // Preserve authentic CSV-imported stayed_to_watch_pct when Analytics v2 lacked engagedViews
          if (merged.stayed_is_estimated && prev && !prev.stayed_is_estimated && prev.stayed_to_watch_pct > 0) {
            merged.stayed_to_watch_pct = prev.stayed_to_watch_pct;
            merged.stayed_is_estimated = false;
            if (merged.views > 0) {
              merged.engaged_views = Math.round(merged.views * (prev.stayed_to_watch_pct / 100));
            }
          }
          existingMap.set(rv.yt_video_id, merged);
        }
        const scored = scoreChannelVideos(pruneStaleMockRemoteVideos(Array.from(existingMap.values())));
        freshDb.remote_videos = [...others, ...scored];
        freshChannel.last_synced_at = nowIso;
        freshChannel.sync_schedule = recordAutoSyncOutcome(freshChannel.sync_schedule, {
          ok: true,
          syncedCount: videos.length,
        });

        const localReconcile = reconcileChannelRecordsWithRemote(freshDb, freshChannel.id);

        const reconciled = reconcileRemoteVideosToWorkbench({
          recipes: buildCatalog(),
          remoteVideos: scored,
          specs: freshDb.specs.filter((s) => s.channel_id === freshChannel.id),
          videos: freshDb.videos.filter((v) => v.channel_id === freshChannel.id),
          manualLinks: freshDb.workbench_links?.[freshChannel.id],
        });

        freshDb.audit_log.unshift({
          id: `aud-sync-${Date.now().toString(36)}`,
          channel_id: freshChannel.id,
          actor: trigger === 'scheduled' ? 'cron@shorts-studio' : 'operator@shorts-studio',
          action: trigger === 'scheduled' ? 'channel_auto_synced' : 'channel_manual_synced',
          entity: `channel:${freshChannel.id}`,
          payload: {
            syncedCount: videos.length,
            analyticsMatchedCount,
            quotaUsed,
            reconciledVideos: localReconcile.updatedVideos,
            reconciledSpecs: localReconcile.updatedSpecs,
            next_auto_sync_at: freshChannel.sync_schedule.next_auto_sync_at,
          },
          at: nowIso,
        });

        saveDb(freshDb);
        return {
          syncedCount: videos.length,
          quotaUsed,
          analyticsMatchedCount,
          analyticsSource,
          analyticsWarning,
          analyticsEnableUrl,
          analyticsNeedsReauth,
          reconciledWorkbenchCount: reconciled.byBaseId.size,
          reconciledVideos: localReconcile.updatedVideos,
          sync_schedule: freshChannel.sync_schedule,
        };
      } catch (err: unknown) {
        const failDb = loadDb();
        const failCh = failDb.channels.find((c) => c.id === channelId);
        if (failCh) {
          if (err instanceof YoutubeAuthError && err.code === 'invalid_grant') {
            failCh.status = 'reauth_required';
          }
          failCh.sync_schedule = recordAutoSyncOutcome(failCh.sync_schedule, {
            ok: false,
            error: err instanceof Error ? err.message : '同步远端视频失败',
          });
          saveDb(failDb);
        }
        throw err;
      }
    } finally {
      syncInFlightChannels.delete(channelId);
    }
  }

  app.post('/api/channels/:id/sync', async (req, res) => {
    const db = loadDb();
    const channel = db.channels.find((c) => c.id === req.params.id);
    if (!channel) return res.status(404).json({ error: 'Channel not found' });
    if (!channel.oauth_connected || !channel.oauth_refresh_token_enc) {
      return res.status(400).json({ error: '请先在「频道与设置」中点击「连接 YouTube 频道 (OAuth)」完成授权。' });
    }
    try {
      const out = await executeChannelRemoteSync(channel.id, 'manual');
      res.json(out);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '同步远端视频失败' });
    }
  });

  app.post('/api/channels/:id/sync-schedule', async (req, res) => {
    try {
      const db = loadDb();
      const channel = db.channels.find((c) => c.id === req.params.id);
      if (!channel) return res.status(404).json({ error: 'Channel not found' });
      const { enabled, runs_per_day, run_now } = req.body ?? {};
      const nextSchedule = applySyncScheduleUpdate(
        channel.sync_schedule,
        { enabled, runs_per_day },
        { lastSyncedAt: channel.last_synced_at ?? null }
      );
      channel.sync_schedule = nextSchedule;
      db.audit_log.unshift({
        id: `aud-sched-${Date.now().toString(36)}`,
        channel_id: channel.id,
        actor: 'operator@shorts-studio',
        action: 'channel_sync_schedule_updated',
        entity: `channel:${channel.id}`,
        payload: {
          enabled: nextSchedule.enabled,
          runs_per_day: nextSchedule.runs_per_day,
          interval_hours: nextSchedule.interval_hours,
          next_auto_sync_at: nextSchedule.next_auto_sync_at,
        },
        at: new Date().toISOString(),
      });
      saveDb(db);

      let syncResult = null;
      if (run_now === true && channel.oauth_connected && channel.oauth_refresh_token_enc) {
        syncResult = await executeChannelRemoteSync(channel.id, 'manual');
      }
      const updatedDb = loadDb();
      const finalChannel = updatedDb.channels.find((c) => c.id === channel.id);
      res.json({
        ok: true,
        sync_schedule: finalChannel?.sync_schedule ?? nextSchedule,
        syncResult,
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '更新定时拉取配置失败' });
    }
  });

  const autopilotInFlightChannels = new Set<string>();
  async function executeChannelAutopilot(
    channelId: string,
    trigger: 'scheduled' | 'manual'
  ): Promise<{
    ok: boolean;
    repliedCount: number;
    publishedCount: number;
    firstCommentsCount: number;
    summary: string;
    errors: string[];
    autopilot: ReturnType<typeof normalizeAutopilotConfig>;
  }> {
    if (autopilotInFlightChannels.has(channelId)) {
      throw new Error('自动运营任务正在执行中，请稍候。');
    }
    autopilotInFlightChannels.add(channelId);
    const now = new Date();
    const nowIso = now.toISOString();
    const errors: string[] = [];
    let repliedCount = 0;
    let publishedCount = 0;
    let firstCommentsCount = 0;
    let skippedReason: string | undefined;

    try {
      const db = loadDb();
      const channel = db.channels.find((c) => c.id === channelId);
      const profile = db.profiles.find((p) => p.channel_id === channelId);
      if (!channel || !profile) {
        throw new Error('频道或频道画像不存在');
      }
      const cfg = normalizeAutopilotConfig(profile.autopilot);
      if (trigger === 'scheduled' && !cfg.enabled) {
        return {
          ok: true,
          repliedCount: 0,
          publishedCount: 0,
          firstCommentsCount: 0,
          summary: '自动运营已关闭',
          errors: [],
          autopilot: cfg,
        };
      }
      if (!channel.oauth_connected || !channel.oauth_refresh_token_enc) {
        throw new Error('请先连接 YouTube 频道 (OAuth) 后再启用自动运营。');
      }

      const accessToken = await getValidAccessTokenForChannel(
        channel.id,
        channel.oauth_refresh_token_enc
      );

      // 1. Auto-publish at most 1 due scheduled video whose MP4 is ready and novelty isn't blocked
      if (cfg.auto_publish_scheduled) {
        const pubDb = loadDb();
        const duePick = selectDueAutoPublishVideos({
          videos: pubDb.videos,
          renders: pubDb.renders,
          specs: pubDb.specs,
          quotaLedger: pubDb.quota_ledger,
          channelId: channel.id,
          projectRef: channel.gcp_project_ref,
          nowMs: now.getTime(),
          maxPerTick: 1,
        });
        skippedReason = duePick.skippedReason;

        for (const candidate of duePick.candidates) {
          const specRec = pubDb.specs.find((s) => s.id === candidate.spec_id);
          const renderRec = pubDb.renders.find((r) => r.id === candidate.render_id);
          if (!specRec || !renderRec) continue;

          try {
            const { mp4File } = await ensureRenderedMp4(
              candidate.render_id,
              structuredClone(specRec.spec),
              pubDb.melodies,
              { ...pubDb.storage_config, keep_local_cache_after_upload: true },
              renderRec
            );

            const uploaded = await resumableUploadVideoToYoutube({
              accessToken,
              mp4Path: mp4File,
              video: candidate,
              tags: specRec.spec.publish.tags,
              categoryId: specRec.spec.publish.category_id ?? '24',
              madeForKids: specRec.spec.publish.made_for_kids,
              containsSyntheticMedia: specRec.spec.publish.contains_synthetic_media,
              defaultLanguage: specRec.spec.publish.default_language,
              publishMode: { kind: 'public_now' },
            });

            const freshDb = loadDb();
            const freshVideo = freshDb.videos.find((v) => v.id === candidate.id);
            const freshChannel = freshDb.channels.find((c) => c.id === channel.id);
            if (!freshVideo || !freshChannel) continue;

            const datePt = getPacificDateString();
            const doneIso = new Date().toISOString();
            freshDb.quota_ledger.push({
              id: `ql-ap-${Date.now().toString(36)}`,
              project_ref: freshChannel.gcp_project_ref,
              channel_id: freshChannel.id,
              date_pt: datePt,
              units: YOUTUBE_QUOTA_COSTS['videos.insert'],
              op: 'videos.insert',
              ref: freshVideo.idempotency_key,
              created_at: doneIso,
            });
            freshVideo.yt_video_id = uploaded.ytVideoId;
            freshVideo.privacy = uploaded.privacyStatus;
            if (uploaded.privacyStatus === 'public') {
              freshVideo.state = 'published';
              freshVideo.published_at = doneIso;
              freshVideo.error_message = null;
            } else if (uploaded.publishAt) {
              freshVideo.state = 'scheduled';
              freshVideo.privacy = 'private';
              freshVideo.published_at = null;
              freshVideo.error_message = `已上传为定时发布，YouTube 将于 ${uploaded.publishAt} 自动公开。`;
            } else {
              freshVideo.state = 'semi_manual_pending';
              freshVideo.published_at = null;
              freshVideo.error_message = '自动运营已上传至 YouTube（私享待公开），请在排期页校验公开。';
            }
            freshDb.audit_log.unshift({
              id: `aud-ap-pub-${Date.now().toString(36)}`,
              channel_id: freshChannel.id,
              actor: 'autopilot@shorts-studio',
              action: 'autopilot_video_uploaded',
              entity: uploaded.ytVideoId,
              payload: { video_id: freshVideo.id, trigger, privacy: uploaded.privacyStatus },
              at: doneIso,
            });
            saveDb(freshDb);
            publishedCount++;

            if (
              freshVideo.state !== 'scheduled' &&
              freshVideo.first_comment &&
              !freshVideo.first_comment_posted
            ) {
              try {
                await postFirstCommentOnYoutube({
                  accessToken,
                  ytChannelId: freshChannel.yt_channel_id,
                  ytVideoId: uploaded.ytVideoId,
                  text: freshVideo.first_comment,
                });
                const cmtDb = loadDb();
                const cmtVideo = cmtDb.videos.find((v) => v.id === candidate.id);
                if (cmtVideo) {
                  cmtVideo.first_comment_posted = true;
                  cmtDb.quota_ledger.push({
                    id: `ql-ap-fc-${Date.now().toString(36)}`,
                    project_ref: freshChannel.gcp_project_ref,
                    channel_id: freshChannel.id,
                    date_pt: datePt,
                    units: YOUTUBE_QUOTA_COSTS['commentThreads.insert'],
                    op: 'commentThreads.insert',
                    ref: uploaded.ytVideoId,
                    created_at: new Date().toISOString(),
                  });
                  saveDb(cmtDb);
                }
                firstCommentsCount++;
              } catch {
                // Non-fatal while YouTube processes the uploaded video
              }
            }
          } catch (pubErr: unknown) {
            const msg = pubErr instanceof Error ? pubErr.message : '自动发布失败';
            errors.push(msg);
            const errDb = loadDb();
            const errChannel = errDb.channels.find((c) => c.id === channel.id);
            const errVideo = errDb.videos.find((v) => v.id === candidate.id);
            if (pubErr instanceof YoutubeAuthError && pubErr.code === 'invalid_grant' && errChannel) {
              errChannel.status = 'reauth_required';
            }
            if (errVideo && !errVideo.yt_video_id) {
              errVideo.state = 'failed';
              errVideo.error_message = `自动发布失败：${msg}`;
            }
            saveDb(errDb);
          }
        }
      }

      // 2. Auto-reply safe viewer comments within daily reply cap
      if (cfg.auto_reply_comments) {
        const repDb = loadDb();
        const postedFirstComments = new Set(
          repDb.videos
            .filter((v) => v.channel_id === channel.id && v.first_comment)
            .map((v) => v.first_comment!.replace(/\s+/g, ' ').trim().toLowerCase())
        );
        const selection = selectEligibleAutoReplyComments({
          comments: repDb.comments,
          channelId: channel.id,
          channelTitle: channel.title,
          postedFirstComments,
          oauthConnected: Boolean(channel.oauth_connected && channel.oauth_refresh_token_enc),
          dailyReplyCap: cfg.daily_reply_cap,
          timeZone: profile.tz,
          nowMs: now.getTime(),
          maxPerTick: 5,
        });

        for (const item of selection.candidates) {
          try {
            await replyToYoutubeComment({
              accessToken,
              parentCommentId: item.comment.yt_comment_id,
              text: item.text,
            });
            const cDb = loadDb();
            const target = cDb.comments.find((c) => c.id === item.comment.id);
            if (target) {
              const rIso = new Date().toISOString();
              target.reply_text = item.text;
              target.status = 'replied';
              target.replied_at = rIso;
              cDb.quota_ledger.push({
                id: `ql-ap-rep-${Date.now().toString(36)}-${repliedCount}`,
                project_ref: channel.gcp_project_ref,
                channel_id: channel.id,
                date_pt: getPacificDateString(),
                units: YOUTUBE_QUOTA_COSTS['comments.insert'],
                op: 'comments.insert',
                ref: target.yt_comment_id,
                created_at: rIso,
              });
              cDb.audit_log.unshift({
                id: `aud-ap-rep-${Date.now().toString(36)}-${repliedCount}`,
                channel_id: channel.id,
                actor: 'autopilot@shorts-studio',
                action: 'autopilot_comment_replied',
                entity: target.yt_comment_id,
                payload: { author: target.author, title: target.video_title.slice(0, 48), trigger },
                at: rIso,
              });
              saveDb(cDb);
              repliedCount++;
            }
          } catch (repErr: unknown) {
            const msg = repErr instanceof Error ? repErr.message : '自动回复评论失败';
            errors.push(msg);
            if (repErr instanceof YoutubeAuthError && repErr.code === 'invalid_grant') {
              const errDb = loadDb();
              const errChannel = errDb.channels.find((c) => c.id === channel.id);
              if (errChannel) errChannel.status = 'reauth_required';
              saveDb(errDb);
              break;
            }
          }
        }
      }

      const summary = formatAutopilotSummary({
        repliedCount,
        publishedCount,
        firstCommentsCount,
        skippedReason,
        errors,
      });

      const finalDb = loadDb();
      const finalProfile = finalDb.profiles.find((p) => p.channel_id === channel.id);
      const nextCfg = {
        ...normalizeAutopilotConfig(finalProfile?.autopilot),
        last_run_at: nowIso,
        last_run_status: errors.length > 0 ? ('error' as const) : ('ok' as const),
        last_run_summary: summary,
        last_run_error: errors.length > 0 ? errors[0].slice(0, 240) : null,
      };
      if (finalProfile) {
        finalProfile.autopilot = nextCfg;
      }
      if (trigger === 'manual' || repliedCount > 0 || publishedCount > 0 || errors.length > 0) {
        finalDb.audit_log.unshift({
          id: `aud-ap-run-${Date.now().toString(36)}`,
          channel_id: channel.id,
          actor: 'autopilot@shorts-studio',
          action: 'autopilot_round_completed',
          entity: `channel:${channel.id}`,
          payload: { trigger, repliedCount, publishedCount, firstCommentsCount, errorsCount: errors.length },
          at: nowIso,
        });
      }
      saveDb(finalDb);

      return {
        ok: errors.length === 0,
        repliedCount,
        publishedCount,
        firstCommentsCount,
        summary,
        errors,
        autopilot: nextCfg,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '自动运营巡检失败';
      const failDb = loadDb();
      const failProfile = failDb.profiles.find((p) => p.channel_id === channelId);
      const failChannel = failDb.channels.find((c) => c.id === channelId);
      if (err instanceof YoutubeAuthError && err.code === 'invalid_grant' && failChannel) {
        failChannel.status = 'reauth_required';
      }
      if (failProfile) {
        failProfile.autopilot = {
          ...normalizeAutopilotConfig(failProfile.autopilot),
          last_run_at: nowIso,
          last_run_status: 'error',
          last_run_summary: `巡检失败：${message}`,
          last_run_error: message.slice(0, 240),
        };
        saveDb(failDb);
      }
      throw err;
    } finally {
      autopilotInFlightChannels.delete(channelId);
    }
  }

  app.post('/api/channels/:id/autopilot', (req, res) => {
    try {
      const db = loadDb();
      const channel = db.channels.find((c) => c.id === req.params.id);
      const profile = db.profiles.find((p) => p.channel_id === req.params.id);
      if (!channel || !profile) {
        return res.status(404).json({ error: 'Channel not found' });
      }
      const { enabled, auto_reply_comments, auto_publish_scheduled, daily_reply_cap } = req.body ?? {};
      const nextCfg = applyAutopilotConfigUpdate(profile.autopilot, {
        enabled,
        auto_reply_comments,
        auto_publish_scheduled,
        daily_reply_cap,
      });
      profile.autopilot = nextCfg;
      db.audit_log.unshift({
        id: `aud-ap-cfg-${Date.now().toString(36)}`,
        channel_id: channel.id,
        actor: 'operator@shorts-studio',
        action: 'autopilot_config_updated',
        entity: `channel:${channel.id}`,
        payload: {
          enabled: nextCfg.enabled,
          auto_reply_comments: nextCfg.auto_reply_comments,
          auto_publish_scheduled: nextCfg.auto_publish_scheduled,
          daily_reply_cap: nextCfg.daily_reply_cap,
        },
        at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({ ok: true, autopilot: nextCfg });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '更新自动运营配置失败' });
    }
  });

  app.post('/api/channels/:id/autopilot/run-now', async (req, res) => {
    try {
      const result = await executeChannelAutopilot(req.params.id, 'manual');
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '执行自动运营巡检失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Import VideoSpec / SpecBatch / IdeaBatch
  // ---------------------------------------------------------------------------
  app.post('/api/import', (req, res) => {
    const db = loadDb();
    const { payload, dry_run = false, channel_slug } = req.body ?? {};

    const existingSpecHashesByChannel = new Map<string, Set<string>>();
    const existingSpecKeysByChannel = new Map<string, Set<string>>();
    for (const s of db.specs) {
      if (!existingSpecHashesByChannel.has(s.channel_id)) existingSpecHashesByChannel.set(s.channel_id, new Set());
      if (!existingSpecKeysByChannel.has(s.channel_id)) existingSpecKeysByChannel.set(s.channel_id, new Set());
      existingSpecHashesByChannel.get(s.channel_id)!.add(s.spec_hash);
      existingSpecKeysByChannel.get(s.channel_id)!.add(s.spec.spec_key);
    }

    const result = validateImportPayload(payload, {
      channels: db.channels,
      melodies: db.melodies,
      existingSpecHashesByChannel,
      existingSpecKeysByChannel,
      overrideChannelSlug: typeof channel_slug === 'string' ? channel_slug : undefined,
    });

    const created: SpecRecord[] = [];
    if (!dry_run && result.accepted.length > 0) {
      const now = new Date().toISOString();
      for (const item of result.accepted) {
        const rec: SpecRecord = {
          id: `spec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          channel_id: item.channel_id,
          spec: item.spec,
          spec_hash: item.spec_hash,
          schema_version: 'videospec/1',
          status: 'spec_ready',
          series_id: item.spec.concept.series?.slug ?? null,
          episode: item.spec.concept.series?.episode ?? null,
          created_at: now,
          updated_at: now,
        };
        db.specs.unshift(rec);
        created.push(rec);
      }
      saveDb(db);
    }

    res.json({
      dry_run: Boolean(dry_run),
      acceptedCount: result.accepted.length,
      created,
      issues: result.issues,
    });
  });

  app.post('/api/ideas/import', (req, res) => {
    const db = loadDb();
    const parsed = IdeaBatchSchema.safeParse(req.body?.payload ?? req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'ideabatch/1 校验失败' });
    }
    const now = new Date().toISOString();
    let added = 0;
    for (const item of parsed.data.items) {
      const targetChannel =
        db.channels.find((c) => c.slug === item.channel_slug) ??
        db.channels.find((c) => c.id === req.body?.channelId) ??
        db.channels[0];
      if (!targetChannel) continue;
      if (db.ideas.some((i) => i.channel_id === targetChannel.id && i.idea.idea_key === item.idea_key)) {
        continue;
      }
      db.ideas.unshift({
        id: `idea-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        channel_id: targetChannel.id,
        batch_id: parsed.data.batch_id,
        idea: item,
        status: 'pending',
        spec_id: null,
        created_at: now,
      });
      added++;
    }
    saveDb(db);
    res.json({ addedCount: added });
  });

  app.post('/api/ideas/:id/expand', (req, res) => {
    try {
      const db = loadDb();
      const spec = expandIdeaRecordToSpec(db, req.params.id);
      saveDb(db);
      res.json({ spec });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '展开创意失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // AI Producers (Full-Quality Background Task Queue + Synchronous Fallback)
  // ---------------------------------------------------------------------------
  const aiTasks = new AiTaskRunner();
  const uploadTasks = new UploadTaskRunner();
  const compilationTasks = new UploadTaskRunner(60 * 60_000);

  // Reconcile any stale 'uploading' states left over from prior server restarts
  {
    const bootDb = loadDb();
    let changed = reconcileStaleUploadingVideos(bootDb) > 0;
    if (recomputePendingRenderNovelty(bootDb) > 0) changed = true;
    if (changed) saveDb(bootDb);
  }

  app.post('/api/renders/recalculate-novelty', (req, res) => {
    try {
      const db = loadDb();
      const channelId = typeof req.body?.channelId === 'string' ? req.body.channelId : undefined;
      const updated = recomputePendingRenderNovelty(db, channelId);
      if (updated > 0) saveDb(db);
      res.json({ ok: true, updated });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : '重算差异度失败' });
    }
  });

  app.get('/api/ai/tasks/:id', (req, res) => {
    const task = aiTasks.getTask(req.params.id);
    if (!task) {
      return res.status(404).json({ error: 'AI 任务不存在或已过期，请重新发起' });
    }
    res.json(task);
  });

  app.get('/api/upload/tasks/by-target/:targetKey', (req, res) => {
    const active = uploadTasks.getActiveTaskForTarget(req.params.targetKey);
    const task = active ?? uploadTasks.getLatestTaskForTarget(req.params.targetKey);
    if (!task) {
      return res.status(404).json({ error: '暂无对应上传任务' });
    }
    res.json(task);
  });

  app.get('/api/upload/tasks/:id', (req, res) => {
    const task = uploadTasks.getTask(req.params.id);
    if (!task) {
      return res.status(404).json({ error: '上传任务不存在或已过期，请刷新确认发布状态' });
    }
    res.json(task);
  });

  app.get('/api/compilations/tasks/by-target/:targetKey', (req, res) => {
    const active = compilationTasks.getActiveTaskForTarget(req.params.targetKey);
    const task = active ?? compilationTasks.getLatestTaskForTarget(req.params.targetKey);
    if (!task) {
      return res.json({ status: 'none' });
    }
    res.json(task);
  });

  app.get('/api/compilations/tasks/:id', (req, res) => {
    const task = compilationTasks.getTask(req.params.id);
    if (!task) {
      return res.status(404).json({ error: '合集合成任务不存在或已过期，请在已渲染成片列表确认是否已生成' });
    }
    res.json(task);
  });

  const assertActiveAiReady = (aiConfig: ReturnType<typeof normalizeAiConfig>, currentMonthSpendUsd: number, monthlyBudgetUsd: number) => {
    if (!resolveServerAiKey(aiConfig.provider)) {
      throw new Error(missingProviderKeyMessage(aiConfig.provider));
    }
    if (currentMonthSpendUsd >= monthlyBudgetUsd) {
      throw new Error(
        `频道本月 AI 预算已达上限 ($${currentMonthSpendUsd.toFixed(2)} / $${monthlyBudgetUsd.toFixed(2)})`
      );
    }
  };

  const ingestGeneratedSpecs = (
    db: ReturnType<typeof loadDb>,
    channelId: string,
    specs: SpecRecord['spec'][]
  ): { created: SpecRecord[]; issues: ReturnType<typeof validateImportPayload>['issues'] } => {
    const history = db.specs.filter((s) => s.channel_id === channelId);
    const existingKeys = new Set(history.map((h) => h.spec.spec_key));
    const profile = db.profiles.find((p) => p.channel_id === channelId);
    const forbidden = profile?.brand.forbidden_topics ?? [];

    const preparedSpecs = specs.map((raw, idx) => {
      const cloned = structuredClone(raw);
      const cleaned = sanitizeMetadataCandidate({
        title: cloned.publish.title,
        hookLine: cloned.concept.hook_line,
        description: cloned.publish.description,
        tags: cloned.publish.tags,
        forbiddenTopics: forbidden,
      });
      cloned.publish.title = cleaned.title;
      cloned.publish.description = cleaned.description;
      cloned.publish.tags = cleaned.tags;
      cloned.concept.hook_line = cleaned.hookLine;
      let key = String(cloned.spec_key || `spec-${Date.now().toString(36)}-${idx}`)
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 72);
      if (key.length < 6) key = `spec-${Date.now().toString(36)}-${idx}`;
      while (existingKeys.has(key)) {
        key = `${key.slice(0, 62)}-${Math.random().toString(36).slice(2, 6)}`;
      }
      existingKeys.add(key);
      cloned.spec_key = key;
      return cloned;
    });

    const batchPayload = {
      schema: 'specbatch/1',
      batch_id: `ai-${Date.now().toString(36)}`,
      generated_at: new Date().toISOString(),
      items: preparedSpecs,
    };
    const validation = validateImportPayload(batchPayload, {
      channels: db.channels,
      melodies: db.melodies,
      existingSpecHashesByChannel: new Map([[channelId, new Set(history.map((h) => h.spec_hash))]]),
      existingSpecKeysByChannel: new Map([[channelId, new Set(history.map((h) => h.spec.spec_key))]]),
    });
    const now = new Date().toISOString();
    const created: SpecRecord[] = [];
    for (const acc of validation.accepted) {
      const rec: SpecRecord = {
        id: `spec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        channel_id: channelId,
        spec: acc.spec,
        spec_hash: acc.spec_hash,
        schema_version: 'videospec/1',
        status: 'spec_ready',
        series_id: acc.spec.concept.series?.slug ?? null,
        episode: acc.spec.concept.series?.episode ?? null,
        created_at: now,
        updated_at: now,
      };
      db.specs.unshift(rec);
      created.push(rec);
    }
    return { created, issues: validation.issues };
  };

  app.post('/api/ai/generate-specs', async (req, res) => {
    try {
      const db = loadDb();
      const { channelId, count = 2, async: runAsync = false } = req.body ?? {};
      const channel = db.channels.find((c) => c.id === channelId) ?? db.channels[0];
      const profile = db.profiles.find((p) => p.channel_id === channel.id)!;
      const history = db.specs.filter((s) => s.channel_id === channel.id);
      const melodies = db.melodies.filter((m) => !m.channel_id || m.channel_id === channel.id);
      const monthPrefix = new Date().toISOString().slice(0, 7);
      const currentMonthSpendUsd = db.ai_calls
        .filter((a) => a.channel_id === channel.id && a.created_at.startsWith(monthPrefix))
        .reduce((sum, a) => sum + a.cost_usd, 0);
      const remoteVideos = db.remote_videos.filter((v) => v.channel_id === channel.id);
      const aiConfig = normalizeAiConfig(db.ai_config);
      const clampedCount = Math.min(5, Math.max(1, Number(count) || 2));

      const execute = async () => {
        const generated = await generateSpecBatchWithGemini({
          channel,
          profile,
          melodies,
          history,
          remoteVideos,
          count: clampedCount,
          currentMonthSpendUsd,
          aiConfig,
        });

        const freshDb = loadDb();
        freshDb.ai_calls.unshift({
          id: `ai-${Date.now().toString(36)}`,
          channel_id: channel.id,
          purpose: 'specgen',
          model: generated.model,
          tokens_in: generated.tokensIn,
          tokens_out: generated.tokensOut,
          cost_usd: generated.costUsd,
          created_at: new Date().toISOString(),
        });
        const { created, issues } = ingestGeneratedSpecs(freshDb, channel.id, generated.specs);
        saveDb(freshDb);
        return { created, issues, cost_usd: generated.costUsd, model: generated.model };
      };

      if (runAsync) {
        assertActiveAiReady(aiConfig, currentMonthSpendUsd, profile.ai_budget_monthly_usd);
        const task = aiTasks.startTask(
          {
            kind: 'generate_specs',
            provider: aiConfig.provider,
            model: aiConfig.model,
            thinking_level: aiConfig.thinking_level,
          },
          execute
        );
        return res.status(202).json({
          async: true,
          taskId: task.id,
          status: task.status,
          provider: task.provider,
          model: task.model,
          thinking_level: task.thinking_level,
        });
      }

      const payload = await execute();
      res.json(payload);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'AI 生成失败' });
    }
  });

  app.post('/api/ai/next-episode', async (req, res) => {
    try {
      const db = loadDb();
      const { channelId, sourceVideoId, sourceTitle, sourceMetricsSummary = '', async: runAsync = false } = req.body ?? {};
      const channel = db.channels.find((c) => c.id === channelId) ?? db.channels[0];
      const profile = db.profiles.find((p) => p.channel_id === channel.id)!;
      const history = db.specs.filter((s) => s.channel_id === channel.id);
      const melodies = db.melodies.filter((m) => !m.channel_id || m.channel_id === channel.id);
      const monthPrefix = new Date().toISOString().slice(0, 7);
      const currentMonthSpendUsd = db.ai_calls
        .filter((a) => a.channel_id === channel.id && a.created_at.startsWith(monthPrefix))
        .reduce((sum, a) => sum + a.cost_usd, 0);

      const remoteVideos = db.remote_videos.filter((v) => v.channel_id === channel.id);
      const sourceVideo =
        (typeof sourceVideoId === 'string' && sourceVideoId
          ? remoteVideos.find((v) => v.id === sourceVideoId || v.yt_video_id === sourceVideoId)
          : undefined) ??
        (typeof sourceTitle === 'string' && sourceTitle
          ? remoteVideos.find((v) => v.title.toLowerCase() === sourceTitle.trim().toLowerCase())
          : undefined) ??
        null;
      const effectiveTitle = String(sourceTitle || sourceVideo?.title || 'Breakout Simulation');
      const sourceSpec =
        history.find(
          (s) => s.spec.publish.title.toLowerCase() === effectiveTitle.trim().toLowerCase()
        ) ?? null;
      const aiConfig = normalizeAiConfig(db.ai_config);

      const execute = async () => {
        const generated = await generateNextEpisodeSpecsWithGemini({
          channel,
          profile,
          melodies,
          history,
          remoteVideos,
          sourceTitle: effectiveTitle,
          sourceMetricsSummary: String(sourceMetricsSummary || ''),
          sourceVideo,
          sourceSpec,
          currentMonthSpendUsd,
          aiConfig,
        });

        const freshDb = loadDb();
        freshDb.ai_calls.unshift({
          id: `ai-next-${Date.now().toString(36)}`,
          channel_id: channel.id,
          purpose: 'next_episode',
          model: generated.model,
          tokens_in: generated.tokensIn,
          tokens_out: generated.tokensOut,
          cost_usd: generated.costUsd,
          created_at: new Date().toISOString(),
        });

        const { created, issues } = ingestGeneratedSpecs(freshDb, channel.id, generated.specs);
        if (created.length === 0) {
          saveDb(freshDb);
          const firstErr = issues.find((i) => i.level === 'error')?.message ?? '所有续集方案均未通过合规校验';
          throw new Error(`生成下一集校验未通过：${firstErr}`);
        }
        freshDb.audit_log.unshift({
          id: `aud-${Date.now().toString(36)}`,
          channel_id: channel.id,
          actor: 'operator@shorts-studio',
          action: 'next_episode_generated',
          entity: created[0]?.id ?? channel.id,
          payload: {
            source_title: effectiveTitle,
            created_count: created.length,
            series_slug: generated.seriesProfile.seriesSlug,
          },
          at: new Date().toISOString(),
        });
        saveDb(freshDb);
        return {
          created,
          issues,
          cost_usd: generated.costUsd,
          model: generated.model,
          series: generated.seriesProfile,
        };
      };

      if (runAsync) {
        assertActiveAiReady(aiConfig, currentMonthSpendUsd, profile.ai_budget_monthly_usd);
        const task = aiTasks.startTask(
          {
            kind: 'next_episode',
            provider: aiConfig.provider,
            model: aiConfig.model,
            thinking_level: aiConfig.thinking_level,
          },
          execute
        );
        return res.status(202).json({
          async: true,
          taskId: task.id,
          status: task.status,
          provider: task.provider,
          model: task.model,
          thinking_level: task.thinking_level,
        });
      }

      const payload = await execute();
      res.json(payload);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '生成下一集失败' });
    }
  });

  app.post('/api/analytics/expand-batch', async (req, res) => {
    try {
      const db = loadDb();
      const { channelId, count = 3, mode = 'local', async: runAsync = false } = req.body ?? {};
      const channel = db.channels.find((c) => c.id === channelId) ?? db.channels[0];
      const profile = db.profiles.find((p) => p.channel_id === channel.id)!;
      const history = db.specs.filter((s) => s.channel_id === channel.id);
      const melodies = db.melodies.filter((m) => !m.channel_id || m.channel_id === channel.id);
      const remoteVideos = db.remote_videos.filter((v) => v.channel_id === channel.id);
      const effectiveMode: 'local' | 'ai' = mode === 'ai' ? 'ai' : 'local';
      const clampedCount = Math.min(6, Math.max(1, Number(count) || 3));

      const monthPrefix = new Date().toISOString().slice(0, 7);
      const currentMonthSpendUsd = db.ai_calls
        .filter((a) => a.channel_id === channel.id && a.created_at.startsWith(monthPrefix))
        .reduce((sum, a) => sum + a.cost_usd, 0);
      const aiConfig = normalizeAiConfig(db.ai_config);

      const execute = async () => {
        const generated = await generateDataDrivenExpansionSpecs({
          channel,
          profile,
          melodies,
          history,
          remoteVideos,
          count: clampedCount,
          mode: effectiveMode,
          currentMonthSpendUsd,
          aiConfig,
        });

        const freshDb = loadDb();
        if (effectiveMode === 'ai') {
          freshDb.ai_calls.unshift({
            id: `ai-exp-${Date.now().toString(36)}`,
            channel_id: channel.id,
            purpose: 'data_expand',
            model: generated.model,
            tokens_in: generated.tokensIn,
            tokens_out: generated.tokensOut,
            cost_usd: generated.costUsd,
            created_at: new Date().toISOString(),
          });
        }

        const { created, issues } = ingestGeneratedSpecs(freshDb, channel.id, generated.specs);
        if (created.length === 0) {
          saveDb(freshDb);
          const firstErr = issues.find((i) => i.level === 'error')?.message ?? '扩写生成的规格均未通过合规校验';
          throw new Error(`数据扩散未生成有效规格：${firstErr}`);
        }

        freshDb.audit_log.unshift({
          id: `aud-${Date.now().toString(36)}`,
          channel_id: channel.id,
          actor: effectiveMode === 'ai' ? 'ai-expander' : 'local-bandit-expander',
          action: 'analytics_expand_batch',
          entity: created[0]?.id ?? channel.id,
          payload: {
            mode: effectiveMode,
            created_count: created.length,
            top_winner: generated.basis.topWinners[0]?.title ?? '',
          },
          at: new Date().toISOString(),
        });

        saveDb(freshDb);
        return {
          created,
          issues,
          mode: effectiveMode,
          basis: generated.basis,
          cost_usd: generated.costUsd,
          model: generated.model,
        };
      };

      if (runAsync && effectiveMode === 'ai') {
        assertActiveAiReady(aiConfig, currentMonthSpendUsd, profile.ai_budget_monthly_usd);
        const task = aiTasks.startTask(
          {
            kind: 'analytics_expand_ai',
            provider: aiConfig.provider,
            model: aiConfig.model,
            thinking_level: aiConfig.thinking_level,
          },
          execute
        );
        return res.status(202).json({
          async: true,
          taskId: task.id,
          status: task.status,
          provider: task.provider,
          model: task.model,
          thinking_level: task.thinking_level,
        });
      }

      const payload = await execute();
      res.json(payload);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '数据扩散创作失败' });
    }
  });

  app.post('/api/ai/suggest-ideas', async (req, res) => {
    try {
      const db = loadDb();
      const { channelId, async: runAsync = false } = req.body ?? {};
      const channel = db.channels.find((c) => c.id === channelId) ?? db.channels[0];
      const profile = db.profiles.find((p) => p.channel_id === channel.id)!;
      const melodies = db.melodies.filter((m) => !m.channel_id || m.channel_id === channel.id);
      const referenceVideos = db.reference_videos.filter((rv) => rv.channel_id === channel.id);
      const trends = db.trend_signals.filter((t) => t.channel_id === channel.id);
      const remoteVideos = db.remote_videos.filter((v) => v.channel_id === channel.id);
      const monthPrefix = new Date().toISOString().slice(0, 7);
      const currentMonthSpendUsd = db.ai_calls
        .filter((a) => a.channel_id === channel.id && a.created_at.startsWith(monthPrefix))
        .reduce((sum, a) => sum + a.cost_usd, 0);
      const aiConfig = normalizeAiConfig(db.ai_config);

      const execute = async () => {
        const generated = await suggestIdeaBatchWithGemini({
          channel,
          profile,
          melodies,
          referenceVideos,
          trends,
          remoteVideos,
          currentMonthSpendUsd,
          aiConfig,
        });

        const freshDb = loadDb();
        freshDb.ai_calls.unshift({
          id: `ai-idea-${Date.now().toString(36)}`,
          channel_id: channel.id,
          purpose: 'specgen',
          model: generated.model,
          tokens_in: generated.tokensIn,
          tokens_out: generated.tokensOut,
          cost_usd: generated.costUsd,
          created_at: new Date().toISOString(),
        });

        const now = new Date().toISOString();
        const batchId = `ai-ideas-${now.slice(0, 10)}`;
        for (const item of generated.items) {
          freshDb.ideas.unshift({
            id: `idea-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            channel_id: channel.id,
            batch_id: batchId,
            idea: item,
            status: 'pending',
            spec_id: null,
            created_at: now,
          });
        }
        saveDb(freshDb);
        return { addedCount: generated.items.length, cost_usd: generated.costUsd, model: generated.model };
      };

      if (runAsync) {
        assertActiveAiReady(aiConfig, currentMonthSpendUsd, profile.ai_budget_monthly_usd);
        const task = aiTasks.startTask(
          {
            kind: 'suggest_ideas',
            provider: aiConfig.provider,
            model: aiConfig.model,
            thinking_level: aiConfig.thinking_level,
          },
          execute
        );
        return res.status(202).json({
          async: true,
          taskId: task.id,
          status: task.status,
          provider: task.provider,
          model: task.model,
          thinking_level: task.thinking_level,
        });
      }

      const payload = await execute();
      res.json(payload);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '生成趋势选题失败' });
    }
  });

  app.post('/api/ai/rewrite-metadata', async (req, res) => {
    try {
      const db = loadDb();
      const { channelId, items, promptOverride, applyToSpecs = false, async: runAsync = false } = req.body ?? {};
      const channel = db.channels.find((c) => c.id === channelId) ?? db.channels[0];
      const profile = db.profiles.find((p) => p.channel_id === channel.id)!;
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: '请至少提供 1 条待改写文案条目' });
      }
      if (items.length > 30) {
        return res.status(400).json({ error: '单次批量改写上限 30 条，请分批提交以控制费用与稳定性' });
      }

      const monthPrefix = new Date().toISOString().slice(0, 7);
      const currentMonthSpendUsd = db.ai_calls
        .filter((a) => a.channel_id === channel.id && a.created_at.startsWith(monthPrefix))
        .reduce((sum, a) => sum + a.cost_usd, 0);

      const recentTitles = [
        ...db.specs.filter((s) => s.channel_id === channel.id).map((s) => s.spec.publish.title),
        ...db.remote_videos.filter((v) => v.channel_id === channel.id && !v.is_legacy).map((v) => v.title),
      ].slice(0, 40);
      const aiConfig = normalizeAiConfig(db.ai_config);
      const normalizedItems = items.map((it: Record<string, unknown>, idx: number) => ({
        id: String(it.id ?? `item-${idx}`),
        engine: String(it.engine ?? 'hop'),
        category: String(it.category ?? 'music'),
        title: String(it.title ?? ''),
        hookLine: String(it.hookLine ?? it.hook ?? ''),
        description: String(it.description ?? ''),
        tags: Array.isArray(it.tags) ? it.tags.map(String) : [],
        params: it.params,
      }));

      const execute = async () => {
        const result = await rewriteMetadataBatchWithAi({
          channel,
          profile,
          items: normalizedItems,
          recentTitles,
          currentMonthSpendUsd,
          aiConfig,
          promptOverride: typeof promptOverride === 'string' ? promptOverride : undefined,
        });

        const freshDb = loadDb();
        freshDb.ai_calls.unshift({
          id: `ai-meta-${Date.now().toString(36)}`,
          channel_id: channel.id,
          purpose: 'metadata_rewrite',
          model: result.model,
          tokens_in: result.tokensIn,
          tokens_out: result.tokensOut,
          cost_usd: result.costUsd,
          created_at: new Date().toISOString(),
        });

        if (applyToSpecs) {
          const now = new Date().toISOString();
          for (const rewritten of result.items) {
            const specRec = freshDb.specs.find((s) => s.id === rewritten.id && s.channel_id === channel.id);
            if (!specRec) continue;
            specRec.spec.publish.title = rewritten.title;
            specRec.spec.publish.description = rewritten.description;
            specRec.spec.publish.tags = rewritten.tags;
            specRec.spec.concept.working_title = rewritten.title;
            specRec.spec.concept.hook_line = rewritten.hookLine;
            specRec.updated_at = now;
            const hookEvt = specRec.spec.timeline.find((t) => t.type === 'text' && t.role === 'hook');
            if (hookEvt && hookEvt.type === 'text') hookEvt.text = rewritten.hookLine;
            for (const r of freshDb.renders) {
              if (r.spec_id === specRec.id && r.workbench_meta) {
                r.workbench_meta.hook = rewritten.hookLine;
              }
            }
            for (const v of freshDb.videos) {
              if (v.spec_id === specRec.id && v.state !== 'published') {
                v.title = rewritten.title;
                v.description = rewritten.description;
              }
            }
          }
        }

        saveDb(freshDb);
        return {
          items: result.items,
          model: result.model,
          tokens_in: result.tokensIn,
          tokens_out: result.tokensOut,
          cost_usd: result.costUsd,
        };
      };

      if (runAsync) {
        assertActiveAiReady(aiConfig, currentMonthSpendUsd, profile.ai_budget_monthly_usd);
        const task = aiTasks.startTask(
          {
            kind: 'rewrite_metadata',
            provider: aiConfig.provider,
            model: aiConfig.model,
            thinking_level: aiConfig.thinking_level,
          },
          execute
        );
        return res.status(202).json({
          async: true,
          taskId: task.id,
          status: task.status,
          provider: task.provider,
          model: task.model,
          thinking_level: task.thinking_level,
        });
      }

      const payload = await execute();
      res.json(payload);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'AI 改写文案失败' });
    }
  });

  app.patch('/api/specs/:id/metadata', (req, res) => {
    try {
      const db = loadDb();
      const specRec = db.specs.find((s) => s.id === req.params.id);
      if (!specRec) return res.status(404).json({ error: 'Spec not found' });
      const profile = db.profiles.find((p) => p.channel_id === specRec.channel_id);

      const { title, hookLine, description, tags, sanitize = false } = req.body ?? {};
      const nextTags = Array.isArray(tags)
        ? tags.map(String).filter(Boolean)
        : typeof tags === 'string'
          ? tags
              .split(/[,，\n]/)
              .map((t) => t.trim())
              .filter(Boolean)
          : specRec.spec.publish.tags;

      const draft = {
        title: typeof title === 'string' && title.trim() ? title.trim() : specRec.spec.publish.title,
        hookLine: typeof hookLine === 'string' && hookLine.trim() ? hookLine.trim() : specRec.spec.concept.hook_line,
        description:
          typeof description === 'string' && description.trim()
            ? description.trim()
            : specRec.spec.publish.description,
        tags: nextTags,
      };

      const finalMeta = sanitize
        ? sanitizeMetadataCandidate({ ...draft, forbiddenTopics: profile?.brand.forbidden_topics })
        : draft;

      const recentTitles = db.specs
        .filter((s) => s.channel_id === specRec.channel_id && s.id !== specRec.id)
        .map((s) => s.spec.publish.title)
        .slice(0, 40);

      const audit = auditPublishMetadata({
        ...finalMeta,
        recentTitles,
        forbiddenTopics: profile?.brand.forbidden_topics,
      });

      const ytClean = sanitizeYoutubeSnippet({
        title: finalMeta.title,
        description: finalMeta.description,
        tags: finalMeta.tags,
      });

      specRec.spec.publish.title = ytClean.title;
      specRec.spec.publish.description = ytClean.description;
      specRec.spec.publish.tags = ytClean.tags;
      specRec.spec.concept.working_title = specRec.spec.publish.title;
      specRec.spec.concept.hook_line = finalMeta.hookLine.slice(0, 80);
      specRec.updated_at = new Date().toISOString();

      const hookEvt = specRec.spec.timeline.find((t) => t.type === 'text' && t.role === 'hook');
      if (hookEvt && hookEvt.type === 'text') {
        hookEvt.text = specRec.spec.concept.hook_line;
      }
      for (const r of db.renders) {
        if (r.spec_id === specRec.id && r.workbench_meta) {
          r.workbench_meta.hook = specRec.spec.concept.hook_line;
        }
      }
      for (const v of db.videos) {
        if (v.spec_id === specRec.id && v.state !== 'published') {
          v.title = specRec.spec.publish.title;
          v.description = specRec.spec.publish.description;
        }
      }

      saveDb(db);
      res.json({ spec: specRec, audit });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '更新文案失败' });
    }
  });

  app.patch('/api/specs/:id/creative', (req, res) => {
    try {
      const db = loadDb();
      const result = updateSpecCreative(db, req.params.id, req.body ?? {});
      if (result.invalidatedRenderIds.length > 0) {
        const dirs = resolveMediaDirectories(db.storage_config);
        const legacyDir = path.resolve(process.cwd(), 'data', 'tmp-renders');
        for (const rid of new Set(result.invalidatedRenderIds)) {
          const candidates = [
            path.join(dirs.rendersDir, `${rid}.mp4`),
            path.join(dirs.rendersDir, `${rid}.webm`),
            path.join(dirs.rendersDir, `${rid}.qa.json`),
            path.join(dirs.cacheDir, `${rid}.mp4`),
            path.join(dirs.cacheDir, `${rid}.json`),
            path.join(legacyDir, `${rid}.mp4`),
          ];
          for (const f of candidates) {
            try {
              if (fs.existsSync(f)) fs.unlinkSync(f);
            } catch {
              // ignore cleanup errors
            }
          }
        }
      }
      saveDb(db);
      res.json(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '更新音画配置失败';
      res.status(msg === 'Spec not found' ? 404 : 400).json({ error: msg });
    }
  });

  app.post('/api/specs/:id/reopen', (req, res) => {
    try {
      const db = loadDb();
      const result = reopenRejectedSpec(db, req.params.id);
      saveDb(db);
      res.json(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '恢复审核失败';
      res.status(msg === 'Spec not found' ? 404 : 400).json({ error: msg });
    }
  });

  // ---------------------------------------------------------------------------
  // Render, Visual QA, MP4 Export
  // ---------------------------------------------------------------------------
  app.post('/api/specs/:id/render', (req, res) => {
    try {
      const db = loadDb();
      const render = executeRenderForSpec(db, req.params.id, 'local-deterministic-worker');
      saveDb(db);
      res.json({ render });
    } catch (err: unknown) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Render failed' });
    }
  });

  app.post('/api/renders/:id/retry', (req, res) => {
    try {
      const db = loadDb();
      const existing = db.renders.find((r) => r.id === req.params.id);
      if (!existing) return res.status(404).json({ error: 'Render not found' });
      const render = executeRenderForSpec(db, existing.spec_id, 'local-deterministic-worker-retry');
      saveDb(db);
      res.json({ render });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Retry failed' });
    }
  });

  app.post('/api/renders/:id/visual-qa', async (req, res) => {
    try {
      const db = loadDb();
      const render = db.renders.find((r) => r.id === req.params.id);
      if (!render) return res.status(404).json({ error: 'Render not found' });
      const specRec = db.specs.find((s) => s.id === render.spec_id);
      const profile = db.profiles.find((p) => p.channel_id === render.channel_id);
      if (!specRec || !profile) return res.status(404).json({ error: 'Spec or profile not found' });

      const monthPrefix = new Date().toISOString().slice(0, 7);
      const spend = db.ai_calls
        .filter((a) => a.channel_id === render.channel_id && a.created_at.startsWith(monthPrefix))
        .reduce((sum, a) => sum + a.cost_usd, 0);

      const qa = await runVisualQaWithGemini({
        profile,
        spec: specRec.spec,
        render,
        currentMonthSpendUsd: spend,
        aiConfig: db.ai_config,
      });

      render.visual_qa = qa.result;
      db.ai_calls.unshift({
        id: `ai-vqa-${Date.now().toString(36)}`,
        channel_id: render.channel_id,
        purpose: 'qa_vision',
        model: qa.result.model,
        tokens_in: qa.tokensIn,
        tokens_out: qa.tokensOut,
        cost_usd: qa.costUsd,
        created_at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({ visual_qa: qa.result });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '视觉抽检失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Video Workbench Bridge: Batch Enqueue & Browser-Rendered MP4 Upload
  // ---------------------------------------------------------------------------
  app.post('/api/workbench/enqueue', (req, res) => {
    try {
      const db = loadDb();
      const { channelId, items, autoSchedule = true } = req.body ?? {};
      const targetChannelId = typeof channelId === 'string' && channelId ? channelId : db.channels[0]?.id;
      if (!targetChannelId) {
        return res.status(400).json({ error: '缺少目标频道' });
      }
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: '请至少选择 1 条工坊视频入库' });
      }
      const result = enqueueWorkbenchItems(db, targetChannelId, items, { autoSchedule: Boolean(autoSchedule) });
      saveDb(db);
      res.json({ ok: true, ...result });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '工坊视频入库失败' });
    }
  });

  app.post('/api/workbench/link', (req, res) => {
    try {
      const db = loadDb();
      const { channelId, baseId, published = true, ytVideoId, remoteTitle, note } = req.body ?? {};
      const targetChannelId = typeof channelId === 'string' && channelId ? channelId : db.channels[0]?.id;
      if (!targetChannelId || !db.channels.some((c) => c.id === targetChannelId)) {
        return res.status(400).json({ error: '目标频道不存在' });
      }
      if (typeof baseId !== 'string' || !baseId.trim()) {
        return res.status(400).json({ error: '缺少配方 ID (baseId)' });
      }
      const links = setWorkbenchPublishedLink(db, {
        channelId: targetChannelId,
        baseId,
        published: Boolean(published),
        ytVideoId: typeof ytVideoId === 'string' ? ytVideoId : undefined,
        remoteTitle: typeof remoteTitle === 'string' ? remoteTitle : undefined,
        note: typeof note === 'string' ? note : undefined,
      });
      saveDb(db);
      res.json({ ok: true, workbench_links: links });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '更新工坊发布状态失败' });
    }
  });

  app.post(
    '/api/renders/:id/upload-media',
    express.raw({ type: ['video/mp4', 'video/webm', 'application/octet-stream'], limit: '150mb' }),
    async (req, res) => {
      try {
        const db = loadDb();
        const render = db.renders.find((r) => r.id === req.params.id);
        if (!render) return res.status(404).json({ error: 'Render not found' });
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ error: '上传的视频二进制内容为空' });
        }
        const ct = String(req.header('content-type') ?? '').toLowerCase();
        const ext: 'mp4' | 'webm' = req.query.ext === 'webm' || ct.includes('webm') ? 'webm' : 'mp4';
        const dirs = resolveMediaDirectories(db.storage_config);
        const mediaPath = path.join(dirs.rendersDir, `${render.id}.${ext}`);

        const chunkParams = parseChunkUploadParams(req.query as Record<string, unknown>);
        let totalBytes = req.body.length;
        if (chunkParams) {
          const chunkResult = writeOrAssembleChunk({
            cacheDir: dirs.cacheDir,
            upload: chunkParams,
            chunkBuffer: req.body,
            targetPath: mediaPath,
          });
          if (!chunkResult.done) {
            return res.json({
              ok: true,
              chunked: true,
              received: chunkResult.received,
              totalChunks: chunkResult.totalChunks,
            });
          }
          totalBytes = chunkResult.bytes;
        } else {
          fs.writeFileSync(mediaPath, req.body);
        }

        let remoteUrl: string | null = render.remote_url ?? null;
        if (db.storage_config.driver !== 'local') {
          try {
            const uploaded = await uploadArtifactToStorage({
              cfg: db.storage_config,
              localFilePath: mediaPath,
              category: 'renders',
              fileName: `${render.id}.${ext}`,
            });
            remoteUrl = uploaded.remoteUrl;
          } catch {
            // Keep local file usable even if cloud sync fails
          }
        }

        render.media_ready = true;
        render.media_ext = ext;
        render.media_bytes = totalBytes;
        render.media_uploaded_at = new Date().toISOString();
        if (remoteUrl) render.remote_url = remoteUrl;

        db.audit_log.unshift({
          id: `aud-${Date.now().toString(36)}`,
          channel_id: render.channel_id,
          actor: 'browser-workbench',
          action: 'render_media_uploaded',
          entity: render.id,
          payload: { ext, bytes: totalBytes, remote_url: remoteUrl },
          at: render.media_uploaded_at,
        });
        saveDb(db);
        res.json({
          ok: true,
          renderId: render.id,
          ext,
          bytes: totalBytes,
          remoteUrl,
          storagePath: path.relative(process.cwd(), mediaPath),
          storageDriver: db.storage_config.driver,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '上传成片失败';
        const status = /分片/.test(msg) ? 400 : 500;
        res.status(status).json({ error: msg });
      }
    }
  );

  app.get('/api/renders/:id/mp4', async (req, res) => {
    try {
      const db = loadDb();
      const render = db.renders.find((r) => r.id === req.params.id);
      if (!render) return res.status(404).json({ error: 'Render not found' });
      const specRec = db.specs.find((s) => s.id === render.spec_id);
      if (!specRec) return res.status(404).json({ error: 'Spec not found' });

      const { mp4File, ext, remoteUrl, qa } = await ensureRenderedMp4(
        render.id,
        specRec.spec,
        db.melodies,
        db.storage_config,
        render
      );
      // T14：把自动 QA 结果合并进 RenderRecord（与 sim 侧的 qa_checks 并存）
      mergeAutoQa(render, qa);
      if (remoteUrl && !render.remote_url) {
        render.remote_url = remoteUrl;
      }
      if (qa || (remoteUrl && !render.remote_url)) {
        saveDb(db);
      }
      if (!fs.existsSync(mp4File) && render.remote_url) {
        return res.redirect(render.remote_url);
      }
      if (req.query.inline === '1') {
        return res.sendFile(mp4File, {
          headers: {
            'Content-Type': ext === 'webm' ? 'video/webm' : 'video/mp4',
            'Cache-Control': 'no-store, must-revalidate',
          },
        });
      }
      res.download(mp4File, `${specRec.spec.spec_key}.${ext}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'MP4 导出失败';
      res.status(msg.includes('浏览器端渲染') || msg.includes('缺少 numpy') ? 409 : 500).json({ error: msg });
    }
  });

  // ---------------------------------------------------------------------------
  // Long-Form YPP Compilation Builder (16:9 native chapters + stream-safe stitch)
  // ---------------------------------------------------------------------------
  const formatTimecode = (sec: number) => {
    const whole = Math.max(0, Math.floor(sec));
    const hrs = Math.floor(whole / 3600);
    const mins = Math.floor((whole % 3600) / 60);
    const secs = whole % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  async function probeMediaFile(filePath: string): Promise<ProbedMediaInfo> {
    const emptyProbe: ProbedMediaInfo = {
      durationSec: 0,
      audioDurationSec: 0,
      hasVideo: false,
      hasAudio: false,
      videoPackets: null,
      audioPackets: null,
      width: 0,
      height: 0,
    };
    try {
      const { stdout } = await execFileAsync(
        'ffprobe',
        [
          '-v',
          'error',
          '-show_entries',
          'format=duration:stream=codec_type,width,height,duration,r_frame_rate,avg_frame_rate,nb_frames',
          '-of',
          'json',
          filePath,
        ],
        { timeout: 15_000 }
      );
      const base = parseFfprobeOutput(stdout);
      const needsPacketScan =
        base.durationSec <= 0 ||
        base.videoPackets === null ||
        (base.hasAudio && base.audioPackets === null);

      if (!needsPacketScan) {
        return base;
      }

      // Count actual video/audio packets to catch headerless WebM or empty-packet streams
      const { stdout: pktStdout } = await execFileAsync(
        'ffprobe',
        [
          '-v',
          'error',
          '-count_packets',
          '-show_entries',
          'format=duration:stream=codec_type,width,height,duration,r_frame_rate,avg_frame_rate,nb_read_packets',
          '-of',
          'json',
          filePath,
        ],
        { timeout: 25_000 }
      );
      const pktParsed = parseFfprobeOutput(pktStdout);
      return {
        durationSec: base.durationSec > 0 ? base.durationSec : pktParsed.durationSec,
        audioDurationSec: pktParsed.audioDurationSec || base.audioDurationSec,
        hasVideo: pktParsed.hasVideo,
        hasAudio: pktParsed.hasAudio,
        videoPackets: pktParsed.videoPackets,
        audioPackets: pktParsed.audioPackets,
        width: base.width || pktParsed.width,
        height: base.height || pktParsed.height,
      };
    } catch {
      return emptyProbe;
    }
  }

  async function verifyEncodedOutput(filePath: string): Promise<boolean> {
    try {
      const stat = fs.statSync(filePath);
      if (stat.size < 1024) return false;
      const probed = await probeMediaFile(filePath);
      return probed.hasVideo && probed.hasAudio;
    } catch {
      return false;
    }
  }

  async function runFfmpegEncode(
    inputPaths: string[],
    filterComplex: string,
    videoMap: string,
    audioMap: string,
    outPath: string,
    format: 'mpegts' | 'mp4'
  ): Promise<void> {
    const args: string[] = ['-y'];
    for (const p of inputPaths) {
      args.push('-i', p);
    }
    args.push(
      '-filter_complex',
      filterComplex,
      '-map',
      videoMap,
      '-map',
      audioMap,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-vsync',
      'cfr',
      '-r',
      '30',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '44100',
      '-ac',
      '2'
    );
    if (format === 'mpegts') {
      args.push('-f', 'mpegts', outPath);
    } else {
      args.push('-movflags', '+faststart', outPath);
    }
    await execFileAsync('ffmpeg', args, { timeout: 240_000, maxBuffer: 16 * 1024 * 1024 });
  }

  async function renderChunkWithFallback(params: {
    chunk: ReturnType<typeof planCompilationStitch>['chunks'][number];
    width: number;
    height: number;
    aspect: '16:9' | '9:16';
    outPath: string;
    format: 'mpegts' | 'mp4';
    workDir: string;
    chunkLabel: string;
  }): Promise<void> {
    const { chunk, width, height, aspect, outPath, format, workDir, chunkLabel } = params;
    const inputPaths = chunk.inputs.map((inp) => inp.path);

    // Attempt 1: Primary filtergraph (xfade + acrossfade when chunk.fadeSec > 0)
    const primary = buildChunkFilterComplex(chunk, { width, height, aspect });
    let primaryErr: unknown = null;
    try {
      await runFfmpegEncode(inputPaths, primary.filterComplex, primary.videoMap, primary.audioMap, outPath, format);
      if (await verifyEncodedOutput(outPath)) return;
      primaryErr = new Error('输出片段缺少有效的视频或音频流');
    } catch (err) {
      primaryErr = err;
    }

    // Attempt 2: Retry with stream-safe concat=n=K:v=1:a=1 (avoids xfade/acrossfade stalls on quirky inputs)
    if (chunk.fadeSec > 0 && chunk.inputs.length >= 2) {
      try {
        const concatBuilt = buildChunkFilterComplex(chunk, { width, height, aspect, forceConcat: true });
        await runFfmpegEncode(
          inputPaths,
          concatBuilt.filterComplex,
          concatBuilt.videoMap,
          concatBuilt.audioMap,
          outPath,
          format
        );
        if (await verifyEncodedOutput(outPath)) return;
      } catch {
        // Fall through to per-clip normalization
      }
    }

    // Attempt 3: Pre-normalize every clip in this chunk individually (with silence fallback if audio fails), then concat copy
    const normPaths: string[] = [];
    try {
      for (let i = 0; i < chunk.inputs.length; i++) {
        const inp = chunk.inputs[i];
        const normPath = path.join(workDir, `norm-c${chunk.index}-i${i}.ts`);
        const normPrimary = buildClipNormalizeFilterComplex(inp, { width, height, aspect });
        let ok = false;
        try {
          await runFfmpegEncode([inp.path], normPrimary.filterComplex, normPrimary.videoMap, normPrimary.audioMap, normPath, 'mpegts');
          ok = await verifyEncodedOutput(normPath);
        } catch {
          ok = false;
        }
        if (!ok) {
          const normSilent = buildClipNormalizeFilterComplex(inp, { width, height, aspect, forceSilence: true });
          await runFfmpegEncode([inp.path], normSilent.filterComplex, normSilent.videoMap, normSilent.audioMap, normPath, 'mpegts');
          if (!(await verifyEncodedOutput(normPath))) {
            throw new Error(`第 ${i + 1} 段输入视频无法解码出有效画面`);
          }
        }
        normPaths.push(normPath);
      }

      const normListPath = path.join(workDir, `norm-list-c${chunk.index}.txt`);
      fs.writeFileSync(
        normListPath,
        normPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
        'utf8'
      );
      const copyArgs = ['-y', '-f', 'concat', '-safe', '0', '-i', normListPath, '-c', 'copy'];
      if (format === 'mp4') {
        copyArgs.push('-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', outPath);
      } else {
        copyArgs.push('-f', 'mpegts', outPath);
      }
      await execFileAsync('ffmpeg', copyArgs, { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
      if (await verifyEncodedOutput(outPath)) return;
      throw primaryErr ?? new Error('合并后的片段为空');
    } catch (fallbackErr: unknown) {
      throw new Error(formatSubprocessError(primaryErr ?? fallbackErr, chunkLabel, 'ffmpeg'));
    }
  }

  async function stitchNormalizedCompilation(params: {
    inputs: StitchInputMeta[];
    outMp4Path: string;
    aspect: '16:9' | '9:16';
    resolution?: '720' | '1080';
    fadeSec?: number;
    tempDir?: string;
    setPhase?: (phase: string) => void;
  }): Promise<{ estimatedTotalSec: number }> {
    const targetRes = params.resolution === '1080' ? '1080' : '720';
    const plan = planCompilationStitch(params.inputs, {
      aspect: params.aspect,
      resolution: targetRes,
      fadeSec: params.fadeSec,
      maxChunkInputs: 5,
    });

    const workDirBase = params.tempDir || path.dirname(params.outMp4Path);
    const workDir = path.join(workDirBase, `stitch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
    fs.mkdirSync(workDir, { recursive: true });
    const tsPaths: string[] = [];

    try {
      if (plan.chunks.length === 1) {
        await renderChunkWithFallback({
          chunk: plan.chunks[0],
          width: plan.width,
          height: plan.height,
          aspect: params.aspect,
          outPath: params.outMp4Path,
          format: 'mp4',
          workDir,
          chunkLabel: 'ffmpeg 拼接 16:9 成片失败',
        });
        return { estimatedTotalSec: plan.estimatedTotalSec };
      }

      for (let idx = 0; idx < plan.chunks.length; idx++) {
        const chunk = plan.chunks[idx];
        params.setPhase?.(
          `正在用 ffmpeg 拼接第 ${idx + 1}/${plan.chunks.length} 组片段（${chunk.inputs.length} 段 · ${plan.width}×${plan.height}）…`
        );
        const tsPath = path.join(workDir, `chunk-${idx}.ts`);
        await renderChunkWithFallback({
          chunk,
          width: plan.width,
          height: plan.height,
          aspect: params.aspect,
          outPath: tsPath,
          format: 'mpegts',
          workDir,
          chunkLabel: `第 ${idx + 1}/${plan.chunks.length} 组片段拼接失败`,
        });
        tsPaths.push(tsPath);
      }

      params.setPhase?.(`正在无损合并 ${tsPaths.length} 组分段并生成 16:9 完整 MP4…`);
      const listPath = path.join(workDir, 'concat-list.txt');
      fs.writeFileSync(
        listPath,
        tsPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
        'utf8'
      );
      try {
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-f',
            'concat',
            '-safe',
            '0',
            '-i',
            listPath,
            '-c',
            'copy',
            '-bsf:a',
            'aac_adtstoasc',
            '-movflags',
            '+faststart',
            params.outMp4Path,
          ],
          { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }
        );
      } catch (err: unknown) {
        throw new Error(formatSubprocessError(err, '合并分段 MP4 失败', 'ffmpeg'));
      }
      return { estimatedTotalSec: plan.estimatedTotalSec };
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // best-effort temp dir cleanup
      }
    }
  }

  app.post(
    '/api/compilations/chapters',
    express.raw({ type: ['video/mp4', 'video/webm', 'application/octet-stream'], limit: '150mb' }),
    async (req, res) => {
      try {
        const db = loadDb();
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ error: '章节视频二进制内容为空' });
        }
        const ct = String(req.header('content-type') ?? '').toLowerCase();
        const ext: 'mp4' | 'webm' = req.query.ext === 'webm' || ct.includes('webm') ? 'webm' : 'mp4';
        const dirs = resolveMediaDirectories(db.storage_config);
        const fileName = `comp-ch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
        const filePath = path.join(dirs.cacheDir, fileName);

        const chunkParams = parseChunkUploadParams(req.query as Record<string, unknown>);
        let totalBytes = req.body.length;
        if (chunkParams) {
          const chunkResult = writeOrAssembleChunk({
            cacheDir: dirs.cacheDir,
            upload: chunkParams,
            chunkBuffer: req.body,
            targetPath: filePath,
          });
          if (!chunkResult.done) {
            return res.json({
              ok: true,
              chunked: true,
              received: chunkResult.received,
              totalChunks: chunkResult.totalChunks,
            });
          }
          totalBytes = chunkResult.bytes;
        } else {
          fs.writeFileSync(filePath, req.body);
        }

        const probed = await probeMediaFile(filePath);
        if (!probed.hasVideo) {
          try {
            fs.unlinkSync(filePath);
          } catch {
            // ignore
          }
          return res.status(400).json({
            error: '上传的章节切片缺少有效视频画面（可能触发了浏览器实时录制异常），请刷新后改用最新版 Chrome/Edge 重试。',
          });
        }

        res.json({
          ok: true,
          fileName,
          ext,
          bytes: totalBytes,
          durationSec: probed.durationSec > 0 ? Number(probed.durationSec.toFixed(2)) : null,
          hasVideo: probed.hasVideo,
          hasAudio: probed.hasAudio,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '上传章节片段失败';
        const status = /分片/.test(msg) ? 400 : 500;
        res.status(status).json({ error: msg });
      }
    }
  );

  app.post('/api/compilations/build-from-chapters', async (req, res) => {
    try {
      const db = loadDb();
      const {
        channelId,
        title,
        description: customDescription,
        tags: customTags,
        formatId,
        thumbnailDataUrl,
        noCrossfade = false,
        chapters: rawChapters,
        resolution = '720',
        async: useAsync = false,
      } = (req.body ?? {}) as {
        channelId?: string;
        title?: string;
        description?: string;
        tags?: string[];
        formatId?: string;
        thumbnailDataUrl?: string;
        noCrossfade?: boolean;
        resolution?: '720' | '1080';
        async?: boolean;
        chapters?: Array<{
          fileName: string;
          title: string;
          spec_id?: string;
          duration_sec?: number;
          kind?: 'intro' | 'bumper' | 'chapter' | 'outro';
          chapter_index?: number;
        }>;
      };

      if (!channelId || !Array.isArray(rawChapters) || rawChapters.length < 2) {
        return res.status(400).json({ error: '原生合集至少需要 2 个已渲染章节' });
      }

      const dirs = resolveMediaDirectories(db.storage_config);
      for (const ch of rawChapters) {
        const safeName = String(ch.fileName ?? '').trim();
        if (!/^[a-zA-Z0-9_-]+\.(mp4|webm)$/.test(safeName)) {
          return res.status(400).json({ error: `非法章节文件名: ${safeName}` });
        }
        const fullPath = path.join(dirs.cacheDir, safeName);
        if (!fs.existsSync(fullPath)) {
          return res.status(404).json({ error: `章节临时文件不存在: ${safeName}` });
        }
      }

      const runBuildFromChapters = async (setPhase: (phase: string) => void) => {
        const curDb = loadDb();
        const curDirs = resolveMediaDirectories(curDb.storage_config);
        const inputs: StitchInputMeta[] = [];
        const rawMeta: Array<{ ch: (typeof rawChapters)[number]; safeName: string; dur: number }> = [];

        setPhase(`正在校验 ${rawChapters.length} 个 16:9 片段切片…`);
        for (const ch of rawChapters) {
          const safeName = String(ch.fileName ?? '').trim();
          const fullPath = path.join(curDirs.cacheDir, safeName);
          if (!fs.existsSync(fullPath)) {
            throw new Error(`章节临时文件不存在: ${safeName}`);
          }
          const probed = await probeMediaFile(fullPath);
          if (!probed.hasVideo) {
            throw new Error(`片段「${String(ch.title || safeName).slice(0, 40)}」缺少有效视频画面，请重新渲染该节目。`);
          }
          const dur =
            probed.durationSec > 0
              ? probed.durationSec
              : Math.max(1.8, Math.min(180, Number(ch.duration_sec ?? 24)));
          inputs.push({
            path: fullPath,
            durationSec: dur,
            hasAudio: probed.hasAudio,
            width: probed.width,
            height: probed.height,
            kind: ch.kind ?? 'chapter',
          });
          rawMeta.push({ ch, safeName, dur });
        }

        const fadeSec = noCrossfade ? 0 : computeCompilationFadeSec(inputs);
        const stitchPlan = planCompilationStitch(inputs, {
          aspect: '16:9',
          resolution: resolution === '1080' ? '1080' : '720',
          fadeSec,
          maxChunkInputs: 5,
        });
        const chapters: CompilationChapter[] = [];
        const seenChapterNums = new Set<number>();
        rawMeta.forEach(({ ch, safeName, dur }, idx) => {
          const segKind = ch.kind ?? 'chapter';
          const startSec = stitchPlan.inputStartOffsetsSec[idx] ?? 0;
          if (segKind === 'intro') {
            chapters.push({
              timecode: formatTimecode(0),
              title: String(ch.title || 'Episode Opening').trim().slice(0, 100),
              spec_id: String(ch.spec_id || 'episode-intro'),
              render_id: safeName,
              duration_sec: Math.round(dur),
            });
          } else if (segKind === 'bumper') {
            const cNum = typeof ch.chapter_index === 'number' ? ch.chapter_index : idx + 1;
            if (!seenChapterNums.has(cNum)) {
              seenChapterNums.add(cNum);
              chapters.push({
                timecode: formatTimecode(startSec),
                title: String(ch.title || `Chapter ${cNum}`).trim().slice(0, 100),
                spec_id: String(ch.spec_id || `wb-${cNum}`),
                render_id: safeName,
                duration_sec: Math.round(dur),
              });
            }
          } else if (segKind === 'chapter') {
            const cNum = typeof ch.chapter_index === 'number' ? ch.chapter_index : idx + 1;
            if (!seenChapterNums.has(cNum)) {
              seenChapterNums.add(cNum);
              chapters.push({
                timecode: formatTimecode(startSec),
                title: String(ch.title || `Chapter ${chapters.length + 1}`).trim().slice(0, 100),
                spec_id: String(ch.spec_id || `wb-${chapters.length + 1}`),
                render_id: safeName,
                duration_sec: Math.round(dur),
              });
            } else {
              // Update duration_sec of the chapter entry created on its preceding bumper
              const existing = chapters.find((c) => c.spec_id === String(ch.spec_id || `wb-${cNum}`));
              if (existing) {
                existing.duration_sec += Math.round(dur);
                existing.render_id = safeName;
              }
            }
          }
          // segKind === 'outro' folds cleanly into the final chapter so YouTube timestamps remain clean
        });
        const totalDurationSec = stitchPlan.estimatedTotalSec;

        const compId = `cmp-${Date.now().toString(36)}`;
        const outMp4Path = path.join(curDirs.compilationsDir, `${compId}.mp4`);
        setPhase(
          `正在用 ffmpeg 分组平滑叠化拼接 ${rawMeta.length} 个片段为 16:9 ${resolution === '1080' ? '1080p' : '720p'} 完整节目（约 ${Math.round(totalDurationSec)}s）…`
        );
        await stitchNormalizedCompilation({
          inputs,
          outMp4Path,
          aspect: '16:9',
          resolution: resolution === '1080' ? '1080' : '720',
          fadeSec,
          tempDir: curDirs.cacheDir,
          setPhase,
        });

        for (const inp of inputs) {
          try {
            fs.unlinkSync(inp.path);
          } catch {
            // best-effort temp cleanup
          }
        }

        let remoteUrl: string | null = null;
        if (curDb.storage_config.driver !== 'local') {
          setPhase('正在上传 16:9 成片到对象存储…');
          try {
            const uploaded = await uploadArtifactToStorage({
              cfg: curDb.storage_config,
              localFilePath: outMp4Path,
              category: 'compilations',
              fileName: `${compId}.mp4`,
            });
            remoteUrl = uploaded.remoteUrl;
          } catch {
            // Keep local compilation MP4 available
          }
        }

        let hasThumbnail = false;
        if (typeof thumbnailDataUrl === 'string' && thumbnailDataUrl.startsWith('data:image/')) {
          const m = thumbnailDataUrl.match(/^data:image\/(jpeg|jpg|png);base64,([A-Za-z0-9+/=]+)$/);
          if (m) {
            const imgBuf = Buffer.from(m[2], 'base64');
            if (imgBuf.byteLength > 1024 && imgBuf.byteLength <= 2 * 1024 * 1024) {
              const ext = m[1] === 'png' ? 'png' : 'jpg';
              const thumbPath = path.join(curDirs.compilationsDir, `${compId}.${ext}`);
              fs.writeFileSync(thumbPath, imgBuf);
              hasThumbnail = true;
            }
          }
        }

        const fileBytes = fs.existsSync(outMp4Path) ? fs.statSync(outMp4Path).size : null;
        const rawCompTitle = String(
          title || `Satisfying Physics & Music Simulations (${chapters.length} Loops)`
        )
          .trim()
          .slice(0, 100);
        const rawDescriptionText =
          typeof customDescription === 'string' && customDescription.trim().length >= 10
            ? customDescription.trim()
            : `${rawCompTitle}\n\nChapters:\n${chapters
                .map((c) => `${c.timecode} ${c.title}`)
                .join('\n')}\n\nDeterministic physics & synthesized stereo audio.\n#satisfying #physics #music`;
        const cleanTags = Array.isArray(customTags)
          ? customTags
              .map((t) => String(t ?? '').trim())
              .filter(Boolean)
              .slice(0, 12)
          : undefined;
        const cleanCompMeta = sanitizeYoutubeSnippet({
          title: rawCompTitle,
          description: rawDescriptionText,
          tags: cleanTags,
        });
        const compTitle = cleanCompMeta.title;
        const descriptionText = cleanCompMeta.description;

        const latestDb = loadDb();
        const record: CompilationRecord = {
          id: compId,
          channel_id: String(channelId),
          title: compTitle,
          aspect: '16:9',
          render_ids: chapters.map((c) => c.spec_id),
          duration_sec: Math.round(totalDurationSec),
          chapters,
          description_text: descriptionText,
          remote_url: remoteUrl,
          file_ready: true,
          file_bytes: fileBytes,
          yt_video_id: null,
          privacy: 'private',
          published_at: null,
          tags: cleanCompMeta.tags.length > 0 ? cleanCompMeta.tags : undefined,
          format_id: typeof formatId === 'string' && formatId.trim() ? formatId.trim() : undefined,
          has_thumbnail: hasThumbnail,
          thumbnail_uploaded: false,
          created_at: new Date().toISOString(),
        };
        latestDb.compilations.unshift(record);
        latestDb.audit_log.unshift({
          id: `aud-${Date.now().toString(36)}`,
          channel_id: String(channelId),
          actor: 'browser-workbench',
          action: 'compilation_built',
          entity: compId,
          payload: {
            aspect: '16:9',
            resolution,
            count: chapters.length,
            duration_sec: record.duration_sec,
            file_bytes: fileBytes,
            remote_url: remoteUrl,
          },
          at: record.created_at,
        });
        saveDb(latestDb);
        return { compilation: record };
      };

      if (useAsync) {
        const { task } = compilationTasks.startOrReuseTask(
          `build:${String(channelId)}`,
          'compilation_build',
          `正在启动后台 16:9 合集拼接（${rawChapters.length} 章）…`,
          runBuildFromChapters
        );
        return res.status(202).json({
          async: true,
          taskId: task.id,
          status: task.status,
          phase: task.phase,
        });
      }

      const result = await runBuildFromChapters(() => {});
      res.json(result);
    } catch (err: unknown) {
      res.status(500).json({ error: formatSubprocessError(err, '合成 16:9 原生合集失败', 'ffmpeg') });
    }
  });

  app.post('/api/compilations/build', async (req, res) => {
    try {
      const db = loadDb();
      const { channelId, renderIds, title, aspect = '16:9', resolution = '720', async: useAsync = false } = req.body ?? {};
      const targetAspect: '16:9' | '9:16' = aspect === '9:16' ? '9:16' : '16:9';
      const targetRes: '720' | '1080' = resolution === '1080' ? '1080' : '720';
      if (!Array.isArray(renderIds) || renderIds.length < 2) {
        return res.status(400).json({ error: '合集至少需要勾选 2 条已完成的渲染任务' });
      }
      const selectedRenders = renderIds
        .map((id) => db.renders.find((r) => r.id === id && r.channel_id === channelId))
        .filter((r): r is NonNullable<typeof r> => Boolean(r));
      if (selectedRenders.length < 2) {
        return res.status(400).json({ error: '所选渲染任务无效或不属于当前频道' });
      }

      const runStitchExisting = async (setPhase: (phase: string) => void) => {
        const curDb = loadDb();
        const curDirs = resolveMediaDirectories(curDb.storage_config);
        const compId = `cmp-${Date.now().toString(36)}`;
        const inputs: StitchInputMeta[] = [];
        const rawMeta: Array<{ specRec: (typeof curDb.specs)[number]; rnd: (typeof selectedRenders)[number]; dur: number }> = [];

        setPhase(`正在准备 ${selectedRenders.length} 条已渲染片段…`);
        for (const rnd of selectedRenders) {
          const specRec = curDb.specs.find((s) => s.id === rnd.spec_id);
          if (!specRec) continue;
          const { mp4File } = await ensureRenderedMp4(
            rnd.id,
            specRec.spec,
            curDb.melodies,
            {
              ...curDb.storage_config,
              keep_local_cache_after_upload: true,
            },
            rnd
          );
          if (!mp4File || !fs.existsSync(mp4File)) {
            throw new Error(
              `片段「${specRec.spec.publish.title}」的成片仅保存在远端存储或尚未渲染，请先确保本地成片存在后再拼接。`
            );
          }
          const probed = await probeMediaFile(mp4File);
          const dur = probed.durationSec > 0 ? probed.durationSec : specRec.spec.format.duration_sec;
          inputs.push({ path: mp4File, durationSec: dur, hasAudio: probed.hasAudio, width: probed.width, height: probed.height, kind: 'chapter' });
          rawMeta.push({ specRec, rnd, dur });
        }

        const fadeSec = computeCompilationFadeSec(inputs);
        const stitchPlan = planCompilationStitch(inputs, {
          aspect: targetAspect,
          resolution: targetRes,
          fadeSec,
          maxChunkInputs: 5,
        });
        const chapters: CompilationChapter[] = [];
        rawMeta.forEach(({ specRec, rnd, dur }, idx) => {
          const startSec = stitchPlan.inputStartOffsetsSec[idx] ?? 0;
          chapters.push({
            timecode: formatTimecode(startSec),
            title: specRec.spec.publish.title,
            spec_id: specRec.id,
            render_id: rnd.id,
            duration_sec: Math.round(dur),
          });
        });
        const totalDurationSec = stitchPlan.estimatedTotalSec;

        const outMp4Path = path.join(curDirs.compilationsDir, `${compId}.mp4`);
        setPhase(`正在用 ffmpeg 叠化拼接 ${chapters.length} 条片段为 ${targetAspect} 合集…`);
        await stitchNormalizedCompilation({
          inputs,
          outMp4Path,
          aspect: targetAspect,
          resolution: targetRes,
          fadeSec,
          tempDir: curDirs.cacheDir,
          setPhase,
        });

        let remoteUrl: string | null = null;
        if (curDb.storage_config.driver !== 'local') {
          setPhase('正在上传合集 MP4 至对象存储…');
          try {
            const uploaded = await uploadArtifactToStorage({
              cfg: curDb.storage_config,
              localFilePath: outMp4Path,
              category: 'compilations',
              fileName: `${compId}.mp4`,
            });
            remoteUrl = uploaded.remoteUrl;
          } catch {
            // Keep local compilation MP4 available if remote upload fails
          }
        }

        const fileBytes = fs.existsSync(outMp4Path) ? fs.statSync(outMp4Path).size : null;
        const rawCompTitle = String(title || `Physics & Music Compilation (${chapters.length} Simulations)`)
          .trim()
          .slice(0, 100);
        const rawDescriptionText = `${rawCompTitle}\n\nChapters:\n${chapters
          .map((c) => `${c.timecode} ${c.title}`)
          .join('\n')}\n\n#satisfying #physics #music`;
        const cleanCompMeta = sanitizeYoutubeSnippet({
          title: rawCompTitle,
          description: rawDescriptionText,
        });
        const compTitle = cleanCompMeta.title;
        const descriptionText = cleanCompMeta.description;

        const latestDb = loadDb();
        const record: CompilationRecord = {
          id: compId,
          channel_id: String(channelId),
          title: compTitle,
          aspect: targetAspect,
          render_ids: selectedRenders.map((r) => r.id),
          duration_sec: Math.round(totalDurationSec),
          chapters,
          description_text: descriptionText,
          remote_url: remoteUrl,
          file_ready: true,
          file_bytes: fileBytes,
          yt_video_id: null,
          privacy: 'private',
          published_at: null,
          created_at: new Date().toISOString(),
        };
        latestDb.compilations.unshift(record);
        latestDb.audit_log.unshift({
          id: `aud-${Date.now().toString(36)}`,
          channel_id: String(channelId),
          actor: 'operator@shorts-studio',
          action: 'compilation_built',
          entity: compId,
          payload: {
            aspect: targetAspect,
            count: chapters.length,
            duration_sec: record.duration_sec,
            file_bytes: fileBytes,
            remote_url: remoteUrl,
          },
          at: record.created_at,
        });
        saveDb(latestDb);
        return { compilation: record };
      };

      if (useAsync) {
        const { task } = compilationTasks.startOrReuseTask(
          `build:${String(channelId)}`,
          'compilation_build',
          `正在启动后台 ${targetAspect} 合集拼接（${selectedRenders.length} 条）…`,
          runStitchExisting
        );
        return res.status(202).json({
          async: true,
          taskId: task.id,
          status: task.status,
          phase: task.phase,
        });
      }

      const result = await runStitchExisting(() => {});
      res.json(result);
    } catch (err: unknown) {
      res.status(500).json({ error: formatSubprocessError(err, '生成合集视频失败', 'ffmpeg') });
    }
  });

  app.post('/api/compilations/:id/publish-youtube', async (req, res) => {
    try {
      const db = loadDb();
      const comp = db.compilations.find((c) => c.id === req.params.id);
      if (!comp) return res.status(404).json({ error: '合集记录不存在' });
      if (comp.yt_video_id) {
        return res.json({
          compilation: comp,
          alreadyExisted: true,
          quotaCharged: 0,
        });
      }
      const channel = db.channels.find((c) => c.id === comp.channel_id);
      if (!channel) return res.status(404).json({ error: '频道不存在' });
      if (!channel.oauth_connected || !channel.oauth_refresh_token_enc) {
        return res.status(400).json({ error: '当前频道尚未授权 YouTube OAuth，请先在「频道与设置」完成授权。' });
      }

      const dirs = resolveMediaDirectories(db.storage_config);
      const mp4Path = path.join(dirs.compilationsDir, `${comp.id}.mp4`);
      if (!fs.existsSync(mp4Path)) {
        return res.status(404).json({ error: '合集本地 MP4 文件不存在，请重新构建合集后上传。' });
      }

      const {
        action = 'publish_now',
        publishAt,
        async: useAsync = false,
      } = (req.body ?? {}) as {
        action?: 'publish_now' | 'schedule_publish';
        publishAt?: string;
        async?: boolean;
      };

      let uploadPublishMode: import('./src/server/youtube.ts').UploadPublishMode;
      if (action === 'schedule_publish') {
        const raw = String(publishAt ?? '').trim();
        const when = new Date(raw);
        if (!raw || Number.isNaN(when.getTime()) || when.getTime() < Date.now() + 60_000) {
          return res.status(400).json({ error: '定时发布时间必须至少晚于当前时间 1 分钟' });
        }
        uploadPublishMode = { kind: 'scheduled', publishAt: when.toISOString() };
      } else {
        uploadPublishMode = { kind: 'public_now' };
      }

      const targetKey = `comp:${comp.id}`;
      const existingTask = uploadTasks.getActiveTaskForTarget(targetKey);
      if (existingTask) {
        if (useAsync) {
          return res.status(202).json({
            async: true,
            reusedInFlight: true,
            taskId: existingTask.id,
            status: existingTask.status,
            phase: existingTask.phase,
          });
        }
        return res.status(409).json({
          error: '该合集正在后台上传至 YouTube，请勿重复点击。',
          taskId: existingTask.id,
        });
      }

      const runCompilationUpload = async (setPhase: (phase: string) => void) => {
        setPhase('正在校验 YouTube OAuth 访问令牌…');
        const accessToken = await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc!);
        const pseudoVideo: VideoRecord = {
          id: comp.id,
          channel_id: channel.id,
          spec_id: comp.id,
          render_id: comp.id,
          yt_video_id: null,
          idempotency_key: `comp-${comp.id}`,
          state: 'uploading',
          scheduled_at:
            uploadPublishMode.kind === 'scheduled' ? uploadPublishMode.publishAt : new Date().toISOString(),
          published_at: null,
          privacy: 'private',
          title: comp.title,
          description: comp.description_text,
          first_comment: '',
          first_comment_posted: false,
          quota_deferred: false,
        };

        setPhase('正在上传 16:9 长视频至 YouTube…');
        const effectiveTags =
          Array.isArray(comp.tags) && comp.tags.length > 0
            ? comp.tags
            : ['physics simulation', 'pendulum wave', 'satisfying physics', 'harmonic motion', 'ambient music'];
        const uploaded = await resumableUploadVideoToYoutube({
          accessToken,
          mp4Path,
          video: pseudoVideo,
          tags: effectiveTags,
          categoryId: '24',
          madeForKids: false,
          containsSyntheticMedia: false,
          defaultLanguage: 'en',
          publishMode: uploadPublishMode,
        });

        let thumbnailUploaded = false;
        let thumbnailWarning: string | undefined;
        const jpgThumb = path.join(dirs.compilationsDir, `${comp.id}.jpg`);
        const pngThumb = path.join(dirs.compilationsDir, `${comp.id}.png`);
        const existingThumbPath = fs.existsSync(jpgThumb) ? jpgThumb : fs.existsSync(pngThumb) ? pngThumb : null;
        if (existingThumbPath) {
          setPhase('正在自动上传 1280×720 自定义封面…');
          try {
            await uploadThumbnailToYoutube({
              accessToken,
              ytVideoId: uploaded.ytVideoId,
              imagePath: existingThumbPath,
              contentType: existingThumbPath.endsWith('.png') ? 'image/png' : 'image/jpeg',
            });
            thumbnailUploaded = true;
          } catch (thumbErr) {
            thumbnailWarning =
              thumbErr instanceof Error
                ? `视频已上传，但自定义封面未生效（${thumbErr.message}）`
                : '视频已上传，但自定义封面未生效';
          }
        }

        const freshDb = loadDb();
        const freshComp = freshDb.compilations.find((c) => c.id === comp.id);
        if (!freshComp) throw new Error('合集记录已被删除');
        const nowIso = new Date().toISOString();
        freshComp.yt_video_id = uploaded.ytVideoId;
        freshComp.privacy = uploaded.privacyStatus;
        freshComp.uploaded_at = nowIso;
        freshComp.scheduled_at = uploaded.publishAt ?? null;
        freshComp.published_at = uploaded.privacyStatus === 'public' ? nowIso : null;
        if (existingThumbPath) freshComp.has_thumbnail = true;
        if (thumbnailUploaded) freshComp.thumbnail_uploaded = true;

        const datePt = getPacificDateString();
        freshDb.quota_ledger.push({
          id: `ql-cmp-${Date.now().toString(36)}`,
          project_ref: channel.gcp_project_ref,
          channel_id: channel.id,
          date_pt: datePt,
          units: YOUTUBE_QUOTA_COSTS['videos.insert'],
          op: 'videos.insert',
          ref: freshComp.id,
          created_at: new Date().toISOString(),
        });
        freshDb.audit_log.unshift({
          id: `aud-${Date.now().toString(36)}`,
          channel_id: channel.id,
          actor: 'youtube_api_v3',
          action: 'resumable_upload_completed',
          entity: uploaded.ytVideoId,
          payload: {
            compilation_id: freshComp.id,
            aspect: freshComp.aspect ?? '16:9',
            privacy: uploaded.privacyStatus,
            publishAt: uploaded.publishAt,
            thumbnailUploaded,
          },
          at: new Date().toISOString(),
        });
        saveDb(freshDb);
        return {
          compilation: freshComp,
          realUpload: true,
          quotaCharged: YOUTUBE_QUOTA_COSTS['videos.insert'],
          publishAt: uploaded.publishAt,
          thumbnailUploaded,
          thumbnailWarning,
        };
      };

      if (useAsync) {
        const { task } = uploadTasks.startOrReuseTask(
          targetKey,
          'compilation_publish',
          '正在准备后台上传 16:9 合集…',
          runCompilationUpload
        );
        return res.status(202).json({
          async: true,
          taskId: task.id,
          status: task.status,
          phase: task.phase,
        });
      }

      const result = await runCompilationUpload(() => {});
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '合集上传 YouTube 失败' });
    }
  });

  app.post('/api/compilations/:id/verify-public', async (req, res) => {
    try {
      const db = loadDb();
      const comp = db.compilations.find((c) => c.id === req.params.id);
      if (!comp?.yt_video_id) {
        return res.status(400).json({ error: '该合集尚未关联 YouTube 远端 ID' });
      }
      const channel = db.channels.find((c) => c.id === comp.channel_id);
      if (!channel) return res.status(404).json({ error: '频道不存在' });
      const accessToken =
        channel.oauth_connected && channel.oauth_refresh_token_enc
          ? await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc)
          : undefined;
      const check = await verifyYoutubeVideoPublicStatus({ accessToken, ytVideoId: comp.yt_video_id });
      if (check.isPublic) {
        channel.api_audit_verified = true;
        if (channel.status === 'audit_pending') channel.status = 'connected';
        comp.privacy = 'public';
        comp.published_at = comp.published_at ?? new Date().toISOString();
      } else if (check.privacyStatus === 'unlisted' || check.privacyStatus === 'private') {
        comp.privacy = check.privacyStatus;
      }
      saveDb(db);
      res.json({ ...check, compilation: comp });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '验证合集公开状态失败' });
    }
  });

  app.post('/api/compilations/:id/thumbnail', async (req, res) => {
    try {
      const db = loadDb();
      const comp = db.compilations.find((c) => c.id === req.params.id);
      if (!comp) return res.status(404).json({ error: '长视频记录不存在' });
      const { dataUrl } = (req.body ?? {}) as { dataUrl?: string };
      if (typeof dataUrl !== 'string') {
        return res.status(400).json({ error: '缺少封面图片 dataUrl' });
      }
      const m = dataUrl.match(/^data:image\/(jpeg|jpg|png);base64,([A-Za-z0-9+/=]+)$/);
      if (!m) {
        return res.status(400).json({ error: '封面格式仅支持 JPG 或 PNG' });
      }
      const buf = Buffer.from(m[2], 'base64');
      if (buf.byteLength < 1024 || buf.byteLength > 2 * 1024 * 1024) {
        return res.status(400).json({ error: '封面大小需在 1KB ~ 2MB 之间' });
      }
      const dirs = resolveMediaDirectories(db.storage_config);
      const ext = m[1] === 'png' ? 'png' : 'jpg';
      const thumbPath = path.join(dirs.compilationsDir, `${comp.id}.${ext}`);
      fs.writeFileSync(thumbPath, buf);
      comp.has_thumbnail = true;

      let uploadedToYt = false;
      let thumbnailWarning: string | undefined;
      if (comp.yt_video_id && !comp.yt_video_id.startsWith('YT_')) {
        const channel = db.channels.find((c) => c.id === comp.channel_id);
        if (channel?.oauth_connected && channel.oauth_refresh_token_enc) {
          try {
            const accessToken = await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc);
            await uploadThumbnailToYoutube({
              accessToken,
              ytVideoId: comp.yt_video_id,
              imagePath: thumbPath,
              contentType: ext === 'png' ? 'image/png' : 'image/jpeg',
            });
            comp.thumbnail_uploaded = true;
            uploadedToYt = true;
          } catch (err) {
            thumbnailWarning = err instanceof Error ? err.message : '同步封面至 YouTube 失败';
          }
        }
      }
      saveDb(db);
      res.json({ compilation: comp, uploadedToYt, thumbnailWarning });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存封面失败' });
    }
  });

  app.get('/api/compilations/:id/thumbnail', (req, res) => {
    const db = loadDb();
    const comp = db.compilations.find((c) => c.id === req.params.id);
    if (!comp) return res.status(404).json({ error: '长视频记录不存在' });
    const dirs = resolveMediaDirectories(db.storage_config);
    const jpgPath = path.join(dirs.compilationsDir, `${comp.id}.jpg`);
    const pngPath = path.join(dirs.compilationsDir, `${comp.id}.png`);
    const found = fs.existsSync(jpgPath) ? jpgPath : fs.existsSync(pngPath) ? pngPath : null;
    if (!found) return res.status(404).json({ error: '尚未生成自定义封面' });
    return res.sendFile(found, {
      headers: { 'Content-Type': found.endsWith('.png') ? 'image/png' : 'image/jpeg' },
    });
  });

  app.get('/api/compilations/:id/mp4', (req, res) => {
    const db = loadDb();
    const comp = db.compilations.find((c) => c.id === req.params.id);
    if (!comp) return res.status(404).json({ error: '合集记录不存在' });
    const dirs = resolveMediaDirectories(db.storage_config);
    const mp4Path = path.join(dirs.compilationsDir, `${comp.id}.mp4`);
    const legacyPath = path.resolve(process.cwd(), 'data', 'tmp-compilations', `${comp.id}.mp4`);
    const resolved = fs.existsSync(mp4Path) ? mp4Path : legacyPath;
    if (!fs.existsSync(resolved)) {
      if (comp.remote_url) return res.redirect(comp.remote_url);
      return res.status(404).json({ error: '合集视频文件尚未构建或已被清理，请重新生成' });
    }
    if (req.query.inline === '1') {
      return res.sendFile(resolved, {
        headers: {
          'Content-Type': 'video/mp4',
        },
      });
    }
    res.download(resolved, `${comp.id}.mp4`);
  });

  // ---------------------------------------------------------------------------
  // Review & Publishing (with real YouTube API when OAuth connected)
  // ---------------------------------------------------------------------------
  app.post('/api/reviews', (req, res) => {
    try {
      const db = loadDb();
      const { renderId, specId, decision, reasonTags = [], note = '', editedTitle } = req.body ?? {};
      let render =
        (typeof renderId === 'string' && renderId
          ? db.renders.find((r) => r.id === renderId)
          : undefined) ??
        (typeof specId === 'string' && specId
          ? db.renders.find((r) => r.spec_id === specId)
          : undefined);
      const targetSpecId = render?.spec_id ?? (typeof specId === 'string' ? specId : '');
      const specRec = db.specs.find((s) => s.id === targetSpecId);
      if (!specRec) return res.status(404).json({ error: 'Spec or Render not found' });

      if (decision === 'approved') {
        if (!render) {
          render = executeRenderForSpec(db, specRec.id);
        }
        const video = approveAndScheduleRender(db, render.id, { editedTitle });
        saveDb(db);
        return res.json({ status: 'approved', video, render });
      }

      if (decision === 'rejected') {
        const tags = Array.isArray(reasonTags) ? (reasonTags as RejectionReasonTag[]) : [];
        if (tags.length === 0) {
          return res.status(400).json({ error: '驳回视频必须选择至少一个原因标签' });
        }
        db.reviews.unshift({
          id: `rev-${Date.now().toString(36)}`,
          channel_id: specRec.channel_id,
          render_id: render?.id ?? `missing-${specRec.id}`,
          spec_id: specRec.id,
          mode: 'L0',
          decision: 'rejected',
          reason_tags: tags,
          note: String(note || ''),
          decided_by: 'operator@shorts-studio',
          decided_at: new Date().toISOString(),
        });
        specRec.status = 'rejected';
        specRec.updated_at = new Date().toISOString();
        db.audit_log.unshift({
          id: `aud-rej-${Date.now().toString(36)}`,
          channel_id: specRec.channel_id,
          actor: 'operator@shorts-studio',
          action: 'review_rejected',
          entity: specRec.id,
          payload: { reason: tags.join(','), note: String(note || '').slice(0, 80) },
          at: specRec.updated_at,
        });
        saveDb(db);
        return res.json({ status: 'rejected' });
      }

      return res.status(400).json({ error: 'Invalid decision' });
    } catch (err: unknown) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Review failed' });
    }
  });

  app.post('/api/videos/:id/publish', async (req, res) => {
    try {
      const db = loadDb();
      const {
        action = 'upload',
        simulateNetworkDrop = false,
        manualYoutubeUrl,
        publishAt,
        async: useAsync = false,
      } = (req.body ?? {}) as Record<string, unknown>;
      const video = db.videos.find((v) => v.id === req.params.id);
      if (!video) return res.status(404).json({ error: 'Video not found' });
      const channel = db.channels.find((c) => c.id === video.channel_id)!;
      const specRec = db.specs.find((s) => s.id === video.spec_id);

      if (action === 'link_manual' && typeof manualYoutubeUrl === 'string') {
        const match = manualYoutubeUrl.match(/(?:v=|shorts\/|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
        const ytId = match?.[1] ?? manualYoutubeUrl.trim();
        if (!ytId) return res.status(400).json({ error: '请输入有效的 YouTube 视频链接或 ID' });
        video.yt_video_id = ytId;
        video.state = 'published';
        video.privacy = 'public';
        video.published_at = new Date().toISOString();
        video.error_message = null;
        saveDb(db);
        return res.json({ video, alreadyExisted: false, quotaCharged: 1 });
      }

      if (action === 'withdraw') {
        video.state = 'withdrawn';
        video.privacy = 'private';
        saveDb(db);
        return res.json({ video });
      }

      // -----------------------------------------------------------------------
      // 两种发布模式，定时/公开全部交给 YouTube 后台，服务器不跑任何定时器。
      //
      //   publish_now      → privacyStatus: public，立刻公开
      //   schedule_publish → privacyStatus: private + publishAt，到点 YouTube 自动转 public
      // -----------------------------------------------------------------------
      let uploadPublishMode: import('./src/server/youtube.ts').UploadPublishMode | undefined;
      let targetPublishIso: string | null = null;
      if (action === 'publish_now') {
        uploadPublishMode = { kind: 'public_now' };
        targetPublishIso = new Date().toISOString();
      } else if (action === 'schedule_publish') {
        const raw = String(publishAt ?? '').trim();
        if (!raw) {
          return res.status(400).json({ error: '请提供发布时间的 publishAt（ISO 8601）' });
        }
        const when = new Date(raw);
        if (Number.isNaN(when.getTime())) {
          return res.status(400).json({ error: `发布时间格式无效：${raw}` });
        }
        if (when.getTime() < Date.now() + 60_000) {
          return res.status(400).json({
            error: '发布时间必须至少晚于当前时间 1 分钟（YouTube 的 publishAt 需要未来时间）',
          });
        }
        targetPublishIso = when.toISOString();
        video.scheduled_at = targetPublishIso;
        uploadPublishMode = { kind: 'scheduled', publishAt: targetPublishIso };
      } else if (action !== 'upload') {
        return res.status(400).json({ error: `未知的发布动作：${String(action)}` });
      }

      // Real YouTube Data API v3 upload path when OAuth connected & not testing simulated 90% drop
      if (!simulateNetworkDrop && channel.oauth_connected && channel.oauth_refresh_token_enc && specRec) {
        // 1. 严格幂等防重：只要已存在真实 yt_video_id（包含 semi_manual_pending / scheduled / published），直接拦截并返回！
        const alreadyGuard = checkRealVideoAlreadyUploaded(video);
        if (alreadyGuard) {
          return res.json({
            video,
            alreadyExisted: true,
            quotaCharged: 0,
            note: alreadyGuard.note,
          });
        }

        // 2. 单飞去重锁：同一视频正在后台上传时，复用同一个 taskId 或返回 409，绝不并发发起第二次上传！
        const targetKey = `video:${video.id}`;
        const existingTask = uploadTasks.getActiveTaskForTarget(targetKey);
        if (existingTask) {
          if (useAsync) {
            return res.status(202).json({
              async: true,
              reusedInFlight: true,
              taskId: existingTask.id,
              status: existingTask.status,
              phase: existingTask.phase,
            });
          }
          return res.status(409).json({
            error: '该视频正在后台上传至 YouTube，请等待完成，切勿重复点击。',
            taskId: existingTask.id,
          });
        }

        if (targetPublishIso && req.body?.forceSpacingOverride !== true) {
          const spacing = checkPublishSpacing({
            channelId: channel.id,
            videos: db.videos,
            remoteVideos: db.remote_videos,
            targetTimeIso: targetPublishIso,
            excludeVideoId: video.id,
          });
          if (!spacing.ok && spacing.conflict) {
            const conflictTime = new Date(spacing.conflict.timeIso).toLocaleString('zh-CN', {
              timeZone: 'Asia/Shanghai',
              hour12: false,
            });
            return res.status(409).json({
              error: `防内耗间隔护栏：同频道两条 Shorts 发布间隔需 ≥ ${spacing.minSpacingHours} 小时，距「${spacing.conflict.title}」(${conflictTime} UTC+8) 仅差 ${spacing.conflict.gapHours} 小时。请延后时间或在弹窗内勾选「忽略 8 小时间隔限制」。`,
              spacingConflict: spacing.conflict,
            });
          }
        }

        // 在发起实际上传前先锁定本地状态为 uploading，避免并发双点或刷新漏判
        video.state = 'uploading';
        video.error_message = '正在后台准备成片并上传至 YouTube…';
        saveDb(db);

        const videoId = video.id;
        const channelId = channel.id;
        const renderId = video.render_id;
        const refreshEnc = channel.oauth_refresh_token_enc;
        const specSnapshot = structuredClone(specRec.spec);

        const runRealVideoUpload = async (setPhase: (phase: string) => void) => {
          try {
            setPhase('正在校验 YouTube OAuth 访问令牌…');
            const accessToken = await getValidAccessTokenForChannel(channelId, refreshEnc);
            const prepDb = loadDb();
            const renderRec = prepDb.renders.find((r) => r.id === renderId);

            setPhase('正在准备 / 校验 1080p MP4 成片…');
            const { mp4File } = await ensureRenderedMp4(
              renderId,
              specSnapshot,
              prepDb.melodies,
              { ...prepDb.storage_config, keep_local_cache_after_upload: true },
              renderRec
            );

            const snapshotVideo = prepDb.videos.find((v) => v.id === videoId) ?? video;
            setPhase('正在向 YouTube 上传视频分片…');
            const uploaded = await resumableUploadVideoToYoutube({
              accessToken,
              mp4Path: mp4File,
              video: snapshotVideo,
              tags: specSnapshot.publish.tags,
              categoryId: specSnapshot.publish.category_id ?? '24',
              madeForKids: specSnapshot.publish.made_for_kids,
              containsSyntheticMedia: specSnapshot.publish.contains_synthetic_media,
              defaultLanguage: specSnapshot.publish.default_language,
              publishMode: uploadPublishMode,
            });

            // 关键：YouTube 已创建视频并返还 ID，立刻读取最新 DB 写死 yt_video_id（避免首评失败或慢操作覆盖状态）
            const freshDb = loadDb();
            const freshVideo = freshDb.videos.find((v) => v.id === videoId);
            const freshChannel = freshDb.channels.find((c) => c.id === channelId);
            if (!freshVideo || !freshChannel) {
              throw new Error('视频或频道记录已不存在');
            }

            const datePt = getPacificDateString();
            freshDb.quota_ledger.push({
              id: `ql-${Date.now().toString(36)}`,
              project_ref: freshChannel.gcp_project_ref,
              channel_id: freshChannel.id,
              date_pt: datePt,
              units: YOUTUBE_QUOTA_COSTS['videos.insert'],
              op: 'videos.insert',
              ref: freshVideo.idempotency_key,
              created_at: new Date().toISOString(),
            });

            freshVideo.yt_video_id = uploaded.ytVideoId;
            freshVideo.privacy = uploaded.privacyStatus;

            if (uploaded.privacyStatus === 'public') {
              freshVideo.state = 'published';
              freshVideo.published_at = new Date().toISOString();
              freshVideo.error_message = null;
            } else if (uploaded.publishAt) {
              freshVideo.state = 'scheduled';
              freshVideo.privacy = 'private';
              freshVideo.published_at = null;
              freshVideo.error_message = `已上传为定时发布，YouTube 将于 ${uploaded.publishAt} 自动公开。`;
            } else {
              freshVideo.state = 'semi_manual_pending';
              freshVideo.published_at = null;
              freshVideo.error_message =
                '已真实上传至 YouTube（私享待公开）。请点击「校验公开」确认视频可否公开。';
            }

            freshDb.audit_log.unshift({
              id: `aud-${Date.now().toString(36)}`,
              channel_id: freshChannel.id,
              actor: 'youtube_api_v3',
              action: 'resumable_upload_completed',
              entity: uploaded.ytVideoId,
              payload: { video_id: freshVideo.id, privacy: uploaded.privacyStatus },
              at: new Date().toISOString(),
            });
            saveDb(freshDb);

            if (freshVideo.state !== 'scheduled' && freshVideo.first_comment && !freshVideo.first_comment_posted) {
              setPhase('正在发布置顶提问式首评…');
              try {
                await postFirstCommentOnYoutube({
                  accessToken,
                  ytChannelId: freshChannel.yt_channel_id,
                  ytVideoId: uploaded.ytVideoId,
                  text: freshVideo.first_comment,
                });
                const cmtDb = loadDb();
                const cmtVideo = cmtDb.videos.find((v) => v.id === videoId);
                if (cmtVideo) {
                  cmtVideo.first_comment_posted = true;
                  cmtDb.quota_ledger.push({
                    id: `ql-fc-${Date.now().toString(36)}`,
                    project_ref: freshChannel.gcp_project_ref,
                    channel_id: freshChannel.id,
                    date_pt: datePt,
                    units: YOUTUBE_QUOTA_COSTS['commentThreads.insert'],
                    op: 'commentThreads.insert',
                    ref: uploaded.ytVideoId,
                    created_at: new Date().toISOString(),
                  });
                  saveDb(cmtDb);
                }
              } catch {
                // Non-fatal while YouTube processes the video
              }
            }

            const finalDb = loadDb();
            const finalVideo = finalDb.videos.find((v) => v.id === videoId) ?? freshVideo;
            return {
              video: finalVideo,
              alreadyExisted: false,
              quotaCharged: YOUTUBE_QUOTA_COSTS['videos.insert'],
              realUpload: true,
            };
          } catch (err: unknown) {
            const errDb = loadDb();
            const errChannel = errDb.channels.find((c) => c.id === channelId);
            const errVideo = errDb.videos.find((v) => v.id === videoId);
            if (err instanceof YoutubeAuthError && err.code === 'invalid_grant' && errChannel) {
              errChannel.status = 'reauth_required';
            }
            if (errVideo && !errVideo.yt_video_id) {
              errVideo.state = 'failed';
              errVideo.error_message = err instanceof Error ? err.message : '真实上传失败';
            }
            saveDb(errDb);
            throw err;
          }
        };

        if (useAsync) {
          const { task } = uploadTasks.startOrReuseTask(
            targetKey,
            'video_publish',
            '正在启动后台上传任务…',
            runRealVideoUpload
          );
          return res.status(202).json({
            async: true,
            taskId: task.id,
            status: task.status,
            phase: task.phase,
          });
        }

        try {
          const result = await runRealVideoUpload(() => {});
          return res.json(result);
        } catch (err: unknown) {
          return res.status(400).json({ error: err instanceof Error ? err.message : '真实上传失败' });
        }
      }

      if (targetPublishIso && req.body?.forceSpacingOverride !== true) {
        const spacing = checkPublishSpacing({
          channelId: channel.id,
          videos: db.videos,
          remoteVideos: db.remote_videos,
          targetTimeIso: targetPublishIso,
          excludeVideoId: video.id,
        });
        if (!spacing.ok && spacing.conflict) {
          const conflictTime = new Date(spacing.conflict.timeIso).toLocaleString('zh-CN', {
            timeZone: 'Asia/Shanghai',
            hour12: false,
          });
          return res.status(409).json({
            error: `防内耗间隔护栏：同频道两条 Shorts 发布间隔需 ≥ ${spacing.minSpacingHours} 小时，距「${spacing.conflict.title}」(${conflictTime} UTC+8) 仅差 ${spacing.conflict.gapHours} 小时。请延后时间或在弹窗内勾选「忽略 8 小时间隔限制」。`,
            spacingConflict: spacing.conflict,
          });
        }
      }

      // 把发布模式一并传给模拟上传，保证演示与真机语义一致
      const simMode =
        uploadPublishMode?.kind === 'public_now'
          ? ({ kind: 'public_now' } as const)
          : uploadPublishMode?.kind === 'scheduled'
            ? ({ kind: 'scheduled', publishAt: uploadPublishMode.publishAt } as const)
            : undefined;
      const result = idempotentUploadVideo(db, req.params.id, Boolean(simulateNetworkDrop), simMode);
      saveDb(db);
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Publish failed' });
    }
  });

  app.post('/api/videos/:id/verify-public', async (req, res) => {
    try {
      const db = loadDb();
      const video = db.videos.find((v) => v.id === req.params.id);
      if (!video?.yt_video_id) {
        return res.status(400).json({ error: '该视频尚未关联 YouTube 远端 ID' });
      }
      const channel = db.channels.find((c) => c.id === video.channel_id)!;
      const accessToken =
        channel.oauth_connected && channel.oauth_refresh_token_enc
          ? await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc)
          : undefined;
      const check = await verifyYoutubeVideoPublicStatus({ accessToken, ytVideoId: video.yt_video_id });
      if (check.isPublic) {
        channel.api_audit_verified = true;
        if (channel.status === 'audit_pending') channel.status = 'connected';
        video.privacy = 'public';
        video.state = 'published';
        video.error_message = null;
      }
      saveDb(db);
      res.json(check);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '验证公开状态失败' });
    }
  });

  app.patch('/api/videos/:id/schedule', (req, res) => {
    const db = loadDb();
    const video = db.videos.find((v) => v.id === req.params.id);
    if (!video) return res.status(404).json({ error: '排期视频不存在' });
    const { scheduledAt, forceSpacingOverride } = req.body ?? {};
    const dt = new Date(String(scheduledAt || ''));
    if (Number.isNaN(dt.getTime())) {
      return res.status(400).json({ error: '无效的排期时间格式' });
    }
    const iso = dt.toISOString();
    if (forceSpacingOverride !== true) {
      const spacing = checkPublishSpacing({
        channelId: video.channel_id,
        videos: db.videos,
        remoteVideos: db.remote_videos,
        targetTimeIso: iso,
        excludeVideoId: video.id,
      });
      if (!spacing.ok && spacing.conflict) {
        const conflictTime = new Date(spacing.conflict.timeIso).toLocaleString('zh-CN', {
          timeZone: 'Asia/Shanghai',
          hour12: false,
        });
        return res.status(409).json({
          error: `防内耗间隔护栏：同频道两条 Shorts 排期间隔需 ≥ ${spacing.minSpacingHours} 小时，距「${spacing.conflict.title}」(${conflictTime} UTC+8) 仅差 ${spacing.conflict.gapHours} 小时。请调整时间或勾选「忽略 8 小时间隔限制」。`,
          spacingConflict: spacing.conflict,
        });
      }
    }
    video.scheduled_at = iso;
    video.quota_deferred = false;
    db.audit_log.unshift({
      id: `aud-${Date.now().toString(36)}`,
      channel_id: video.channel_id,
      actor: 'operator@shorts-studio',
      action: 'video_rescheduled',
      entity: video.id,
      payload: { scheduled_at: video.scheduled_at },
      at: new Date().toISOString(),
    });
    saveDb(db);
    res.json({ video });
  });

  app.post('/api/videos/:id/withdraw', async (req, res) => {
    try {
      const db = loadDb();
      const video = db.videos.find((v) => v.id === req.params.id);
      if (!video) return res.status(404).json({ error: '视频不存在' });

      const channel = db.channels.find((c) => c.id === video.channel_id);
      const profile = db.profiles.find((p) => p.channel_id === video.channel_id);

      if (
        channel?.oauth_connected &&
        channel.oauth_refresh_token_enc &&
        video.yt_video_id &&
        !video.yt_video_id.startsWith('YT_')
      ) {
        try {
          const accessToken = await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc);
          await updateYoutubeVideoPrivacy({
            accessToken,
            ytVideoId: video.yt_video_id,
            privacyStatus: 'private',
          });
        } catch {
          // Proceed with local withdrawal safety state even if remote fails
        }
      }

      video.state = 'withdrawn';
      video.privacy = 'private';
      if (video.yt_video_id) {
        const rv = db.remote_videos.find(
          (r) => r.channel_id === video.channel_id && r.yt_video_id === video.yt_video_id
        );
        if (rv) rv.privacy = 'private';
      }

      if (profile) {
        profile.review_mode = 'L0';
        profile.trust_level = 0;
      }

      db.audit_log.unshift({
        id: `aud-${Date.now().toString(36)}`,
        channel_id: video.channel_id,
        actor: 'operator@shorts-studio',
        action: 'video_emergency_withdrawn',
        entity: video.id,
        payload: { yt_video_id: video.yt_video_id, demoted_to: 'L0' },
        at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({ video, demotedTo: 'L0' });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '撤回失败' });
    }
  });

  app.post('/api/videos/:id/playlist', async (req, res) => {
    try {
      const db = loadDb();
      const video = db.videos.find((v) => v.id === req.params.id);
      if (!video) return res.status(404).json({ error: '排期视频不存在' });
      const channel = db.channels.find((c) => c.id === video.channel_id)!;
      const specRec = db.specs.find((s) => s.id === video.spec_id);
      const playlistTitle = String(
        req.body?.playlistTitle || specRec?.spec.concept.series?.title || 'Physics & Music Shorts'
      ).trim();

      let playlistId = `PL_LOCAL_${playlistTitle.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 16)}`;
      let createdNew = false;
      let quotaUsed = 0;

      if (
        channel.oauth_connected &&
        channel.oauth_refresh_token_enc &&
        video.yt_video_id &&
        !video.yt_video_id.startsWith('YT_')
      ) {
        const accessToken = await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc);
        const plRes = await addVideoToYoutubePlaylist({
          accessToken,
          ytVideoId: video.yt_video_id,
          playlistTitle,
        });
        playlistId = plRes.playlistId;
        createdNew = plRes.createdNew;
        quotaUsed = plRes.quotaUsed;
        db.quota_ledger.push({
          id: `ql-pl-${Date.now().toString(36)}`,
          project_ref: channel.gcp_project_ref,
          channel_id: channel.id,
          date_pt: getPacificDateString(),
          units: quotaUsed,
          op: 'playlistItems.insert',
          ref: playlistId,
          created_at: new Date().toISOString(),
        });
      }

      db.audit_log.unshift({
        id: `aud-${Date.now().toString(36)}`,
        channel_id: video.channel_id,
        actor: 'operator@shorts-studio',
        action: 'video_added_to_playlist',
        entity: video.id,
        payload: { playlistTitle, playlistId, createdNew, quotaUsed },
        at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({ playlistId, playlistTitle, createdNew, quotaUsed });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '加入播放列表失败' });
    }
  });

  app.post('/api/videos/batch-privacy', async (req, res) => {
    const db = loadDb();
    const { channelId, videoIds = [], privacy = 'unlisted' } = req.body ?? {};
    if (!Array.isArray(videoIds) || videoIds.length === 0) {
      return res.status(400).json({ error: '请选择至少一条视频' });
    }
    if (videoIds.length > 20) {
      return res.status(400).json({ error: '单次批量改隐私上限为 20 条' });
    }
    if (!['unlisted', 'private', 'public'].includes(privacy)) {
      return res.status(400).json({ error: '非法隐私状态' });
    }

    const channel = db.channels.find((c) => c.id === channelId);
    let accessToken: string | undefined;
    if (channel?.oauth_connected && channel.oauth_refresh_token_enc) {
      try {
        accessToken = await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc);
      } catch {
        // Fallback to local state update if token invalid
      }
    }

    const updated: string[] = [];
    for (const id of videoIds) {
      const rv = db.remote_videos.find((v) => v.id === id && v.channel_id === channelId);
      if (rv) {
        if (accessToken && !rv.yt_video_id.startsWith('YT_')) {
          try {
            await updateYoutubeVideoPrivacy({
              accessToken,
              ytVideoId: rv.yt_video_id,
              privacyStatus: privacy,
            });
          } catch {
            // Continue recording local error resilience
          }
        }
        rv.privacy = privacy;
        updated.push(rv.id);
      }
    }

    db.audit_log.unshift({
      id: `aud-${Date.now().toString(36)}`,
      channel_id: channelId,
      actor: 'operator@shorts-studio',
      action: 'batch_privacy_update',
      entity: 'remote_videos',
      payload: { count: updated.length, privacy, ids: updated },
      at: new Date().toISOString(),
    });
    saveDb(db);
    res.json({ updatedCount: updated.length, privacy });
  });

  app.delete('/api/remote-videos/:id', async (req, res) => {
    const db = loadDb();
    const { confirmTitle, channelId } = req.body ?? {};
    const idx = db.remote_videos.findIndex((v) => v.id === req.params.id && v.channel_id === channelId);
    if (idx === -1) return res.status(404).json({ error: '视频不存在或不属于当前频道' });
    const target = db.remote_videos[idx];
    if (confirmTitle !== target.title) {
      return res.status(400).json({ error: '确认标题不匹配，删除已中止' });
    }

    const channel = db.channels.find((c) => c.id === channelId);
    if (channel?.oauth_connected && channel.oauth_refresh_token_enc && !target.yt_video_id.startsWith('YT_')) {
      const accessToken = await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc);
      await deleteYoutubeVideo({ accessToken, ytVideoId: target.yt_video_id });
    }

    db.remote_videos.splice(idx, 1);
    db.audit_log.unshift({
      id: `aud-${Date.now().toString(36)}`,
      channel_id: channelId,
      actor: 'operator@shorts-studio',
      action: 'remote_video_deleted',
      entity: target.yt_video_id,
      payload: { title: target.title },
      at: new Date().toISOString(),
    });
    saveDb(db);
    res.json({ deleted: true });
  });

  app.patch('/api/remote-videos/:id', async (req, res) => {
    try {
      const db = loadDb();
      const { channelId, title, description, tags } = req.body ?? {};
      const rv = db.remote_videos.find((v) => v.id === req.params.id && v.channel_id === channelId);
      if (!rv) return res.status(404).json({ error: '视频不存在或不属于当前频道' });

      const cleanTitle = String(title || '').trim().slice(0, 100);
      if (!cleanTitle) return res.status(400).json({ error: '视频标题不能为空' });

      const channel = db.channels.find((c) => c.id === channelId);
      let quotaUsed = 0;
      if (channel?.oauth_connected && channel.oauth_refresh_token_enc && !rv.yt_video_id.startsWith('YT_')) {
        const accessToken = await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc);
        const upd = await updateYoutubeVideoMetadata({
          accessToken,
          ytVideoId: rv.yt_video_id,
          title: cleanTitle,
          description: typeof description === 'string' ? description : undefined,
          tags: Array.isArray(tags) ? tags.map(String) : undefined,
        });
        quotaUsed = upd.quotaUsed;
        db.quota_ledger.push({
          id: `ql-meta-${Date.now().toString(36)}`,
          project_ref: channel.gcp_project_ref,
          channel_id: channel.id,
          date_pt: getPacificDateString(),
          units: quotaUsed,
          op: 'videos.update',
          ref: rv.yt_video_id,
          created_at: new Date().toISOString(),
        });
      }

      rv.title = cleanTitle;
      rv.last_synced = new Date().toISOString();
      db.audit_log.unshift({
        id: `aud-${Date.now().toString(36)}`,
        channel_id: channelId,
        actor: 'operator@shorts-studio',
        action: 'remote_video_metadata_updated',
        entity: rv.yt_video_id,
        payload: { title: cleanTitle, quotaUsed },
        at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({ video: rv, quotaUsed });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '更新视频元数据失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Comments Center (docs 06 §6 & 08 Phase 3)
  // ---------------------------------------------------------------------------
  app.post('/api/comments/sync', async (req, res) => {
    try {
      const db = loadDb();
      const { channelId } = req.body ?? {};
      const channel = db.channels.find((c) => c.id === channelId);
      if (!channel) return res.status(404).json({ error: 'Channel not found' });

      const accessToken =
        channel.oauth_connected && channel.oauth_refresh_token_enc
          ? await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc)
          : undefined;

      const fetched = await fetchChannelCommentsFromYoutube({
        channelId: channel.id,
        ytChannelId: channel.yt_channel_id,
        accessToken,
      });

      const postedFirstSet = new Set<string>();
      for (const v of db.videos) {
        if (v.channel_id === channel.id && v.first_comment?.trim()) {
          postedFirstSet.add(v.first_comment.replace(/\s+/g, ' ').trim().toLowerCase());
        }
      }
      for (const sp of db.specs) {
        if (sp.channel_id === channel.id && sp.spec.publish.first_comment?.trim()) {
          postedFirstSet.add(sp.spec.publish.first_comment.replace(/\s+/g, ' ').trim().toLowerCase());
        }
      }

      // Prune previously synced owner first comments for this channel
      db.comments = db.comments.filter((existing) => {
        if (existing.channel_id !== channel.id || existing.status !== 'inbox') return true;
        return !isOwnerAuthoredComment({
          author: existing.author,
          text: existing.text,
          isReplyToFirstComment: existing.is_reply_to_first_comment,
          channelTitle: channel.title,
          postedFirstComments: postedFirstSet,
        });
      });

      const titleMap = new Map(
        db.remote_videos.filter((v) => v.channel_id === channel.id).map((v) => [v.yt_video_id, v.title])
      );
      let added = 0;
      for (const c of fetched) {
        if (
          isOwnerAuthoredComment({
            author: c.author,
            text: c.text,
            isReplyToFirstComment: c.is_reply_to_first_comment,
            channelTitle: channel.title,
            postedFirstComments: postedFirstSet,
          })
        ) {
          continue;
        }
        c.video_title = titleMap.get(c.yt_video_id) ?? c.yt_video_id;
        if (!db.comments.some((existing) => existing.yt_comment_id === c.yt_comment_id)) {
          db.comments.unshift(c);
          added++;
        }
      }
      db.quota_ledger.push({
        id: `ql-cmt-${Date.now().toString(36)}`,
        project_ref: channel.gcp_project_ref,
        channel_id: channel.id,
        date_pt: getPacificDateString(),
        units: YOUTUBE_QUOTA_COSTS['commentThreads.list'],
        op: 'commentThreads.list',
        ref: channel.yt_channel_id,
        created_at: new Date().toISOString(),
      });
      db.audit_log.unshift({
        id: `aud-cmts-${Date.now().toString(36)}`,
        channel_id: channel.id,
        actor: 'operator@shorts-studio',
        action: 'comments_synced',
        entity: `channel:${channel.id}`,
        payload: { syncedCount: fetched.length, addedCount: added },
        at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({ syncedCount: fetched.length, addedCount: added });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '同步评论失败（若为示例 YT ID 请先连接真实频道）' });
    }
  });

  app.post('/api/comments/:id/draft', async (req, res) => {
    try {
      const db = loadDb();
      const comment = db.comments.find((c) => c.id === req.params.id);
      if (!comment) return res.status(404).json({ error: '评论不存在' });
      const mode = req.body?.mode === 'local' ? 'local' : 'ai';

      if (mode === 'local') {
        const local = buildDeterministicCommentReply(comment);
        comment.ai_draft = local.text;
        comment.ai_suggested_action = 'reply';
        saveDb(db);
        return res.json({ comment, source: 'local_rule', intentTagZh: local.intentTagZh });
      }

      const profile = db.profiles.find((p) => p.channel_id === comment.channel_id)!;
      const monthPrefix = new Date().toISOString().slice(0, 7);
      const spend = db.ai_calls
        .filter((a) => a.channel_id === comment.channel_id && a.created_at.startsWith(monthPrefix))
        .reduce((sum, a) => sum + a.cost_usd, 0);

      const drafted = await draftCommentReplyWithGemini({
        profile,
        comment,
        currentMonthSpendUsd: spend,
        aiConfig: db.ai_config,
      });

      comment.ai_draft = drafted.text;
      comment.ai_suggested_action = drafted.action;
      db.ai_calls.unshift({
        id: `ai-cmt-${Date.now().toString(36)}`,
        channel_id: comment.channel_id,
        purpose: 'comment_draft',
        model: drafted.model,
        tokens_in: drafted.tokensIn,
        tokens_out: drafted.tokensOut,
        cost_usd: drafted.costUsd,
        created_at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({ comment, source: 'ai' });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'AI 起草回复失败' });
    }
  });

  app.post('/api/comments/:id/send', async (req, res) => {
    try {
      const db = loadDb();
      const comment = db.comments.find((c) => c.id === req.params.id);
      if (!comment) return res.status(404).json({ error: '评论不存在' });
      const text = String(req.body?.text ?? comment.ai_draft ?? '').trim();
      if (!text) return res.status(400).json({ error: '回复内容不能为空' });

      const channel = db.channels.find((c) => c.id === comment.channel_id)!;
      if (channel.oauth_connected && channel.oauth_refresh_token_enc && !comment.yt_comment_id.startsWith('yt_c_')) {
        const accessToken = await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc);
        await replyToYoutubeComment({ accessToken, parentCommentId: comment.yt_comment_id, text });
      }

      const nowIso = new Date().toISOString();
      comment.reply_text = text;
      comment.status = 'replied';
      comment.replied_at = nowIso;
      db.quota_ledger.push({
        id: `ql-rep-${Date.now().toString(36)}`,
        project_ref: channel.gcp_project_ref,
        channel_id: channel.id,
        date_pt: getPacificDateString(),
        units: YOUTUBE_QUOTA_COSTS['comments.insert'],
        op: 'comments.insert',
        ref: comment.yt_comment_id,
        created_at: nowIso,
      });
      db.audit_log.unshift({
        id: `aud-rep-${Date.now().toString(36)}`,
        channel_id: channel.id,
        actor: 'operator@shorts-studio',
        action: 'comment_replied',
        entity: comment.yt_comment_id,
        payload: { author: comment.author, title: comment.video_title.slice(0, 48) },
        at: nowIso,
      });
      saveDb(db);
      res.json({ comment });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '发送回复失败' });
    }
  });

  app.post('/api/comments/:id/moderate', async (req, res) => {
    try {
      const db = loadDb();
      const comment = db.comments.find((c) => c.id === req.params.id);
      if (!comment) return res.status(404).json({ error: '评论不存在' });
      const action = req.body?.action === 'ignore' ? 'ignored' : 'hidden';

      const channel = db.channels.find((c) => c.id === comment.channel_id)!;
      if (
        action === 'hidden' &&
        channel.oauth_connected &&
        channel.oauth_refresh_token_enc &&
        !comment.yt_comment_id.startsWith('yt_c_')
      ) {
        const accessToken = await getValidAccessTokenForChannel(channel.id, channel.oauth_refresh_token_enc);
        await moderateYoutubeComment({ accessToken, commentId: comment.yt_comment_id, status: 'heldForReview' });
      }

      comment.status = action;
      db.audit_log.unshift({
        id: `aud-mod-${Date.now().toString(36)}`,
        channel_id: channel.id,
        actor: 'operator@shorts-studio',
        action: 'comment_moderated',
        entity: comment.yt_comment_id,
        payload: { action, author: comment.author },
        at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({ comment });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '处理评论失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Reference Channels (RSS + videos.list) & Trend Signals
  // ---------------------------------------------------------------------------
  app.post('/api/reference-channels/import', (req, res) => {
    const db = loadDb();
    const { channelId, payload } = req.body ?? {};
    const parsed = ReferenceChannelsSchema.safeParse(payload);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'referencechannels/1 格式校验失败' });
    }
    let added = 0;
    for (const item of parsed.data.items) {
      if (
        db.reference_channels.some(
          (rc) => rc.channel_id === channelId && rc.name.toLowerCase() === item.name.toLowerCase()
        )
      ) {
        continue;
      }
      db.reference_channels.unshift({
        id: `refc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        channel_id: channelId,
        name: item.name,
        handle: item.handle ?? null,
        yt_channel_id: item.yt_channel_id ?? null,
        tags: item.tags,
        note: item.note ?? '',
        last_polled_at: null,
      });
      added++;
    }
    saveDb(db);
    res.json({ addedCount: added });
  });

  app.post('/api/reference-channels/:id/resolve', async (req, res) => {
    try {
      const db = loadDb();
      const refCh = db.reference_channels.find((r) => r.id === req.params.id);
      if (!refCh) return res.status(404).json({ error: '参考频道不存在' });
      const channel = db.channels.find((c) => c.id === refCh.channel_id)!;

      const resolved = await searchChannelByQuery(refCh.handle || refCh.name);
      if (!resolved) return res.status(404).json({ error: '未能解析出匹配的 YouTube 频道 ID' });

      refCh.yt_channel_id = resolved.yt_channel_id;
      refCh.note = `已通过 search.list 解析 (${resolved.title})`;
      db.quota_ledger.push({
        id: `ql-srch-${Date.now().toString(36)}`,
        project_ref: channel.gcp_project_ref,
        channel_id: channel.id,
        date_pt: getPacificDateString(),
        units: YOUTUBE_QUOTA_COSTS['search.list'],
        op: 'search.list',
        ref: refCh.name,
        created_at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({ reference_channel: refCh });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '解析频道 ID 失败' });
    }
  });

  app.post('/api/reference-channels/poll', async (req, res) => {
    try {
      const db = loadDb();
      const { channelId } = req.body ?? {};
      const channel = db.channels.find((c) => c.id === channelId) ?? db.channels[0];
      const targets = db.reference_channels.filter((rc) => rc.channel_id === channel.id && rc.yt_channel_id);
      let totalVideos = 0;
      let totalQuota = 0;

      for (const rc of targets) {
        try {
          const { videos, quotaUsed } = await pollReferenceChannelOutliers({
            channelId: channel.id,
            refChannelId: rc.id,
            refChannelName: rc.name,
            ytChannelId: rc.yt_channel_id!,
          });
          totalQuota += quotaUsed;
          rc.last_polled_at = new Date().toISOString();
          for (const rv of videos) {
            const existingIdx = db.reference_videos.findIndex(
              (x) => x.channel_id === channel.id && x.yt_video_id === rv.yt_video_id
            );
            if (existingIdx >= 0) {
              db.reference_videos[existingIdx] = rv;
            } else {
              db.reference_videos.unshift(rv);
            }
            totalVideos++;
          }
        } catch {
          // Individual RSS feed failure doesn't break remaining channels
        }
      }

      if (totalQuota > 0) {
        db.quota_ledger.push({
          id: `ql-ref-${Date.now().toString(36)}`,
          project_ref: channel.gcp_project_ref,
          channel_id: channel.id,
          date_pt: getPacificDateString(),
          units: totalQuota,
          op: 'videos.list',
          ref: 'reference-rss-poll',
          created_at: new Date().toISOString(),
        });
      }
      saveDb(db);
      res.json({ polledChannels: targets.length, updatedVideos: totalVideos, quotaUsed: totalQuota });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '刷新参考频道失败' });
    }
  });

  app.post('/api/trends/import', (req, res) => {
    const db = loadDb();
    const { channelId, payload } = req.body ?? {};
    const parsed = TrendImportSchema.safeParse(payload);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'trendimport/1 格式校验失败' });
    }
    let added = 0;
    for (const item of parsed.data.items) {
      db.trend_signals.unshift({
        id: `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        channel_id: channelId,
        source: parsed.data.source,
        type: item.type,
        name: item.name,
        rank: item.rank,
        views: item.metric?.views ?? 0,
        growth_pct: item.metric?.growth_pct ?? 0,
        reference_only: item.type === 'sound' ? true : Boolean(item.reference_only),
        note: item.note ?? '',
        captured_at: parsed.data.captured_at,
      });
      added++;
    }
    saveDb(db);
    res.json({ addedCount: added });
  });

  // ---------------------------------------------------------------------------
  // Analytics CSV, Melodies, Channels, Cron Tick, Worker Protocol, Export
  // ---------------------------------------------------------------------------
  app.post('/api/analytics/import-csv', (req, res) => {
    const db = loadDb();
    const { channelId, csvText } = req.body ?? {};
    if (typeof csvText !== 'string' || csvText.trim().length < 10) {
      return res.status(400).json({ error: '请粘贴有效的 YouTube Studio CSV 内容' });
    }
    const parsed = parseStudioCsv(csvText, channelId);
    if (parsed.length === 0) {
      return res.status(400).json({ error: '未能解析出视频数据行，请检查表头是否包含视频标题/观看次数' });
    }
    const existingOther = db.remote_videos.filter((v) => v.channel_id !== channelId);
    const hasOnlyRealIds = parsed.every((r) => !r.yt_video_id.startsWith('YT_'));
    const existingChannelMap = new Map(
      db.remote_videos
        .filter((v) => v.channel_id === channelId && (!hasOnlyRealIds || !v.yt_video_id.startsWith('YT_')))
        .map((v) => [v.yt_video_id, v])
    );
    for (const row of parsed) {
      existingChannelMap.set(row.yt_video_id, row);
    }
    const scored = scoreChannelVideos(Array.from(existingChannelMap.values()));
    db.remote_videos = [...existingOther, ...scored];
    saveDb(db);
    res.json({ importedCount: parsed.length });
  });

  app.post('/api/melodies', (req, res) => {
    const db = loadDb();
    const parsed = MelodyEntrySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? '旋律格式校验失败' });
    }
    if (db.melodies.some((m) => m.id === parsed.data.id)) {
      return res.status(400).json({ error: `旋律 ID "${parsed.data.id}" 已存在` });
    }
    db.melodies.unshift(parsed.data);
    saveDb(db);
    res.json({ melody: parsed.data });
  });

  app.post('/api/channels', (req, res) => {
    const db = loadDb();
    const { slug, title, niche } = req.body ?? {};
    const cleanSlug = String(slug || '')
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-');
    if (!cleanSlug || cleanSlug.length < 3 || db.channels.some((c) => c.slug === cleanSlug)) {
      return res.status(400).json({ error: '频道 slug 须为 >= 3 字符且全局唯一' });
    }
    const id = `ch-${cleanSlug}`;
    const channel: Channel = {
      id,
      slug: cleanSlug,
      yt_channel_id: `UC_${cleanSlug.toUpperCase()}`,
      title: String(title || cleanSlug),
      status: 'connected',
      api_audit_verified: false,
      gcp_project_ref: 'proj-shorts-studio',
      oauth_connected: false,
      created_at: new Date().toISOString(),
    };
    const profile: ChannelProfile = {
      channel_id: id,
      locale: 'en-US',
      niche: String(niche || 'physics-simulations'),
      brand: {
        primary_color: '#0F172A',
        palette_family: 'cool',
        tone_rules: 'Curious, clean, engaging',
        forbidden_topics: [],
      },
      allowed_templates: ['melody-bounce', 'ball-sort', 'pendulum-wave', 'orbit-sync'],
      review_mode: 'L0',
      trust_level: 0,
      novelty_mode: 'block',
      daily_cap: 2,
      is_new_channel: true,
      tz: 'America/New_York',
      posting_windows: [['18:00', '21:00']],
      ai_budget_monthly_usd: 5,
    };
    db.channels.push(channel);
    db.profiles.push(profile);
    saveDb(db);
    res.json({ channel, profile });
  });

  app.patch('/api/channels/:id', (req, res) => {
    const db = loadDb();
    const channel = db.channels.find((c) => c.id === req.params.id);
    const profile = db.profiles.find((p) => p.channel_id === req.params.id);
    if (!channel || !profile) return res.status(404).json({ error: 'Channel not found' });

    const { status, api_audit_verified, review_mode, novelty_mode, daily_cap, ai_budget_monthly_usd, trust_level } =
      req.body ?? {};
    if (status && ['connected', 'paused', 'reauth_required', 'audit_pending'].includes(status)) {
      channel.status = status;
    }
    if (typeof api_audit_verified === 'boolean') {
      channel.api_audit_verified = api_audit_verified;
      if (api_audit_verified && channel.status === 'audit_pending') {
        channel.status = 'connected';
      }
    }
    if (review_mode && ['L0', 'L1', 'L2'].includes(review_mode)) profile.review_mode = review_mode;
    if (typeof trust_level === 'number') profile.trust_level = Math.max(0, Math.min(2, trust_level));
    if (novelty_mode && ['warn', 'block'].includes(novelty_mode)) profile.novelty_mode = novelty_mode;
    if (typeof daily_cap === 'number') profile.daily_cap = Math.max(1, Math.min(6, daily_cap));
    if (typeof ai_budget_monthly_usd === 'number') {
      profile.ai_budget_monthly_usd = Math.max(1, Math.min(100, ai_budget_monthly_usd));
    }

    db.audit_log.unshift({
      id: `aud-${Date.now().toString(36)}`,
      channel_id: channel.id,
      actor: 'operator@shorts-studio',
      action: 'channel_settings_updated',
      entity: channel.id,
      payload: {
        status: channel.status,
        api_audit_verified: channel.api_audit_verified,
        review_mode: profile.review_mode,
        novelty_mode: profile.novelty_mode,
      },
      at: new Date().toISOString(),
    });
    saveDb(db);
    res.json({ channel, profile, quota: computeQuotaSummary(db.quota_ledger, channel.gcp_project_ref) });
  });

  app.get('/api/channels/:id/stats', (req, res) => {
    const db = loadDb();
    const channel = db.channels.find((c) => c.id === req.params.id);
    if (!channel) return res.status(404).json({ error: '目标频道不存在' });
    res.json({
      channel: { id: channel.id, slug: channel.slug, title: channel.title },
      stats: getChannelDataStats(db, channel.id),
    });
  });

  app.delete('/api/channels/:id', (req, res) => {
    try {
      const db = loadDb();
      const purgeData = Boolean(req.body?.purge_data ?? req.query?.purge_data === 'true');
      clearAccessTokenCache(req.params.id);
      const result = deleteChannelFromDb(db, req.params.id, { purgeData });
      saveDb(db);
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '删除频道失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // 删除：创意（spec）/ 渲染（render）/ 创意池（idea），同时清理磁盘文件
  // ---------------------------------------------------------------------------
  app.delete('/api/specs/:id', (req, res) => {
    try {
      const db = loadDb();
      const result = deleteSpecCascade(db, req.params.id);
      saveDb(db);
      res.json({ ok: true, ...result, status: scanStorageArtifacts(db.storage_config, resolveDbPath(db.db_config.json_path)) });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '删除创意失败';
      res.status(msg.includes('不存在') ? 404 : 400).json({ error: msg });
    }
  });

  app.delete('/api/renders/:id', (req, res) => {
    try {
      const db = loadDb();
      const result = deleteRenderCascade(db, req.params.id);
      saveDb(db);
      res.json({ ok: true, ...result, status: scanStorageArtifacts(db.storage_config, resolveDbPath(db.db_config.json_path)) });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '删除渲染记录失败';
      res.status(msg.includes('不存在') ? 404 : 400).json({ error: msg });
    }
  });

  app.delete('/api/ideas/:id', (req, res) => {
    try {
      const db = loadDb();
      const result = deleteIdea(db, req.params.id);
      saveDb(db);
      res.json({ ok: true, ...result });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '删除创意条目失败';
      res.status(msg.includes('不存在') ? 404 : 400).json({ error: msg });
    }
  });

  /** 批量清理内置种子数据（demo/fixture），保留用户真实创作 */
  app.post('/api/maintenance/purge-seed', (req, res) => {
    try {
      const db = loadDb();
      const keepIds = new Set<string>(Array.isArray(req.body?.keep_spec_ids) ? req.body.keep_spec_ids : []);
      const seedSpecKeys = new Set([
        'mb-canon-hexagon-split-0001',
        'bs-funnel-color-filter-0002',
        'mb-ode-to-joy-triangle-grow-0003',
        'pw-harmonic-15-wave-0003',
        'os-10-planets-resonance-0004',
      ]);
      const targets = db.specs.filter((s) => seedSpecKeys.has(s.spec.spec_key) && !keepIds.has(s.id));
      let deletedFiles = 0;
      let freedBytes = 0;
      const removed: Record<string, number> = {};
      for (const spec of targets) {
        const r = deleteSpecCascade(db, spec.id);
        deletedFiles += r.deletedFiles;
        freedBytes += r.freedBytes;
        for (const [k, v] of Object.entries(r.removedRecords)) removed[k] = (removed[k] ?? 0) + v;
      }
      const seedIdeas = db.ideas.filter((i) => i.batch_id?.startsWith('batch-seed') || i.id.startsWith('idea-seed'));
      for (const idea of seedIdeas) deleteIdea(db, idea.id);
      saveDb(db);
      res.json({
        ok: true,
        purgedSpecs: targets.length,
        purgedIdeas: seedIdeas.length,
        deletedFiles,
        freedBytes,
        removedRecords: removed,
        status: scanStorageArtifacts(db.storage_config, resolveDbPath(db.db_config.json_path)),
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '清理内置数据失败' });
    }
  });

  app.get('/api/ai/models', async (req, res) => {
    try {
      const db = loadDb();
      const normalized = normalizeAiConfig(db.ai_config);
      const providerRaw = typeof req.query.provider === 'string' ? req.query.provider : normalized.provider;
      const provider =
        providerRaw === 'openai-compatible' || providerRaw === 'anthropic' ? providerRaw : 'gemini';
      const base_url =
        typeof req.query.base_url === 'string'
          ? req.query.base_url
          : normalized.providers?.[provider]?.base_url ?? (provider === normalized.provider ? normalized.base_url : '');
      const result = await fetchAvailableAiModels({ provider, base_url });
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '获取模型列表失败' });
    }
  });

  app.post('/api/ai/test', async (req, res) => {
    try {
      const db = loadDb();
      const { provider, base_url, model, thinking_level, async: runAsync = false } = req.body ?? {};
      const testCfg = normalizeAiConfig({
        ...db.ai_config,
        provider: provider ?? db.ai_config.provider,
        base_url: typeof base_url === 'string' ? base_url : db.ai_config.base_url,
        model: typeof model === 'string' ? model : db.ai_config.model,
        thinking_level: thinking_level ?? db.ai_config.thinking_level,
      });

      if (runAsync) {
        if (!resolveServerAiKey(testCfg.provider)) {
          return res.status(400).json({ error: missingProviderKeyMessage(testCfg.provider) });
        }
        const task = aiTasks.startTask(
          {
            kind: 'ai_test',
            provider: testCfg.provider,
            model: testCfg.model,
            thinking_level: testCfg.thinking_level,
          },
          () => testAiConnection(testCfg)
        );
        return res.status(202).json({
          async: true,
          taskId: task.id,
          status: task.status,
          provider: task.provider,
          model: task.model,
          thinking_level: task.thinking_level,
        });
      }

      const result = await testAiConnection(testCfg);
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'AI 接口连通性测试失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // 凭据管理：所有 key/token 都可在后台表单填写，不必再改 .env
  // ---------------------------------------------------------------------------
  app.get('/api/secrets', (_req, res) => {
    const db = loadDb();
    void db;
    const items = SECRET_LABELS.map(({ key, label, hint }) => {
      const d = describeSecret(key);
      return {
        key,
        env_name: SECRET_ENV_MAP[key],
        label,
        hint,
        configured: d.configured,
        source: d.source,
        tail: d.tail,
      };
    });
    res.json({ items });
  });

  app.patch('/api/secrets', (req, res) => {
    try {
      const db = loadDb();
      const { secrets } = req.body ?? {};
      if (!secrets || typeof secrets !== 'object') {
        return res.status(400).json({ error: '缺少 secrets 对象' });
      }
      db.secrets = applySecretPatch(db.secrets ?? {}, secrets);
      const changed = Object.keys(secrets).filter((k) => SECRET_ENV_MAP[k as SecretKey]);
      db.audit_log.unshift({
        id: `aud-${Date.now().toString(36)}`,
        channel_id: db.channels[0]?.id ?? 'ch-physics-music',
        actor: 'operator@shorts-studio',
        action: 'secrets_updated',
        entity: 'secrets',
        payload: { changed_keys: changed },
        at: new Date().toISOString(),
      });
      saveDb(db);
      const items = SECRET_LABELS.map(({ key, label, hint }) => {
        const d = describeSecret(key);
        return {
          key,
          env_name: SECRET_ENV_MAP[key],
          label,
          hint,
          configured: d.configured,
          source: d.source,
          tail: d.tail,
        };
      });
      res.json({ ok: true, changed, items });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '保存凭据失败' });
    }
  });

  app.delete('/api/secrets/:key', (req, res) => {
    try {
      const key = req.params.key as SecretKey;
      if (!SECRET_ENV_MAP[key]) return res.status(400).json({ error: '未知的凭据字段' });
      const db = loadDb();
      const next = { ...(db.secrets ?? {}) };
      next[key] = '';
      db.secrets = next;
      db.audit_log.unshift({
        id: `aud-${Date.now().toString(36)}`,
        channel_id: db.channels[0]?.id ?? 'ch-physics-music',
        actor: 'operator@shorts-studio',
        action: 'secret_cleared',
        entity: key,
        payload: {},
        at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '清除凭据失败' });
    }
  });

  app.patch('/api/ai-config', (req, res) => {
    const db = loadDb();
    const { provider, base_url, model, thinking_level, providers, prompts } = req.body ?? {};
    if (typeof base_url === 'string' && base_url.trim()) {
      try {
        const parsed = new URL(base_url.trim());
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          return res.status(400).json({ error: 'Base URL 必须使用 http:// 或 https://' });
        }
      } catch {
        return res.status(400).json({ error: 'Base URL 格式无效，请输入完整网址（例如 https://api.openai.com/v1）' });
      }
    }
    const prev = normalizeAiConfig(db.ai_config);
    const nextProvider: AiProviderType =
      provider === 'openai-compatible' || provider === 'anthropic' || provider === 'gemini'
        ? provider
        : prev.provider;
    const prevSlot = prev.providers?.[nextProvider];
    db.ai_config = normalizeAiConfig({
      provider: nextProvider,
      base_url: typeof base_url === 'string' ? base_url : prevSlot?.base_url ?? '',
      model: typeof model === 'string' && model.trim() ? model : prevSlot?.model ?? prev.model,
      thinking_level: thinking_level ?? prevSlot?.thinking_level ?? prev.thinking_level,
      providers: {
        ...(prev.providers ?? {}),
        ...(providers && typeof providers === 'object' ? providers : {}),
      },
      prompts: {
        specgen_system: prompts?.specgen_system ?? prev.prompts.specgen_system,
        next_episode: prompts?.next_episode ?? prev.prompts.next_episode,
        comment_reply: prompts?.comment_reply ?? prev.prompts.comment_reply,
        metadata_rewrite: prompts?.metadata_rewrite ?? prev.prompts.metadata_rewrite,
      },
    });
    db.audit_log.unshift({
      id: `aud-${Date.now().toString(36)}`,
      channel_id: db.channels[0]?.id ?? 'ch-physics-music',
      actor: 'operator@shorts-studio',
      action: 'ai_config_updated',
      entity: db.ai_config.provider,
      payload: {
        provider: db.ai_config.provider,
        model: db.ai_config.model,
        thinking_level: db.ai_config.thinking_level,
        has_base_url: Boolean(db.ai_config.base_url),
      },
      at: new Date().toISOString(),
    });
    saveDb(db);
    res.json({ ai_config: db.ai_config });
  });

  // ---------------------------------------------------------------------------
  // Storage, Cache Cleanup & Database Adapter APIs
  // ---------------------------------------------------------------------------
  app.get('/api/storage/status', (_req, res) => {
    const db = loadDb();
    const summary = scanStorageArtifacts(db.storage_config, resolveDbPath(db.db_config.json_path));
    res.json(summary);
  });

  app.patch('/api/storage-config', (req, res) => {
    try {
      const db = loadDb();
      const { storage_config, db_config } = req.body ?? {};
      if (storage_config?.s3_endpoint) {
        new URL(String(storage_config.s3_endpoint).trim());
      }
      if (storage_config?.webdav_url) {
        new URL(String(storage_config.webdav_url).trim());
      }
      db.storage_config = normalizeStorageConfig({ ...db.storage_config, ...(storage_config ?? {}) });
      db.db_config = normalizeDbConfig({ ...db.db_config, ...(db_config ?? {}) });
      resolveMediaDirectories(db.storage_config);

      db.audit_log.unshift({
        id: `aud-${Date.now().toString(36)}`,
        channel_id: db.channels[0]?.id ?? 'ch-physics-music',
        actor: 'operator@shorts-studio',
        action: 'storage_config_updated',
        entity: db.storage_config.driver,
        payload: { driver: db.storage_config.driver, local_dir: db.storage_config.local_dir },
        at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({
        storage_config: db.storage_config,
        db_config: db.db_config,
        status: scanStorageArtifacts(db.storage_config, resolveDbPath(db.db_config.json_path)),
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '存储配置格式无效' });
    }
  });

  app.post('/api/storage/test', async (req, res) => {
    try {
      const db = loadDb();
      const candidate = normalizeStorageConfig({ ...db.storage_config, ...(req.body ?? {}) });
      const result = await testStorageConnection(candidate);
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '存储连接测试失败' });
    }
  });

  app.post('/api/storage/cleanup', (req, res) => {
    try {
      const db = loadDb();
      const { scope = 'cache', relPath } = req.body ?? {};
      if (!['cache', 'expired_cache', 'published_renders', 'all_media', 'single_file'].includes(scope)) {
        return res.status(400).json({ error: '无效的清理范围' });
      }
      const publishedRenderIds = new Set(
        db.videos.filter((v) => v.state === 'published' || v.state === 'withdrawn').map((v) => v.render_id)
      );
      const cleaned = cleanupStorageArtifacts({
        cfg: db.storage_config,
        scope,
        relPath: typeof relPath === 'string' ? relPath : undefined,
        publishedRenderIds,
      });
      db.audit_log.unshift({
        id: `aud-${Date.now().toString(36)}`,
        channel_id: db.channels[0]?.id ?? 'ch-physics-music',
        actor: 'operator@shorts-studio',
        action: 'storage_cleaned',
        entity: scope,
        payload: cleaned,
        at: new Date().toISOString(),
      });
      saveDb(db);
      res.json({
        ...cleaned,
        status: scanStorageArtifacts(db.storage_config, resolveDbPath(db.db_config.json_path)),
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '清理失败' });
    }
  });

  app.post('/api/cron/tick', async (req, res) => {
    const db = loadDb();
    const summary = runCronTick(db);
    const cacheClean = cleanupStorageArtifacts({ cfg: db.storage_config, scope: 'expired_cache' });
    let autoReplenishedCount = 0;
    const replenishWarnings: string[] = [];

    const shouldAutoReplenish =
      req.body?.autoReplenish !== false && Boolean(resolveServerAiKey(db.ai_config.provider));
    if (shouldAutoReplenish && summary.lowPoolChannels.length > 0) {
      const monthPrefix = new Date().toISOString().slice(0, 7);
      for (const slug of summary.lowPoolChannels) {
        const ch = db.channels.find((c) => c.slug === slug);
        const profile = ch ? db.profiles.find((p) => p.channel_id === ch.id) : undefined;
        if (!ch || !profile) continue;
        const spend = db.ai_calls
          .filter((a) => a.channel_id === ch.id && a.created_at.startsWith(monthPrefix))
          .reduce((sum, a) => sum + a.cost_usd, 0);
        if (spend >= profile.ai_budget_monthly_usd) {
          replenishWarnings.push(`${slug}: AI 月预算已熔断 ($${spend.toFixed(2)}/$${profile.ai_budget_monthly_usd})`);
          continue;
        }
        try {
          const history = db.specs.filter((s) => s.channel_id === ch.id);
          const melodies = db.melodies.filter((m) => !m.channel_id || m.channel_id === ch.id);
          const remoteVideos = db.remote_videos.filter((v) => v.channel_id === ch.id);
          const generated = await generateSpecBatchWithGemini({
            channel: ch,
            profile,
            melodies,
            history,
            remoteVideos,
            count: 2,
            currentMonthSpendUsd: spend,
            aiConfig: db.ai_config,
          });
          db.ai_calls.unshift({
            id: `ai-auto-${Date.now().toString(36)}`,
            channel_id: ch.id,
            purpose: 'specgen',
            model: generated.model,
            tokens_in: generated.tokensIn,
            tokens_out: generated.tokensOut,
            cost_usd: generated.costUsd,
            created_at: new Date().toISOString(),
          });
          const { created } = ingestGeneratedSpecs(db, ch.id, generated.specs);
          autoReplenishedCount += created.length;
        } catch (err: unknown) {
          replenishWarnings.push(`${slug}: ${err instanceof Error ? err.message : '自动补货跳过'}`);
        }
      }
    }

    saveDb(db);

    const autoSyncedChannels: Array<{ channelId: string; syncedCount: number }> = [];
    for (const ch of db.channels) {
      if (isChannelSyncDue(ch)) {
        try {
          const syncOut = await executeChannelRemoteSync(ch.id, 'scheduled');
          autoSyncedChannels.push({ channelId: ch.id, syncedCount: syncOut.syncedCount });
        } catch (err: unknown) {
          replenishWarnings.push(`${ch.slug} sync: ${err instanceof Error ? err.message : '同步失败'}`);
        }
      }
    }

    res.json({
      ok: true,
      ...summary,
      cacheCleaned: cacheClean.deletedCount,
      autoReplenishedCount,
      autoSyncedChannels,
      replenishWarnings,
    });
  });

  app.post('/api/worker/claim', (req, res) => {
    const db = loadDb();
    const job = db.jobs.find((j) => j.type === 'render' && j.status === 'queued');
    if (!job) return res.json({ job: null });
    job.status = 'running';
    job.attempts += 1;
    job.updated_at = new Date().toISOString();
    saveDb(db);
    res.json({ job, worker: req.body?.worker ?? 'external-worker' });
  });

  app.post('/api/worker/complete', (req, res) => {
    const signature = req.header('x-worker-signature');
    if (signature && !verifyWorkerSignature(req.body ?? {}, signature)) {
      return res.status(401).json({ error: 'Worker HMAC 签名无效' });
    }
    const db = loadDb();
    const { job_id } = req.body ?? {};
    const job = db.jobs.find((j) => j.id === job_id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    job.status = 'completed';
    job.updated_at = new Date().toISOString();
    saveDb(db);
    res.json({ ok: true, job });
  });

  app.post('/api/worker/fail', (req, res) => {
    const signature = req.header('x-worker-signature');
    if (signature && !verifyWorkerSignature(req.body ?? {}, signature)) {
      return res.status(401).json({ error: 'Worker HMAC 签名无效' });
    }
    const db = loadDb();
    const { job_id, reason_code = 'render_error' } = req.body ?? {};
    const job = db.jobs.find((j) => j.id === job_id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    job.error_code = String(reason_code);
    job.status = job.attempts < job.max_attempts ? 'queued' : 'failed';
    job.updated_at = new Date().toISOString();
    saveDb(db);
    res.json({ ok: true, job });
  });

  app.get('/api/export', (_req, res) => {
    const db = loadDb();
    res.json(buildSanitizedSnapshot(db));
  });

  app.post('/api/export-vault', (req, res) => {
    try {
      const db = loadDb();
      const { passphrase } = req.body ?? {};
      const { envelope, warnings } = encryptVaultFromDb(db, passphrase);
      res.json({ ok: true, envelope, warnings });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '导出加密完整备份失败' });
    }
  });

  app.post('/api/import-merge', express.json({ limit: '15mb' }), (req, res) => {
    try {
      const db = loadDb();
      const { snapshot, dry_run = false, passphrase, restore_credentials = true } = req.body ?? {};
      const payload = snapshot ?? req.body;
      if (isEncryptedVaultPayload(payload)) {
        if (typeof passphrase !== 'string' || !passphrase.trim()) {
          return res.status(400).json({
            needs_passphrase: true,
            meta: payload.meta ?? null,
            error: '该文件为口令加密完整备份（含凭据与 OAuth），请输入导出时设置的备份口令',
          });
        }
        const { summary } = mergeEncryptedVault(db, payload, passphrase, {
          dryRun: Boolean(dry_run),
          restoreCredentials: restore_credentials !== false,
        });
        if (!dry_run) {
          saveDb(db);
        }
        return res.json({ ok: true, summary });
      }

      const { summary } = mergeWorkspaceSnapshot(db, payload, { dryRun: Boolean(dry_run) });
      if (!dry_run) {
        saveDb(db);
      }
      res.json({ ok: true, summary });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : '合并工作台数据快照失败' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  let autoSyncTickRunning = false;
  const runDueAutoSyncs = async () => {
    if (autoSyncTickRunning) return;
    autoSyncTickRunning = true;
    try {
      const db = loadDb();
      const now = new Date();
      for (const ch of db.channels) {
        if (!isChannelSyncDue(ch, now)) continue;
        try {
          await executeChannelRemoteSync(ch.id, 'scheduled');
        } catch {
          // Recorded on ch.sync_schedule.last_auto_sync_error
        }
      }
      const apDb = loadDb();
      const apNow = new Date();
      for (const ch of apDb.channels) {
        const profile = apDb.profiles.find((p) => p.channel_id === ch.id);
        if (!isChannelAutopilotDue(ch, profile, apNow)) continue;
        try {
          await executeChannelAutopilot(ch.id, 'scheduled');
        } catch {
          // Recorded on profile.autopilot.last_run_error
        }
      }
    } finally {
      autoSyncTickRunning = false;
    }
  };

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Shorts Studio control plane running on http://localhost:${PORT}`);
    setTimeout(() => void runDueAutoSyncs(), 15_000).unref();
    setInterval(() => void runDueAutoSyncs(), 60_000).unref();
  });
}

startServer();
