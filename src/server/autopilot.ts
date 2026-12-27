import { buildDeterministicCommentReply } from '../domain/daily-todo.ts';
import { canConsumeQuota } from '../domain/quota.ts';
import { isOwnerAuthoredComment } from '../domain/reconcile-local.ts';
import type {
  Channel,
  ChannelAutopilotConfig,
  ChannelProfile,
  CommentRecord,
  QuotaLedgerEntry,
  RenderRecord,
  SpecRecord,
  VideoRecord,
} from '../domain/types.ts';

export const ALLOWED_DAILY_REPLY_CAPS = [5, 10, 15, 30] as const;
export const DEFAULT_DAILY_REPLY_CAP = 15;
export const AUTOPILOT_COOLDOWN_MS = 15 * 60_000;

export function normalizeDailyReplyCap(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_DAILY_REPLY_CAP;
  return Math.max(1, Math.min(50, Math.round(num)));
}

export function normalizeAutopilotConfig(
  raw?: Partial<ChannelAutopilotConfig> | null
): ChannelAutopilotConfig {
  return {
    enabled: Boolean(raw?.enabled),
    auto_reply_comments: Boolean(raw?.auto_reply_comments),
    auto_publish_scheduled: Boolean(raw?.auto_publish_scheduled),
    daily_reply_cap: normalizeDailyReplyCap(raw?.daily_reply_cap),
    last_run_at: typeof raw?.last_run_at === 'string' && raw.last_run_at ? raw.last_run_at : null,
    last_run_status:
      raw?.last_run_status === 'ok' || raw?.last_run_status === 'error' ? raw.last_run_status : null,
    last_run_summary:
      typeof raw?.last_run_summary === 'string' && raw.last_run_summary ? raw.last_run_summary : null,
    last_run_error:
      typeof raw?.last_run_error === 'string' && raw.last_run_error ? raw.last_run_error : null,
  };
}

export function applyAutopilotConfigUpdate(
  current: Partial<ChannelAutopilotConfig> | null | undefined,
  patch: Partial<Pick<ChannelAutopilotConfig, 'enabled' | 'auto_reply_comments' | 'auto_publish_scheduled' | 'daily_reply_cap'>>
): ChannelAutopilotConfig {
  const base = normalizeAutopilotConfig(current);
  return {
    ...base,
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : base.enabled,
    auto_reply_comments:
      patch.auto_reply_comments !== undefined
        ? Boolean(patch.auto_reply_comments)
        : base.auto_reply_comments,
    auto_publish_scheduled:
      patch.auto_publish_scheduled !== undefined
        ? Boolean(patch.auto_publish_scheduled)
        : base.auto_publish_scheduled,
    daily_reply_cap:
      patch.daily_reply_cap !== undefined
        ? normalizeDailyReplyCap(patch.daily_reply_cap)
        : base.daily_reply_cap,
  };
}

export function getLocalDateKey(dateMs: number, timeZone?: string): string {
  const date = new Date(dateMs);
  if (timeZone) {
    try {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      return fmt.format(date);
    } catch {
      // Fallback to UTC+8 below if timezone is invalid
    }
  }
  const utc8 = new Date(dateMs + 8 * 3600_000);
  const y = utc8.getUTCFullYear();
  const m = String(utc8.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc8.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function countTodayReplies(
  comments: Array<Pick<CommentRecord, 'status' | 'replied_at'>>,
  timeZone?: string,
  nowMs: number = Date.now()
): number {
  const todayKey = getLocalDateKey(nowMs, timeZone);
  let count = 0;
  for (const c of comments) {
    if (c.status !== 'replied' || !c.replied_at) continue;
    const ms = Date.parse(c.replied_at);
    if (Number.isNaN(ms)) continue;
    if (getLocalDateKey(ms, timeZone) === todayKey) count++;
  }
  return count;
}

export function isChannelAutopilotDue(
  channel: Pick<Channel, 'status' | 'oauth_connected' | 'oauth_refresh_token_enc'>,
  profile: Pick<ChannelProfile, 'autopilot'> | undefined,
  now: Date = new Date(),
  cooldownMs: number = AUTOPILOT_COOLDOWN_MS
): boolean {
  if (!channel.oauth_connected || !channel.oauth_refresh_token_enc) return false;
  if (channel.status === 'paused' || channel.status === 'reauth_required') return false;
  const cfg = normalizeAutopilotConfig(profile?.autopilot);
  if (!cfg.enabled) return false;
  if (!cfg.auto_reply_comments && !cfg.auto_publish_scheduled) return false;
  if (!cfg.last_run_at) return true;
  const lastMs = Date.parse(cfg.last_run_at);
  if (Number.isNaN(lastMs)) return true;
  return now.getTime() - lastMs >= cooldownMs;
}

export interface AutoReplyCandidate {
  comment: CommentRecord;
  text: string;
}

const SPAM_PATTERNS = [
  /https?:\/\//i,
  /\b(?:t\.me|wa\.me|bit\.ly|tinyurl\.com|onlyfans|telegram|whatsapp|crypto|forex|airdrop)\b/i,
  /\b(?:check out my channel|sub to me|sub4sub|free robux|dm me)\b/i,
];

function isLikelySpamOrUnsafe(comment: CommentRecord): boolean {
  if (comment.ai_suggested_action === 'hide' || comment.ai_suggested_action === 'ignore') {
    return true;
  }
  const text = (comment.text || '').trim();
  if (!text) return true;
  return SPAM_PATTERNS.some((re) => re.test(text));
}

export function selectEligibleAutoReplyComments(params: {
  comments: CommentRecord[];
  channelId: string;
  channelTitle: string;
  postedFirstComments?: Set<string>;
  oauthConnected: boolean;
  dailyReplyCap: number;
  timeZone?: string;
  nowMs?: number;
  maxPerTick?: number;
}): { candidates: AutoReplyCandidate[]; remainingToday: number; repliedToday: number } {
  const nowMs = params.nowMs ?? Date.now();
  const channelComments = params.comments.filter((c) => c.channel_id === params.channelId);
  const repliedToday = countTodayReplies(channelComments, params.timeZone, nowMs);
  const remainingToday = Math.max(0, normalizeDailyReplyCap(params.dailyReplyCap) - repliedToday);
  const maxTake = Math.min(remainingToday, params.maxPerTick ?? 5);

  if (maxTake <= 0) {
    return { candidates: [], remainingToday: 0, repliedToday };
  }

  const eligible = channelComments
    .filter((c) => c.status === 'inbox')
    .filter((c) => {
      if (params.oauthConnected && c.yt_comment_id.startsWith('yt_c_')) return false;
      if (
        isOwnerAuthoredComment({
          author: c.author,
          text: c.text,
          isReplyToFirstComment: c.is_reply_to_first_comment,
          channelTitle: params.channelTitle,
          postedFirstComments: params.postedFirstComments,
        })
      ) {
        return false;
      }
      if (isLikelySpamOrUnsafe(c)) return false;
      return true;
    })
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));

  const candidates: AutoReplyCandidate[] = [];
  for (const comment of eligible.slice(0, maxTake)) {
    const draft = (comment.ai_draft ?? '').trim();
    const text = draft || buildDeterministicCommentReply(comment).text;
    if (!text) continue;
    candidates.push({ comment, text });
  }

  return { candidates, remainingToday, repliedToday };
}

export function selectDueAutoPublishVideos(params: {
  videos: VideoRecord[];
  renders: RenderRecord[];
  specs: SpecRecord[];
  quotaLedger: QuotaLedgerEntry[];
  channelId: string;
  projectRef: string;
  nowMs?: number;
  maxPerTick?: number;
  dailyQuotaLimit?: number;
}): { candidates: VideoRecord[]; skippedReason?: string } {
  const nowMs = params.nowMs ?? Date.now();
  const maxTake = Math.max(1, params.maxPerTick ?? 1);
  const quotaCheck = canConsumeQuota(
    params.quotaLedger,
    params.projectRef,
    'videos.insert',
    params.dailyQuotaLimit,
    new Date(nowMs)
  );

  const renderById = new Map(params.renders.map((r) => [r.id, r]));
  const specById = new Map(params.specs.map((s) => [s.id, s]));

  const due = params.videos
    .filter((v) => v.channel_id === params.channelId)
    .filter((v) => v.state === 'scheduled' && !v.yt_video_id)
    .filter((v) => {
      const schedMs = Date.parse(v.scheduled_at);
      return !Number.isNaN(schedMs) && schedMs <= nowMs;
    })
    .filter((v) => {
      const render = renderById.get(v.render_id);
      if (!render || !render.media_ready) return false;
      if (render.novelty?.verdict === 'block') return false;
      return specById.has(v.spec_id);
    })
    .sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));

  if (due.length === 0) {
    return { candidates: [] };
  }

  if (!quotaCheck.allowed) {
    return {
      candidates: [],
      skippedReason: `今日 YouTube 配额不足（剩余 ${quotaCheck.remaining}，需要 ${quotaCheck.cost}）`,
    };
  }

  return { candidates: due.slice(0, maxTake) };
}

export function formatAutopilotSummary(params: {
  repliedCount: number;
  publishedCount: number;
  firstCommentsCount: number;
  skippedReason?: string;
  errors: string[];
}): string {
  const parts: string[] = [];
  if (params.publishedCount > 0) {
    parts.push(
      `自动发布 ${params.publishedCount} 条${params.firstCommentsCount > 0 ? `（含首评 ${params.firstCommentsCount}）` : ''}`
    );
  }
  if (params.repliedCount > 0) {
    parts.push(`自动回复 ${params.repliedCount} 条评论`);
  }
  if (params.skippedReason) {
    parts.push(params.skippedReason);
  }
  if (params.errors.length > 0) {
    parts.push(`异常 ${params.errors.length} 项：${params.errors[0]}`);
  }
  if (parts.length === 0) {
    return '巡检完成：暂无待自动回复评论或到期已出片视频';
  }
  return parts.join(' · ');
}
