import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTOPILOT_COOLDOWN_MS,
  applyAutopilotConfigUpdate,
  countTodayReplies,
  formatAutopilotSummary,
  isChannelAutopilotDue,
  normalizeAutopilotConfig,
  selectDueAutoPublishVideos,
  selectEligibleAutoReplyComments,
} from './autopilot.ts';
import type { CommentRecord, QuotaLedgerEntry, RenderRecord, SpecRecord, VideoRecord } from '../domain/types.ts';

function makeComment(overrides: Partial<CommentRecord>): CommentRecord {
  return {
    id: overrides.id ?? 'c-1',
    channel_id: overrides.channel_id ?? 'ch-1',
    yt_comment_id: overrides.yt_comment_id ?? 'UgxReal123',
    yt_video_id: overrides.yt_video_id ?? 'vid-1',
    video_title: overrides.video_title ?? 'Ode to Joy Bouncing Spheres',
    author: overrides.author ?? '@viewer',
    text: overrides.text ?? 'What song is this?',
    is_reply_to_first_comment: overrides.is_reply_to_first_comment ?? false,
    is_question: overrides.is_question ?? true,
    priority_score: overrides.priority_score ?? 0.8,
    status: overrides.status ?? 'inbox',
    ai_draft: overrides.ai_draft ?? null,
    ai_suggested_action: overrides.ai_suggested_action ?? 'reply',
    reply_text: overrides.reply_text ?? null,
    replied_at: overrides.replied_at ?? null,
    created_at: overrides.created_at ?? '2026-12-26T10:00:00.000Z',
  };
}

test('normalizeAutopilotConfig defaults safely to off', () => {
  const cfg = normalizeAutopilotConfig(undefined);
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.auto_reply_comments, false);
  assert.equal(cfg.auto_publish_scheduled, false);
  assert.equal(cfg.daily_reply_cap, 15);
  assert.equal(cfg.last_run_at, null);

  const updated = applyAutopilotConfigUpdate(cfg, {
    enabled: true,
    auto_reply_comments: true,
    daily_reply_cap: 99,
  });
  assert.equal(updated.enabled, true);
  assert.equal(updated.auto_reply_comments, true);
  assert.equal(updated.daily_reply_cap, 50);
});

test('isChannelAutopilotDue enforces oauth, status, toggles, and cooldown', () => {
  const now = new Date('2026-12-26T12:00:00.000Z');
  const ch = { status: 'connected' as const, oauth_connected: true, oauth_refresh_token_enc: 'enc' };

  assert.equal(
    isChannelAutopilotDue(ch, { autopilot: normalizeAutopilotConfig({ enabled: false, auto_reply_comments: true }) }, now),
    false
  );
  assert.equal(
    isChannelAutopilotDue(ch, { autopilot: normalizeAutopilotConfig({ enabled: true, auto_reply_comments: false, auto_publish_scheduled: false }) }, now),
    false
  );
  assert.equal(
    isChannelAutopilotDue(ch, { autopilot: normalizeAutopilotConfig({ enabled: true, auto_reply_comments: true }) }, now),
    true
  );
  assert.equal(
    isChannelAutopilotDue(
      ch,
      {
        autopilot: normalizeAutopilotConfig({
          enabled: true,
          auto_reply_comments: true,
          last_run_at: new Date(now.getTime() - AUTOPILOT_COOLDOWN_MS + 1000).toISOString(),
        }),
      },
      now
    ),
    false
  );
  assert.equal(
    isChannelAutopilotDue(
      { ...ch, oauth_connected: false },
      { autopilot: normalizeAutopilotConfig({ enabled: true, auto_reply_comments: true }) },
      now
    ),
    false
  );
});

test('selectEligibleAutoReplyComments filters owner, spam, synthetic ids, and enforces daily cap', () => {
  const nowMs = Date.parse('2026-12-26T15:00:00.000Z');
  const comments: CommentRecord[] = [
    makeComment({ id: 'c-replied-1', status: 'replied', replied_at: '2026-12-26T12:00:00.000Z' }),
    makeComment({ id: 'c-owner', author: 'Loops & Laws', text: 'Which one wins?' }),
    makeComment({ id: 'c-spam-link', text: 'Earn crypto fast https://t.me/spam' }),
    makeComment({ id: 'c-hidden', ai_suggested_action: 'hide', text: 'bad comment' }),
    makeComment({ id: 'c-synth', yt_comment_id: 'yt_c_mock_1', text: 'Mock comment' }),
    makeComment({ id: 'c-good-1', text: 'What song is this?', created_at: '2026-12-26T13:00:00.000Z' }),
    makeComment({
      id: 'c-good-2',
      text: 'So satisfying!',
      ai_draft: 'Glad you liked the rhythm!',
      created_at: '2026-12-26T14:00:00.000Z',
    }),
    makeComment({ id: 'c-good-3', text: 'Make part 2!', created_at: '2026-12-26T14:30:00.000Z' }),
  ];

  assert.equal(countTodayReplies(comments, 'America/New_York', nowMs), 1);

  const res = selectEligibleAutoReplyComments({
    comments,
    channelId: 'ch-1',
    channelTitle: 'Loops & Laws',
    oauthConnected: true,
    dailyReplyCap: 3,
    timeZone: 'America/New_York',
    nowMs,
  });

  assert.equal(res.repliedToday, 1);
  assert.equal(res.remainingToday, 2);
  assert.deepEqual(res.candidates.map((c) => c.comment.id), ['c-good-1', 'c-good-2']);
  assert.match(res.candidates[0].text, /Ode to Joy/i);
  assert.equal(res.candidates[1].text, 'Glad you liked the rhythm!');
});

test('selectDueAutoPublishVideos selects at most 1 ready, non-blocked, due video respecting quota', () => {
  const nowMs = Date.parse('2026-12-26T18:00:00.000Z');
  const makeVid = (id: string, sched: string, extra?: Partial<VideoRecord>): VideoRecord => ({
    id,
    channel_id: 'ch-1',
    spec_id: `sp-${id}`,
    render_id: `rn-${id}`,
    yt_video_id: null,
    idempotency_key: `idem-${id}`,
    state: 'scheduled',
    privacy: 'private',
    title: id,
    description: 'desc',
    scheduled_at: sched,
    published_at: null,
    first_comment: 'Which note hit hardest?',
    first_comment_posted: false,
    quota_deferred: false,
    error_message: null,
    ...extra,
  });

  const videos = [
    makeVid('future', '2026-12-26T19:00:00.000Z'),
    makeVid('already-up', '2026-12-26T16:00:00.000Z', { yt_video_id: 'yt123' }),
    makeVid('no-media', '2026-12-26T15:00:00.000Z'),
    makeVid('blocked', '2026-12-26T15:30:00.000Z'),
    makeVid('ready-old', '2026-12-26T16:30:00.000Z'),
    makeVid('ready-new', '2026-12-26T17:00:00.000Z'),
  ];

  const renders = [
    { id: 'rn-no-media', media_ready: false, novelty: { verdict: 'pass' } },
    { id: 'rn-blocked', media_ready: true, novelty: { verdict: 'block' } },
    { id: 'rn-ready-old', media_ready: true, novelty: { verdict: 'pass' } },
    { id: 'rn-ready-new', media_ready: true, novelty: { verdict: 'warn' } },
  ] as unknown as RenderRecord[];

  const specs = videos.map((v) => ({ id: v.spec_id })) as unknown as SpecRecord[];

  const ok = selectDueAutoPublishVideos({
    videos,
    renders,
    specs,
    quotaLedger: [],
    channelId: 'ch-1',
    projectRef: 'proj-1',
    nowMs,
  });
  assert.deepEqual(ok.candidates.map((v) => v.id), ['ready-old']);

  const fullLedger: QuotaLedgerEntry[] = [
    {
      id: 'ql-1',
      project_ref: 'proj-1',
      channel_id: 'ch-1',
      date_pt: '2026-12-26',
      units: 9500,
      op: 'videos.insert',
      ref: 'x',
      created_at: new Date(nowMs).toISOString(),
    },
  ];
  const blockedByQuota = selectDueAutoPublishVideos({
    videos,
    renders,
    specs,
    quotaLedger: fullLedger,
    channelId: 'ch-1',
    projectRef: 'proj-1',
    nowMs,
  });
  assert.equal(blockedByQuota.candidates.length, 0);
  assert.match(blockedByQuota.skippedReason ?? '', /配额不足/);
});

test('formatAutopilotSummary formats concise Chinese status', () => {
  assert.equal(
    formatAutopilotSummary({ repliedCount: 0, publishedCount: 0, firstCommentsCount: 0, errors: [] }),
    '巡检完成：暂无待自动回复评论或到期已出片视频'
  );
  assert.equal(
    formatAutopilotSummary({ repliedCount: 2, publishedCount: 1, firstCommentsCount: 1, errors: [] }),
    '自动发布 1 条（含首评 1） · 自动回复 2 条评论'
  );
});
