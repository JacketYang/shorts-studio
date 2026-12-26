import fs from 'node:fs';
import { classifySeriesTag, median } from '../domain/analytics.ts';
import { sanitizeYoutubeSnippet, sanitizeYoutubeText } from '../domain/metadata-guard.ts';
import { decryptSecret, signOAuthState } from './crypto.ts';
import type { CommentRecord, ReferenceVideoRecord, RemoteVideo, VideoRecord } from '../domain/types.ts';
import { resolveSecret } from './secrets.ts';

export const YOUTUBE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
];

export function isYoutubeOAuthConfigured(): boolean {
  const cid = resolveSecret('google_client_id');
  const csec = resolveSecret('google_client_secret');
  return Boolean(cid && csec && !cid.startsWith('MY_') && !csec.startsWith('MY_'));
}

export function isYoutubeApiKeyConfigured(): boolean {
  const key = resolveSecret('youtube_api_key');
  return Boolean(key && !key.startsWith('MY_'));
}

export function getAppBaseUrl(): string {
  const rawBase =
    process.env.APP_URL ||
    // 未配置 APP_URL 时，尝试从运行环境推断当前访问地址，避免静默回退到错误的域名
    (process.env.INSTABOX_PORT_URL ||
      (process.env.HOSTNAME ? `https://3000-${process.env.HOSTNAME.replace(/^instabox-/, '')}.instabox.tech` : '') ) ||
    'http://localhost:3000';
  const trimmed = rawBase.replace(/\/+$/, '');
  return trimmed.startsWith('http://') && !trimmed.includes('localhost')
    ? trimmed.replace(/^http:\/\//, 'https://')
    : trimmed;
}

/**
 * Constructs an HTTPS redirect URI strictly matching APP_URL (per AI Studio iframe/OAuth requirements).
 */
export function getYoutubeRedirectUri(): string {
  return `${getAppBaseUrl()}/api/auth/youtube/callback`;
}

export function buildYoutubeAuthUrl(channelId: string): { url: string; redirectUri: string } {
  const clientId = resolveSecret('google_client_id');
  if (!clientId || clientId.startsWith('MY_')) {
    throw new Error('未配置 GOOGLE_CLIENT_ID');
  }
  const redirectUri = getYoutubeRedirectUri();
  const state = signOAuthState({ channelId, ts: Date.now() });
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: YOUTUBE_OAUTH_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'select_account consent',
    include_granted_scopes: 'true',
    state,
  });
  return {
    url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    redirectUri,
  };
}

export async function exchangeCodeForYoutubeTokens(code: string): Promise<{
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}> {
  const clientId = resolveSecret('google_client_id')!;
  const clientSecret = resolveSecret('google_client_secret')!;
  const redirectUri = getYoutubeRedirectUri();

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
  });

  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.error_description || data.error || 'OAuth token 换取失败'));
  }
  return {
    access_token: String(data.access_token),
    refresh_token: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
    expires_in: Number(data.expires_in ?? 3600),
    scope: typeof data.scope === 'string' ? data.scope : undefined,
  };
}

// In-memory short-lived access token cache (refresh tokens stay encrypted at rest)
const accessTokenCache = new Map<string, { token: string; expiresAt: number }>();

export class YoutubeAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function getValidAccessTokenForChannel(
  channelId: string,
  encryptedRefreshToken: string
): Promise<string> {
  const cached = accessTokenCache.get(channelId);
  // Refresh 5 minutes before expiration (docs 06 §2)
  if (cached && cached.expiresAt - Date.now() > 5 * 60 * 1000) {
    return cached.token;
  }

  const refreshToken = decryptSecret(encryptedRefreshToken);
  const clientId = resolveSecret('google_client_id')!;
  const clientSecret = resolveSecret('google_client_secret')!;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });

  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const errCode = String(data.error || 'refresh_failed');
    if (errCode === 'invalid_grant' || res.status === 401) {
      throw new YoutubeAuthError('invalid_grant', 'YouTube 刷新令牌已失效 (invalid_grant)，需重新授权');
    }
    throw new Error(String(data.error_description || errCode));
  }

  const token = String(data.access_token);
  const expiresIn = Number(data.expires_in ?? 3600);
  accessTokenCache.set(channelId, { token, expiresAt: Date.now() + expiresIn * 1000 });
  return token;
}

export function clearAccessTokenCache(channelId: string): void {
  accessTokenCache.delete(channelId);
}

export async function fetchAuthorizedYoutubeChannel(accessToken: string): Promise<{
  yt_channel_id: string;
  title: string;
  uploads_playlist_id: string | null;
}> {
  const res = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet,contentDetails&mine=true',
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const data = (await res.json()) as {
    items?: Array<{
      id: string;
      snippet?: { title?: string };
      contentDetails?: { relatedPlaylists?: { uploads?: string } };
    }>;
    error?: { message?: string };
  };
  if (!res.ok || !data.items || data.items.length === 0) {
    throw new Error(data.error?.message ?? '未找到授权的 YouTube 频道（请确认选择了拥有频道的品牌账号）');
  }
  const ch = data.items[0];
  return {
    yt_channel_id: ch.id,
    title: ch.snippet?.title ?? 'YouTube Channel',
    uploads_playlist_id: ch.contentDetails?.relatedPlaylists?.uploads ?? null,
  };
}

function parseIso8601Duration(iso: string): number {
  const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return 0;
  return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
}

export interface YoutubeVideoAnalyticsMetrics {
  videoId: string;
  views: number;
  engagedViews?: number;
  estimatedMinutesWatched: number;
  averageViewDuration: number;
  averageViewPercentage: number;
  likes: number;
  comments: number;
  shares: number;
  subscribersGained: number;
  subscribersLost: number;
}

export function parseYoutubeAnalyticsReport(payload: unknown): Map<string, YoutubeVideoAnalyticsMetrics> {
  const map = new Map<string, YoutubeVideoAnalyticsMetrics>();
  if (!payload || typeof payload !== 'object') return map;
  const obj = payload as {
    columnHeaders?: Array<{ name?: string }>;
    rows?: Array<Array<string | number>>;
  };
  const headers = (obj.columnHeaders ?? []).map((h) => String(h.name ?? '').trim());
  const rows = Array.isArray(obj.rows) ? obj.rows : [];
  if (headers.length === 0 || rows.length === 0) return map;

  const idx = (name: string) => headers.indexOf(name);
  const idxVideo = idx('video');
  if (idxVideo < 0) return map;

  const numAt = (row: Array<string | number>, col: number) => {
    if (col < 0) return 0;
    const n = Number(row[col] ?? 0);
    return Number.isFinite(n) ? n : 0;
  };

  const iViews = idx('views');
  const iEngaged = idx('engagedViews');
  const iMins = idx('estimatedMinutesWatched');
  const iAvgDur = idx('averageViewDuration');
  const iAvgPct = idx('averageViewPercentage');
  const iLikes = idx('likes');
  const iComments = idx('comments');
  const iShares = idx('shares');
  const iSubGain = idx('subscribersGained');
  const iSubLoss = idx('subscribersLost');

  for (const row of rows) {
    const videoId = String(row[idxVideo] ?? '').trim();
    if (!videoId) continue;
    const entry: YoutubeVideoAnalyticsMetrics = {
      videoId,
      views: numAt(row, iViews),
      estimatedMinutesWatched: numAt(row, iMins),
      averageViewDuration: numAt(row, iAvgDur),
      averageViewPercentage: numAt(row, iAvgPct),
      likes: numAt(row, iLikes),
      comments: numAt(row, iComments),
      shares: numAt(row, iShares),
      subscribersGained: numAt(row, iSubGain),
      subscribersLost: numAt(row, iSubLoss),
    };
    if (iEngaged >= 0 && row[iEngaged] !== undefined && row[iEngaged] !== null) {
      entry.engagedViews = numAt(row, iEngaged);
    }
    map.set(videoId, entry);
  }
  return map;
}

export function parseYoutubeRetentionCurve(
  payload: unknown
): Array<{ ratio: number; watch_ratio: number }> | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const obj = payload as {
    columnHeaders?: Array<{ name?: string }>;
    rows?: Array<Array<string | number>>;
  };
  const headers = (obj.columnHeaders ?? []).map((h) => String(h.name ?? '').trim());
  const rows = Array.isArray(obj.rows) ? obj.rows : [];
  const iRatio = headers.indexOf('elapsedVideoTimeRatio');
  const iWatch = headers.indexOf('audienceWatchRatio');
  if (iRatio < 0 || iWatch < 0 || rows.length === 0) return undefined;

  const points: Array<{ ratio: number; watch_ratio: number }> = [];
  for (const r of rows) {
    const ratio = Number(r[iRatio]);
    const watch = Number(r[iWatch]);
    if (Number.isFinite(ratio) && Number.isFinite(watch)) {
      points.push({ ratio: Number(ratio.toFixed(2)), watch_ratio: Number(watch.toFixed(3)) });
    }
  }
  if (points.length === 0) return undefined;
  // Sample down to <= 12 key checkpoints so payloads stay compact
  if (points.length <= 12) return points;
  const sampled: Array<{ ratio: number; watch_ratio: number }> = [];
  for (let i = 0; i < 11; i++) {
    const pos = Math.round((i / 10) * (points.length - 1));
    sampled.push(points[pos]);
  }
  return sampled;
}

export function parseAnalyticsWarning(rawWarning?: string): {
  warning?: string;
  enableUrl?: string;
  needsReauth?: boolean;
} {
  if (!rawWarning) return {};
  const urlMatch = rawWarning.match(/https:\/\/console\.(?:developers|cloud)\.google\.com\/[^\s)]+/);
  const enableUrl = urlMatch?.[0];
  if (
    /has not been used in project|is disabled/i.test(rawWarning) &&
    /youtubeanalytics\.googleapis\.com/i.test(rawWarning)
  ) {
    const projMatch = rawWarning.match(/project\s+(\d+)/i);
    const proj = projMatch?.[1] ? `（GCP 项目 ${projMatch[1]}）` : '';
    return {
      warning: `Google Cloud 项目尚未启用 YouTube Analytics API${proj}，启用后等待 1~2 分钟再重试同步即可`,
      enableUrl,
    };
  }
  if (/insufficient|permission|scope|unauthorized/i.test(rawWarning) || /HTTP 401|HTTP 403/.test(rawWarning)) {
    return {
      warning: `当前 YouTube 授权缺少 Analytics 读取权限，请前往「频道与设置」重新授权一次频道`,
      needsReauth: true,
    };
  }
  return { warning: rawWarning, enableUrl };
}

async function fetchYoutubeAnalyticsByVideoIds(params: {
  accessToken: string;
  videoIds: string[];
  startDate: string;
  endDate: string;
}): Promise<{
  metricsByVideoId: Map<string, YoutubeVideoAnalyticsMetrics>;
  source: 'youtube_analytics_v2' | 'unavailable';
  warning?: string;
  enableUrl?: string;
  needsReauth?: boolean;
}> {
  const combined = new Map<string, YoutubeVideoAnalyticsMetrics>();
  if (params.videoIds.length === 0) {
    return { metricsByVideoId: combined, source: 'youtube_analytics_v2' };
  }

  const fullMetrics =
    'views,engagedViews,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained,subscribersLost';
  const fallbackMetrics =
    'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained,subscribersLost';

  let lastWarning: string | undefined;
  for (let offset = 0; offset < params.videoIds.length; offset += 50) {
    const batch = params.videoIds.slice(offset, offset + 50);
    const runQuery = async (metricsStr: string) => {
      const url = new URL('https://youtubeanalytics.googleapis.com/v2/reports');
      url.searchParams.set('ids', 'channel==MINE');
      url.searchParams.set('startDate', params.startDate);
      url.searchParams.set('endDate', params.endDate);
      url.searchParams.set('dimensions', 'video');
      url.searchParams.set('metrics', metricsStr);
      url.searchParams.set('filters', `video==${batch.join(',')}`);
      const res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${params.accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: res.ok, status: res.status, json };
    };

    try {
      let resp = await runQuery(fullMetrics);
      if (!resp.ok && resp.status === 400) {
        resp = await runQuery(fallbackMetrics);
      }
      if (!resp.ok) {
        lastWarning = resp.json?.error?.message ?? `YouTube Analytics HTTP ${resp.status}`;
        continue;
      }
      const parsed = parseYoutubeAnalyticsReport(resp.json);
      for (const [k, v] of parsed.entries()) {
        combined.set(k, v);
      }
    } catch (err) {
      lastWarning = err instanceof Error ? err.message : 'Analytics API 请求超时';
    }
  }

  const parsedWarn = parseAnalyticsWarning(lastWarning);
  return {
    metricsByVideoId: combined,
    source: combined.size > 0 || !lastWarning ? 'youtube_analytics_v2' : 'unavailable',
    warning: parsedWarn.warning,
    enableUrl: parsedWarn.enableUrl,
    needsReauth: parsedWarn.needsReauth,
  };
}

async function fetchYoutubeRetentionCurve(params: {
  accessToken: string;
  videoId: string;
  startDate: string;
  endDate: string;
}): Promise<Array<{ ratio: number; watch_ratio: number }> | undefined> {
  try {
    const url = new URL('https://youtubeanalytics.googleapis.com/v2/reports');
    url.searchParams.set('ids', 'channel==MINE');
    url.searchParams.set('startDate', params.startDate);
    url.searchParams.set('endDate', params.endDate);
    url.searchParams.set('dimensions', 'elapsedVideoTimeRatio');
    url.searchParams.set('metrics', 'audienceWatchRatio');
    url.searchParams.set('filters', `video==${params.videoId}`);
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${params.accessToken}` },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return undefined;
    const json = await res.json().catch(() => null);
    return parseYoutubeRetentionCurve(json);
  } catch {
    return undefined;
  }
}

export async function syncRemoteVideosFromYoutubeApi(params: {
  channelId: string;
  accessToken: string;
  maxResults?: number;
}): Promise<{
  videos: RemoteVideo[];
  quotaUsed: number;
  analyticsMatchedCount: number;
  analyticsSource: 'youtube_analytics_v2' | 'data_api_only';
  analyticsWarning?: string;
  analyticsEnableUrl?: string;
  analyticsNeedsReauth?: boolean;
}> {
  let quotaUsed = 0;
  const chInfo = await fetchAuthorizedYoutubeChannel(params.accessToken);
  quotaUsed += 1;
  if (!chInfo.uploads_playlist_id) {
    return {
      videos: [],
      quotaUsed,
      analyticsMatchedCount: 0,
      analyticsSource: 'data_api_only',
    };
  }

  const max = Math.min(50, params.maxResults ?? 45);
  const plRes = await fetch(
    `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(
      chInfo.uploads_playlist_id
    )}&maxResults=${max}`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } }
  );
  const plData = (await plRes.json()) as {
    items?: Array<{ contentDetails?: { videoId?: string } }>;
    error?: { message?: string };
  };
  quotaUsed += 1;
  if (!plRes.ok) {
    throw new Error(plData.error?.message ?? '读取 uploads 播放列表失败');
  }

  const ids = (plData.items ?? [])
    .map((i) => i.contentDetails?.videoId)
    .filter((id): id is string => Boolean(id));
  if (ids.length === 0) {
    return {
      videos: [],
      quotaUsed,
      analyticsMatchedCount: 0,
      analyticsSource: 'data_api_only',
    };
  }

  const vidRes = await fetch(
    `https://www.googleapis.com/youtube/v3/videos?part=snippet,status,contentDetails,statistics&id=${ids.join(',')}`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } }
  );
  const vidData = (await vidRes.json()) as {
    items?: Array<{
      id: string;
      snippet?: { title?: string; publishedAt?: string };
      status?: { privacyStatus?: 'public' | 'unlisted' | 'private' };
      contentDetails?: { duration?: string };
      statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
    }>;
    error?: { message?: string };
  };
  quotaUsed += 1;
  if (!vidRes.ok) {
    throw new Error(vidData.error?.message ?? '获取视频统计详情失败');
  }

  // Pull real retention, averageViewPercentage, shares, subscribersGained/Lost & engagedViews from YouTube Analytics API v2
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
  const analyticsRes = await fetchYoutubeAnalyticsByVideoIds({
    accessToken: params.accessToken,
    videoIds: ids,
    startDate,
    endDate,
  });

  const nowIso = new Date().toISOString();
  let analyticsMatchedCount = 0;

  const remoteVideos: RemoteVideo[] = (vidData.items ?? []).map((item) => {
    const title = item.snippet?.title ?? item.id;
    const dataApiViews = Number(item.statistics?.viewCount ?? 0);
    const dur = parseIso8601Duration(item.contentDetails?.duration ?? 'PT25S');
    const isLegacy = /[\u4e00-\u9fa5]/.test(title) || dur > 180;
    const ana = analyticsRes.metricsByVideoId.get(item.id);
    if (ana) analyticsMatchedCount++;

    const views = ana ? Math.max(dataApiViews, ana.views) : dataApiViews;
    const hasRealEngaged = Boolean(ana && typeof ana.engagedViews === 'number' && views > 0);
    const engaged = hasRealEngaged
      ? Math.round(ana!.engagedViews!)
      : Math.round(views * 0.45);
    const stayedPct = hasRealEngaged
      ? Number(Math.min(100, (ana!.engagedViews! / views) * 100).toFixed(1))
      : views > 0
        ? 45.0
        : 0;
    const avgViewPct =
      ana && ana.averageViewPercentage > 0 ? Number(ana.averageViewPercentage.toFixed(1)) : 80;
    const avgViewSec =
      ana && ana.averageViewDuration > 0 ? Math.round(ana.averageViewDuration) : Math.round(dur * 0.8);
    const watchHours = ana
      ? Number((ana.estimatedMinutesWatched / 60).toFixed(2))
      : Number(((views * dur * 0.8) / 3600).toFixed(2));

    return {
      id: `rv-${params.channelId}-${item.id}`,
      channel_id: params.channelId,
      yt_video_id: item.id,
      title,
      published_at: item.snippet?.publishedAt ?? nowIso,
      privacy: item.status?.privacyStatus ?? 'private',
      duration_sec: dur,
      is_legacy: isLegacy,
      series_tag: classifySeriesTag(title, isLegacy),
      views,
      engaged_views: engaged,
      avg_view_pct: avgViewPct,
      avg_view_sec: avgViewSec,
      stayed_to_watch_pct: stayedPct,
      stayed_is_estimated: !hasRealEngaged,
      likes: Math.max(Number(item.statistics?.likeCount ?? 0), ana?.likes ?? 0),
      comments: Math.max(Number(item.statistics?.commentCount ?? 0), ana?.comments ?? 0),
      shares: ana?.shares ?? 0,
      subs_gained: ana?.subscribersGained ?? 0,
      subs_lost: ana?.subscribersLost ?? 0,
      watch_hours: watchHours,
      last_synced: nowIso,
    };
  });

  // Fetch audience retention curves for the top 3 non-legacy videos when Analytics is active
  if (analyticsMatchedCount > 0) {
    const topIds = [...remoteVideos]
      .filter((v) => !v.is_legacy && v.views >= 100)
      .sort((a, b) => b.views - a.views)
      .slice(0, 3);
    await Promise.all(
      topIds.map(async (rv) => {
        const curve = await fetchYoutubeRetentionCurve({
          accessToken: params.accessToken,
          videoId: rv.yt_video_id,
          startDate,
          endDate,
        });
        if (curve && curve.length > 0) {
          rv.retention_curve = curve;
        }
      })
    );
  }

  return {
    videos: remoteVideos,
    quotaUsed,
    analyticsMatchedCount,
    analyticsSource: analyticsMatchedCount > 0 ? 'youtube_analytics_v2' : 'data_api_only',
    analyticsWarning: analyticsRes.warning,
    analyticsEnableUrl: analyticsRes.enableUrl,
    analyticsNeedsReauth: analyticsRes.needsReauth,
  };
}

/**
 * 上传时的发布模式。
 *
 * 两种模式都由 YouTube 后台负责，服务器不跑任何定时器：
 *
 * - `public_now`：直接以 public 上传，立刻公开。
 *   官方文档：videos.insert 不写 privacyStatus 时默认就是 public，
 *   且"未通过审计的 API 项目上传的视频不受 private 限制"。
 *
 * - `scheduled`：以 private 上传并带 publishAt，由 YouTube 到点自动转 public。
 *   官方硬约束：publishAt 只能在 privacyStatus=private 时设置；
 *   若传 public + publishAt，API 会直接报错。
 */
export type UploadPublishMode =
  | { kind: 'public_now' }
  | { kind: 'scheduled'; publishAt: string };

export async function resumableUploadVideoToYoutube(params: {
  accessToken: string;
  mp4Path: string;
  video: VideoRecord;
  tags: string[];
  categoryId: string;
  madeForKids: boolean;
  containsSyntheticMedia: boolean;
  defaultLanguage: string;
  /** 发布模式；缺省时沿用旧行为（private + video.scheduled_at） */
  publishMode?: UploadPublishMode;
}): Promise<{ ytVideoId: string; privacyStatus: 'private' | 'unlisted' | 'public'; publishAt: string | null }> {
  const fileBuf = fs.readFileSync(params.mp4Path);

  const mode: UploadPublishMode = params.publishMode ?? {
    kind: 'scheduled',
    publishAt: params.video.scheduled_at,
  };

  // 构造 status 块。分两条互斥的路径，避免把 public 和 publishAt 一起发出去。
  const status: Record<string, unknown> = {
    selfDeclaredMadeForKids: params.madeForKids,
    containsSyntheticMedia: params.containsSyntheticMedia,
  };
  if (mode.kind === 'public_now') {
    status.privacyStatus = 'public';
  } else {
    const when = new Date(mode.publishAt);
    if (Number.isNaN(when.getTime())) {
      throw new Error(`publishAt 时间格式无效：${mode.publishAt}`);
    }
    status.privacyStatus = 'private';
    status.publishAt = when.toISOString();
  }

  const cleanSnippet = sanitizeYoutubeSnippet({
    title: params.video.title,
    description: params.video.description,
    tags: params.tags,
  });

  const metadata = {
    snippet: {
      title: cleanSnippet.title,
      description: cleanSnippet.description,
      tags: cleanSnippet.tags.slice(0, 12),
      categoryId: params.categoryId || '24',
      defaultLanguage: params.defaultLanguage || 'en',
      defaultAudioLanguage: params.defaultLanguage || 'en',
    },
    status,
  };

  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(fileBuf.byteLength),
        'X-Upload-Content-Type': 'video/mp4',
      },
      body: JSON.stringify(metadata),
    }
  );

  if (!initRes.ok) {
    const errBody = await initRes.text();
    if (errBody.includes('quotaExceeded')) {
      throw new YoutubeAuthError('quotaExceeded', 'YouTube API 日配额已耗尽 (quotaExceeded)');
    }
    if (errBody.includes('uploadLimitExceeded')) {
      throw new YoutubeAuthError('uploadLimitExceeded', '该频道今日上传数已达 YouTube 平台限制');
    }
    throw new Error(`初始化可续传上传失败 (${initRes.status}): ${errBody.slice(0, 600)}`);
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw new Error('YouTube 未返回 resumable upload Location URL');
  }

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Length': String(fileBuf.byteLength),
      'Content-Type': 'video/mp4',
    },
    body: fileBuf,
  });

  const putData = (await putRes.json()) as {
    id?: string;
    status?: { privacyStatus?: 'private' | 'unlisted' | 'public' };
    error?: { message?: string };
  };
  if (!putRes.ok || !putData.id) {
    throw new Error(putData.error?.message ?? `上传视频分片失败 (${putRes.status})`);
  }

  return {
    ytVideoId: putData.id,
    privacyStatus: putData.status?.privacyStatus ?? (mode.kind === 'public_now' ? 'public' : 'private'),
    publishAt: mode.kind === 'scheduled' ? mode.publishAt : null,
  };
}

export async function uploadThumbnailToYoutube(params: {
  accessToken: string;
  ytVideoId: string;
  imagePath: string;
  contentType?: 'image/jpeg' | 'image/png';
}): Promise<void> {
  const imageBuf = fs.readFileSync(params.imagePath);
  const contentType =
    params.contentType ?? (params.imagePath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');
  const res = await fetch(
    `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(params.ytVideoId)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': contentType,
        'Content-Length': String(imageBuf.byteLength),
      },
      body: imageBuf,
    }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`上传自定义缩略图失败 (${res.status}): ${errText.slice(0, 300)}`);
  }
}

export async function postFirstCommentOnYoutube(params: {
  accessToken: string;
  ytChannelId: string;
  ytVideoId: string;
  text: string;
}): Promise<string> {
  const res = await fetch('https://www.googleapis.com/youtube/v3/commentThreads?part=snippet', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      snippet: {
        channelId: params.ytChannelId,
        videoId: params.ytVideoId,
        topLevelComment: {
          snippet: { textOriginal: params.text.slice(0, 200) },
        },
      },
    }),
  });
  const data = (await res.json()) as { id?: string; error?: { message?: string } };
  if (!res.ok || !data.id) {
    throw new Error(data.error?.message ?? '发布首评失败');
  }
  return data.id;
}

export async function verifyYoutubeVideoPublicStatus(params: {
  accessToken?: string;
  ytVideoId: string;
}): Promise<{ privacyStatus: string; uploadStatus: string; isPublic: boolean }> {
  const apiKey = resolveSecret('youtube_api_key');
  const url = params.accessToken
    ? `https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(params.ytVideoId)}`
    : `https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(params.ytVideoId)}&key=${apiKey}`;

  const res = await fetch(
    url,
    params.accessToken ? { headers: { Authorization: `Bearer ${params.accessToken}` } } : undefined
  );
  const data = (await res.json()) as {
    items?: Array<{ status?: { privacyStatus?: string; uploadStatus?: string } }>;
    error?: { message?: string };
  };
  if (!res.ok || !data.items?.[0]) {
    throw new Error(data.error?.message ?? '未找到对应远端视频');
  }
  const st = data.items[0].status;
  const privacyStatus = st?.privacyStatus ?? 'unknown';
  return {
    privacyStatus,
    uploadStatus: st?.uploadStatus ?? 'unknown',
    isPublic: privacyStatus === 'public',
  };
}

export async function updateYoutubeVideoPrivacy(params: {
  accessToken: string;
  ytVideoId: string;
  privacyStatus: 'private' | 'unlisted' | 'public';
}): Promise<void> {
  const res = await fetch('https://www.googleapis.com/youtube/v3/videos?part=status', {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      id: params.ytVideoId,
      status: { privacyStatus: params.privacyStatus },
    }),
  });
  if (!res.ok) {
    const data = (await res.json()) as { error?: { message?: string } };
    throw new Error(data.error?.message ?? '更新视频隐私状态失败');
  }
}

export async function updateYoutubeVideoMetadata(params: {
  accessToken: string;
  ytVideoId: string;
  title: string;
  description?: string;
  tags?: string[];
}): Promise<{ quotaUsed: number }> {
  const existingRes = await fetch(
    `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(params.ytVideoId)}`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } }
  );
  const existingData = (await existingRes.json()) as {
    items?: Array<{
      snippet?: {
        title?: string;
        description?: string;
        tags?: string[];
        categoryId?: string;
        defaultLanguage?: string;
      };
    }>;
    error?: { message?: string };
  };

  if (!existingRes.ok || !existingData.items?.[0]?.snippet) {
    throw new Error(existingData.error?.message ?? '获取远端视频现有 snippet 失败');
  }

  const prev = existingData.items[0].snippet;
  const cleanSnippet = sanitizeYoutubeSnippet({
    title: params.title,
    description: params.description ?? prev.description ?? '',
    tags: params.tags ?? prev.tags ?? [],
  });
  const putRes = await fetch('https://www.googleapis.com/youtube/v3/videos?part=snippet', {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      id: params.ytVideoId,
      snippet: {
        title: cleanSnippet.title,
        description: cleanSnippet.description,
        tags: cleanSnippet.tags,
        categoryId: prev.categoryId || '24',
        defaultLanguage: prev.defaultLanguage || 'en',
      },
    }),
  });

  if (!putRes.ok) {
    const putErr = (await putRes.json()) as { error?: { message?: string } };
    throw new Error(putErr.error?.message ?? '更新 YouTube 视频元数据失败');
  }

  return { quotaUsed: 51 };
}

export async function deleteYoutubeVideo(params: {
  accessToken: string;
  ytVideoId: string;
}): Promise<void> {
  const res = await fetch(
    `https://www.googleapis.com/youtube/v3/videos?id=${encodeURIComponent(params.ytVideoId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${params.accessToken}` },
    }
  );
  if (!res.ok) {
    const data = (await res.json()) as { error?: { message?: string } };
    throw new Error(data.error?.message ?? '删除远端视频失败');
  }
}

export async function fetchChannelCommentsFromYoutube(params: {
  channelId: string;
  ytChannelId: string;
  accessToken?: string;
}): Promise<CommentRecord[]> {
  const key = resolveSecret('youtube_api_key');
  const base = `https://www.googleapis.com/youtube/v3/commentThreads?part=snippet,replies&allThreadsRelatedToChannelId=${encodeURIComponent(
    params.ytChannelId
  )}&maxResults=25&order=time`;
  const url = params.accessToken ? base : `${base}&key=${encodeURIComponent(key || '')}`;
  const res = await fetch(
    url,
    params.accessToken ? { headers: { Authorization: `Bearer ${params.accessToken}` } } : undefined
  );
  const data = (await res.json()) as {
    items?: Array<{
      id: string;
      snippet?: {
        videoId?: string;
        topLevelComment?: {
          id: string;
          snippet?: {
            authorDisplayName?: string;
            authorChannelId?: { value?: string };
            textDisplay?: string;
            publishedAt?: string;
          };
        };
      };
      replies?: {
        comments?: Array<{
          id: string;
          snippet?: {
            authorDisplayName?: string;
            authorChannelId?: { value?: string };
            textDisplay?: string;
            publishedAt?: string;
          };
        }>;
      };
    }>;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(data.error?.message ?? '拉取频道评论失败');
  }

  const out: CommentRecord[] = [];
  for (const thread of data.items ?? []) {
    const top = thread.snippet?.topLevelComment;
    const isFirstCommentByOwner = top?.snippet?.authorChannelId?.value === params.ytChannelId;
    const videoId = thread.snippet?.videoId ?? '';

    if (isFirstCommentByOwner) {
      // Never put the channel owner's own pinned/first comment into the reply inbox;
      // only collect viewer replies underneath it (skipping any follow-up by the owner).
      for (const rep of thread.replies?.comments ?? []) {
        if (rep.snippet?.authorChannelId?.value === params.ytChannelId) continue;
        const text = rep.snippet?.textDisplay ?? '';
        const isQ = text.includes('?');
        out.push({
          id: `cmt-${rep.id}`,
          channel_id: params.channelId,
          yt_comment_id: rep.id,
          yt_video_id: videoId,
          video_title: videoId,
          author: rep.snippet?.authorDisplayName ?? 'Viewer',
          text,
          is_reply_to_first_comment: true,
          is_question: isQ,
          priority_score: 100 + (isQ ? 20 : 0),
          status: 'inbox',
          created_at: rep.snippet?.publishedAt ?? new Date().toISOString(),
        });
      }
      continue;
    }

    if (top) {
      const text = top.snippet?.textDisplay ?? '';
      const isQ = text.includes('?');
      out.push({
        id: `cmt-${top.id}`,
        channel_id: params.channelId,
        yt_comment_id: top.id,
        yt_video_id: videoId,
        video_title: videoId,
        author: top.snippet?.authorDisplayName ?? 'Viewer',
        text,
        is_reply_to_first_comment: false,
        is_question: isQ,
        priority_score: isQ ? 80 : 50,
        status: 'inbox',
        created_at: top.snippet?.publishedAt ?? new Date().toISOString(),
      });
    }
  }
  return out;
}

export async function replyToYoutubeComment(params: {
  accessToken: string;
  parentCommentId: string;
  text: string;
}): Promise<void> {
  const res = await fetch('https://www.googleapis.com/youtube/v3/comments?part=snippet', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      snippet: {
        parentId: params.parentCommentId,
        textOriginal: params.text.slice(0, 200),
      },
    }),
  });
  if (!res.ok) {
    const data = (await res.json()) as { error?: { message?: string } };
    throw new Error(data.error?.message ?? '发送评论回复失败');
  }
}

export async function moderateYoutubeComment(params: {
  accessToken: string;
  commentId: string;
  status: 'heldForReview' | 'rejected';
}): Promise<void> {
  const res = await fetch(
    `https://www.googleapis.com/youtube/v3/comments/setModerationStatus?id=${encodeURIComponent(
      params.commentId
    )}&moderationStatus=${params.status}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${params.accessToken}` },
    }
  );
  if (!res.ok) {
    const data = (await res.json()) as { error?: { message?: string } };
    throw new Error(data.error?.message ?? '评论审核隐藏失败');
  }
}

/**
 * Fetches public YouTube RSS (0 quota units) + batches videos.list (1 quota unit per 50 IDs)
 * to discover outlier videos (>= 5x median views) per docs 05 §7.1 & §7.2.
 */
export async function pollReferenceChannelOutliers(params: {
  channelId: string;
  refChannelId: string;
  refChannelName: string;
  ytChannelId: string;
}): Promise<{ videos: ReferenceVideoRecord[]; quotaUsed: number }> {
  const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(params.ytChannelId)}`;
  const rssRes = await fetch(rssUrl);
  if (!rssRes.ok) {
    throw new Error(`RSS 抓取失败 (${rssRes.status})`);
  }
  const xml = await rssRes.text();

  const entries: Array<{ videoId: string; title: string; published: string }> = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
  let m: RegExpExecArray | null;
  while ((m = entryRegex.exec(xml)) !== null && entries.length < 15) {
    const block = m[1];
    const vid = block.match(/<yt:videoId>(.*?)<\/yt:videoId>/)?.[1]?.trim();
    const title = block.match(/<title>(.*?)<\/title>/)?.[1]?.trim() ?? '';
    const pub = block.match(/<published>(.*?)<\/published>/)?.[1]?.trim() ?? new Date().toISOString();
    if (vid) entries.push({ videoId: vid, title, published: pub });
  }
  if (entries.length === 0) return { videos: [], quotaUsed: 0 };

  let quotaUsed = 0;
  const viewsById = new Map<string, number>();
  const apiKey = resolveSecret('youtube_api_key');
  if (apiKey && !apiKey.startsWith('MY_')) {
    const statsRes = await fetch(
      `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${entries
        .map((e) => e.videoId)
        .join(',')}&key=${encodeURIComponent(apiKey)}`
    );
    quotaUsed += 1;
    if (statsRes.ok) {
      const statsData = (await statsRes.json()) as {
        items?: Array<{ id: string; statistics?: { viewCount?: string } }>;
      };
      for (const item of statsData.items ?? []) {
        viewsById.set(item.id, Number(item.statistics?.viewCount ?? 0));
      }
    }
  }

  const allViews = entries.map((e) => viewsById.get(e.videoId) ?? 0);
  const medianViews = allViews.length > 0 ? median(allViews) : 1;
  const denom = Math.max(medianViews, 1);

  const videos: ReferenceVideoRecord[] = entries.map((e) => {
    const v = viewsById.get(e.videoId) ?? 0;
    const lower = e.title.toLowerCase();
    return {
      id: `refv-${params.refChannelId}-${e.videoId}`,
      channel_id: params.channelId,
      ref_channel_id: params.refChannelId,
      ref_channel_name: params.refChannelName,
      yt_video_id: e.videoId,
      title: e.title,
      published_at: e.published,
      views: v,
      outlier_ratio: Number((v / denom).toFixed(1)),
      extracted_axes: {
        mechanic_guess: lower.includes('sort') || lower.includes('bin') ? 'ball-sort' : 'melody-bounce',
        hook_guess: lower.includes('?') ? 'mystery' : 'escalation',
        title_pattern: lower.includes('?') ? 'question' : 'statement',
      },
    };
  });

  return { videos, quotaUsed };
}

export async function addVideoToYoutubePlaylist(params: {
  accessToken: string;
  ytVideoId: string;
  playlistTitle: string;
  playlistDescription?: string;
}): Promise<{ playlistId: string; playlistTitle: string; createdNew: boolean; quotaUsed: number }> {
  let quotaUsed = 0;
  const listRes = await fetch('https://www.googleapis.com/youtube/v3/playlists?part=snippet&mine=true&maxResults=50', {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  const listData = (await listRes.json()) as {
    items?: Array<{ id: string; snippet?: { title?: string } }>;
    error?: { message?: string };
  };
  quotaUsed += 1;
  if (!listRes.ok) {
    throw new Error(listData.error?.message ?? '查询播放列表失败');
  }

  let playlist = (listData.items ?? []).find(
    (p) => (p.snippet?.title ?? '').trim().toLowerCase() === params.playlistTitle.trim().toLowerCase()
  );
  let createdNew = false;

  if (!playlist) {
    const createRes = await fetch('https://www.googleapis.com/youtube/v3/playlists?part=snippet,status', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        snippet: {
          title: sanitizeYoutubeText(params.playlistTitle, { multiline: false, maxChars: 150 }) || 'Shorts Studio Series',
          description: sanitizeYoutubeText(
            params.playlistDescription ?? 'Automated series playlist by Shorts Studio',
            { multiline: true, maxChars: 5000 }
          ),
        },
        status: { privacyStatus: 'public' },
      }),
    });
    const createData = (await createRes.json()) as {
      id?: string;
      snippet?: { title?: string };
      error?: { message?: string };
    };
    quotaUsed += 50;
    if (!createRes.ok || !createData.id) {
      throw new Error(createData.error?.message ?? '创建系列播放列表失败');
    }
    playlist = { id: createData.id, snippet: { title: createData.snippet?.title ?? params.playlistTitle } };
    createdNew = true;
  }

  const insertRes = await fetch('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      snippet: {
        playlistId: playlist.id,
        resourceId: {
          kind: 'youtube#video',
          videoId: params.ytVideoId,
        },
      },
    }),
  });
  const insertData = (await insertRes.json()) as { error?: { message?: string } };
  quotaUsed += 50;
  if (!insertRes.ok) {
    throw new Error(insertData.error?.message ?? '将视频加入播放列表失败');
  }

  return {
    playlistId: playlist.id,
    playlistTitle: playlist.snippet?.title ?? params.playlistTitle,
    createdNew,
    quotaUsed,
  };
}

export async function searchChannelByQuery(query: string): Promise<{ yt_channel_id: string; title: string } | null> {
  const apiKey = resolveSecret('youtube_api_key');
  if (!apiKey || apiKey.startsWith('MY_')) {
    throw new Error('未配置 YOUTUBE_API_KEY');
  }
  const res = await fetch(
    `https://www.googleapis.com/youtube/v3/search?part=snippet&type=channel&maxResults=1&q=${encodeURIComponent(
      query
    )}&key=${encodeURIComponent(apiKey)}`
  );
  const data = (await res.json()) as {
    items?: Array<{ id?: { channelId?: string }; snippet?: { title?: string } }>;
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(data.error?.message ?? 'search.list 解析频道失败');
  const first = data.items?.[0];
  if (!first?.id?.channelId) return null;
  return {
    yt_channel_id: first.id.channelId,
    title: first.snippet?.title ?? query,
  };
}
