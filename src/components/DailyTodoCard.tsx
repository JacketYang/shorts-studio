import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  ListChecks,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Video,
} from 'lucide-react';
import { buildDailyTodoPlan, type DailyTodoCommentItem } from '../domain/daily-todo';
import { readJsonResponse } from '../lib/api-fetch';
import { formatUtc8DateTime, shortCode } from '../lib/studio-display';
import type { StudioState } from '../types/ui';

interface DailyTodoCardProps {
  state: StudioState;
  onRefresh?: () => Promise<void>;
  onNavigate: (tab: string, intent?: string) => void;
}

export const DailyTodoCard: React.FC<DailyTodoCardProps> = ({ state, onRefresh, onNavigate }) => {
  const plan = useMemo(
    () =>
      buildDailyTodoPlan({
        oauthConnected: state.channel.oauth_connected,
        channelTitle: state.channel.title,
        lastSyncedAt: state.channel.last_synced_at,
        autoSyncEnabled: Boolean(state.channel.sync_schedule?.enabled),
        remoteVideos: state.remote_videos,
        specs: state.specs,
        renders: state.renders,
        videos: state.videos,
        compilations: state.compilations,
        comments: state.comments,
        quota: state.quota,
      }),
    [
      state.channel.oauth_connected,
      state.channel.title,
      state.channel.last_synced_at,
      state.channel.sync_schedule?.enabled,
      state.remote_videos,
      state.specs,
      state.renders,
      state.videos,
      state.compilations,
      state.comments,
      state.quota,
    ]
  );

  const storageKey = `daily_todo_manual_${state.channel.id}_${plan.dateUtc8}`;
  const [manualChecked, setManualChecked] = useState<Record<string, boolean>>({});
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      setManualChecked(raw ? (JSON.parse(raw) as Record<string, boolean>) : {});
    } catch {
      setManualChecked({});
    }
  }, [storageKey]);

  const toggleManualOp = (opId: string) => {
    setManualChecked((prev) => {
      const next = { ...prev, [opId]: !prev[opId] };
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  const manualDoneCount = plan.opsItems.filter(
    (o) => o.checkMode === 'manual' && !o.done && manualChecked[o.id]
  ).length;
  const completedCount = plan.completedCount + manualDoneCount;
  const totalCount = Math.max(1, plan.totalCount);
  const progressPct = Math.min(100, Math.round((completedCount / totalCount) * 100));

  const getReplyText = (c: DailyTodoCommentItem) => replyDrafts[c.id] ?? c.defaultReply;

  const handleSendCommentReply = async (c: DailyTodoCommentItem) => {
    const text = getReplyText(c).trim();
    if (!text) return;
    setBusyKey(`reply:${c.id}`);
    setNotice(null);
    try {
      const res = await fetch(`/api/comments/${encodeURIComponent(c.id)}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const parsed = await readJsonResponse(res, '发送回复失败');
      if (!parsed.ok) {
        setNotice({ ok: false, text: parsed.data.error ?? '发送回复失败' });
      } else {
        setNotice({ ok: true, text: `已回复 ${c.author}（消耗 50 配额单位）` });
        await onRefresh?.();
      }
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : '发送回复失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleModerateComment = async (c: DailyTodoCommentItem, action: 'ignore' | 'hide') => {
    setBusyKey(`${action}:${c.id}`);
    setNotice(null);
    try {
      const res = await fetch(`/api/comments/${encodeURIComponent(c.id)}/moderate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const parsed = await readJsonResponse(res, '处理评论失败');
      if (!parsed.ok) {
        setNotice({ ok: false, text: parsed.data.error ?? '处理评论失败' });
      } else {
        setNotice({
          ok: true,
          text: action === 'hide' ? `已隐藏疑似垃圾评论 (${c.author})` : `已忽略 ${c.author} 的评论`,
        });
        await onRefresh?.();
      }
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : '处理评论失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleQuickSyncComments = async () => {
    setBusyKey('sync-comments');
    setNotice(null);
    try {
      const res = await fetch('/api/comments/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: state.channel.id }),
      });
      const parsed = await readJsonResponse<{ syncedCount?: number; addedCount?: number }>(res, '拉取评论失败');
      if (!parsed.ok) {
        setNotice({ ok: false, text: parsed.data.error ?? '拉取评论失败' });
      } else {
        setNotice({
          ok: true,
          text: `已拉取频道评论 ${parsed.data.syncedCount ?? 0} 条（新增 ${parsed.data.addedCount ?? 0} 条待回复）`,
        });
        await onRefresh?.();
      }
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : '拉取评论失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleNavigateAction = async (
    targetTab: string,
    targetIntent: string | undefined,
    key: string
  ) => {
    if (targetTab === 'studio' && targetIntent?.startsWith('spec:')) {
      const specId = targetIntent.slice(5);
      const existingRender = state.renders.find((r) => r.spec_id === specId);
      if (existingRender) {
        onNavigate('studio', `render:${existingRender.id}`);
        return;
      }
      setBusyKey(key);
      setNotice(null);
      try {
        const res = await fetch(`/api/specs/${encodeURIComponent(specId)}/render`, {
          method: 'POST',
        });
        const parsed = await readJsonResponse<{ render?: { id?: string } }>(
          res,
          '创建渲染任务失败'
        );
        if (!parsed.ok) {
          setNotice({ ok: false, text: parsed.data.error ?? '创建渲染任务失败' });
          return;
        }
        await onRefresh?.();
        const createdId = parsed.data.render?.id;
        onNavigate('studio', createdId ? `render:${createdId}` : `spec:${specId}`);
      } catch (err) {
        setNotice({ ok: false, text: err instanceof Error ? err.message : '创建渲染任务失败' });
      } finally {
        setBusyKey(null);
      }
      return;
    }
    onNavigate(targetTab, targetIntent);
  };

  return (
    <section
      data-testid="daily-todo-card"
      className="rounded-lg border border-slate-200 bg-white p-5 space-y-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ListChecks className="h-4 w-4 text-slate-900 shrink-0" />
            <h2 className="text-base font-semibold text-slate-900">
              今日执行待办（{plan.dateUtc8} · 北京时间）
            </h2>
            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-800 tabular-nums">
              已完成 {completedCount}/{plan.totalCount} ({progressPct}%)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              纯本地规则引擎实时驱动 · 0 AI 额度消耗 · 无助手离线仍每日自动更新
            </span>
            <span className="text-slate-300">|</span>
            <span className="font-mono">
              余量 {state.quota.remaining_units.toLocaleString()} 配额（传片 1,600 / 回评 50）
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="daily-todo-sync-comments-btn"
            disabled={busyKey === 'sync-comments'}
            onClick={() => void handleQuickSyncComments()}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyKey === 'sync-comments' ? 'animate-spin' : ''}`} />
            {busyKey === 'sync-comments' ? '拉取评论中…' : '拉取最新评论'}
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`rounded-md border px-3 py-2 text-xs font-medium ${
            notice.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* 2-Column Action Body: Left = Video Publishing + Ops, Right = Comments to Reply */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Today's Video(s) + Daily Checkpoints */}
        <div className="lg:col-span-6 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <Video className="h-3.5 w-3.5 text-slate-700" />
                今天发哪条视频（{plan.publishItems.length > 0 ? `待发/主推 ${plan.publishItems.length} 条` : `今日已发 ${plan.publishedToday.length} 条`}）
              </span>
              <button
                type="button"
                onClick={() => onNavigate('calendar')}
                className="text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:underline"
              >
                全部排期 ↗
              </button>
            </div>

            {plan.publishedToday.length > 0 && (
              <div className="space-y-1.5">
                {plan.publishedToday.map((pv) => {
                  const isComp = pv.kind === 'compilation';
                  const isRealYt = Boolean(pv.ytVideoId && !pv.ytVideoId.startsWith('YT_'));
                  const isScheduled =
                    pv.privacy === 'private' &&
                    Boolean(pv.scheduledAt && Date.parse(pv.scheduledAt) > Date.now());
                  const statusLabel =
                    pv.privacy === 'unlisted'
                      ? '今日已传(不公开)'
                      : isScheduled
                        ? '今日已传·定时公开'
                        : pv.privacy === 'private'
                          ? '今日已传(私享)'
                          : '今日已发';
                  return (
                    <div
                      key={`${pv.kind ?? 'video'}:${pv.id}`}
                      data-testid={`daily-todo-published-${pv.id}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                        <span className="font-mono text-[10px] font-semibold text-emerald-800 shrink-0">
                          {shortCode(isComp ? '合集' : '视频', pv.id)}
                        </span>
                        {isComp && (
                          <span className="rounded border border-sky-200 bg-sky-50 px-1 py-px font-mono text-[10px] font-semibold text-sky-800 shrink-0">
                            {pv.aspect ?? '16:9'}
                          </span>
                        )}
                        <span className="font-medium text-emerald-950 truncate">{pv.title}</span>
                      </div>
                      <span className="font-mono text-[10px] text-emerald-700 shrink-0">
                        {statusLabel}
                        {pv.ytVideoId && (
                          isRealYt ? (
                            <>
                              {' · '}
                              <a
                                href={`https://studio.youtube.com/video/${pv.ytVideoId}/edit`}
                                target="_blank"
                                rel="noreferrer"
                                className="underline hover:text-emerald-900"
                              >
                                {pv.ytVideoId}
                              </a>
                            </>
                          ) : (
                            ` · ${pv.ytVideoId}`
                          )
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {plan.publishItems.length === 0 && plan.publishedToday.length === 0 ? (
              <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-3 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
                <span>当前排期与待审队列暂无待发布视频，可去视频工坊挑选高留存配方入队。</span>
                <button
                  type="button"
                  onClick={() => onNavigate('workbench')}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-100"
                >
                  前往视频工坊 ↗
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {plan.publishItems.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`daily-todo-publish-${item.id}`}
                    className="rounded-md border border-slate-200 bg-slate-50/70 p-3 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-800">
                          {item.kind === 'scheduled_video' || item.kind === 'failed_video'
                            ? shortCode('视频', item.id)
                            : shortCode('规格', item.specId)}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                            item.kind === 'failed_video'
                              ? 'border-rose-200 bg-rose-50 text-rose-800'
                              : item.overdue || item.scheduledToday
                                ? 'border-amber-200 bg-amber-50 text-amber-800'
                                : 'border-slate-200 bg-white text-slate-700'
                          }`}
                        >
                          {item.kind === 'failed_video'
                            ? '待续传'
                            : item.kind === 'recommended_review'
                              ? '今日推荐审过发'
                              : item.kind === 'recommended_render'
                                ? '今日推荐先渲染'
                                : item.overdue
                                  ? '已到发布窗口'
                                  : '已排期'}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                            item.mediaReady
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'border-amber-200 bg-amber-50 text-amber-700'
                          }`}
                        >
                          {item.mediaReady ? 'MP4就绪' : '缺1080p成片'}
                        </span>
                      </div>
                      {item.scheduledAt && (
                        <span className="font-mono text-[11px] text-slate-500">
                          {formatUtc8DateTime(item.scheduledAt)} UTC+8
                        </span>
                      )}
                    </div>

                    <div className="font-semibold text-slate-900 leading-snug">{item.title}</div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-600">{item.reasonZh}</span>
                      <button
                        type="button"
                        disabled={busyKey === `pub:${item.id}`}
                        onClick={() => void handleNavigateAction(item.targetTab, item.targetIntent, `pub:${item.id}`)}
                        className="rounded bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {busyKey === `pub:${item.id}` ? '创建渲染中…' : `${item.ctaLabelZh} ↗`}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Operational & Sync Checkpoints */}
          <div className="space-y-2 border-t border-slate-100 pt-3">
            <div className="text-xs font-semibold text-slate-900">
              今日关键动作与阻塞检查 ({plan.opsItems.filter((o) => !o.done && !(o.checkMode === 'manual' && manualChecked[o.id])).length} 项待办)
            </div>
            <div className="divide-y divide-slate-100 rounded-md border border-slate-200 bg-white">
              {plan.opsItems.map((op) => {
                const isDone = op.done || (op.checkMode === 'manual' && Boolean(manualChecked[op.id]));
                return (
                  <div
                    key={op.id}
                    className={`flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-xs ${
                      isDone ? 'bg-slate-50/70 text-slate-500' : ''
                    }`}
                  >
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      {op.checkMode === 'manual' ? (
                        <button
                          type="button"
                          aria-label={`标记完成：${op.titleZh}`}
                          onClick={() => toggleManualOp(op.id)}
                          className="mt-0.5 text-slate-500 hover:text-slate-900 shrink-0"
                        >
                          {isDone ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                          ) : (
                            <Circle className="h-4 w-4 text-slate-400" />
                          )}
                        </button>
                      ) : (
                        <span className="mt-0.5 shrink-0">
                          {isDone ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                          ) : (
                            <Circle className="h-4 w-4 text-amber-500" />
                          )}
                        </span>
                      )}
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                              isDone
                                ? 'bg-emerald-50 text-emerald-700'
                                : op.priority === 'P1'
                                  ? 'bg-rose-50 text-rose-800'
                                  : 'bg-amber-50 text-amber-800'
                            }`}
                          >
                            {op.badgeZh}
                          </span>
                          <span className={`font-medium ${isDone ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                            {op.titleZh}
                          </span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-slate-500">{op.detailZh}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyKey === `op:${op.id}`}
                      onClick={() => void handleNavigateAction(op.targetTab, op.targetIntent, `op:${op.id}`)}
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {busyKey === `op:${op.id}` ? '创建渲染中…' : op.ctaLabelZh}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Today's Priority Comments to Reply (Zero-AI Local Drafts Built-In) */}
        <div className="lg:col-span-6 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <MessageSquare className="h-3.5 w-3.5 text-slate-700" />
              今天回哪条评论（收件箱共 {plan.totalInboxComments} 条）
            </span>
            <button
              type="button"
              onClick={() => onNavigate('comments')}
              className="text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:underline"
            >
              进入完整评论中心 ↗
            </button>
          </div>

          {plan.commentItems.length === 0 ? (
            <div className="rounded-md border border-emerald-200 bg-emerald-50/60 p-4 text-xs text-emerald-900 space-y-2">
              <div className="font-medium">当前收件箱暂无待回复评论。</div>
              <p className="text-[11px] text-emerald-800">
                可点击右上角「拉取最新评论」从 YouTube 实时同步观众提问与首评互动；有新评论时将自动在这里生成零 AI 草稿等待一键发出。
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {plan.commentItems.map((c) => {
                const isSending = busyKey === `reply:${c.id}`;
                const isModerating = busyKey === `ignore:${c.id}` || busyKey === `hide:${c.id}`;
                const value = getReplyText(c);
                return (
                  <div
                    key={c.id}
                    data-testid={`daily-todo-comment-${c.id}`}
                    className="rounded-md border border-slate-200 bg-slate-50/60 p-3 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 shrink-0">
                          {shortCode('评论', c.id)}
                        </span>
                        <span className="font-semibold text-slate-900 truncate">{c.author}</span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium shrink-0 ${
                            c.isSpamSuspect
                              ? 'border-rose-200 bg-rose-50 text-rose-800'
                              : 'border-sky-200 bg-sky-50 text-sky-800'
                          }`}
                        >
                          {c.intentTagZh}
                        </span>
                        {c.isReplyToFirstComment && (
                          <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-white shrink-0">
                            回复首评
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[10px] text-slate-500 truncate max-w-[200px]" title={c.videoTitle}>
                        {c.videoTitle}
                      </span>
                    </div>

                    <p className="rounded bg-white px-2.5 py-1.5 text-xs text-slate-800 border border-slate-100">
                      “{c.text}”
                    </p>

                    {c.isSpamSuspect ? (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-rose-700">命中垃圾引流特征，建议直接隐藏而非回复</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={isModerating}
                            onClick={() => void handleModerateComment(c, 'hide')}
                            className="rounded border border-rose-300 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-800 hover:bg-rose-100 whitespace-nowrap"
                          >
                            隐藏垃圾评论
                          </button>
                          <button
                            type="button"
                            disabled={isModerating}
                            onClick={() => void handleModerateComment(c, 'ignore')}
                            className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 whitespace-nowrap"
                          >
                            忽略
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[10px] text-slate-500">
                          <span>
                            {c.hasAiDraft ? '已预填草稿（可直接编辑）' : '已自动生成零 AI 规则草稿（0 额度，可直接改写）'}
                          </span>
                          <button
                            type="button"
                            onClick={() => setReplyDrafts((prev) => ({ ...prev, [c.id]: c.localReply }))}
                            className="text-slate-600 hover:text-slate-900 underline"
                          >
                            重置为本地规则草稿
                          </button>
                        </div>
                        <div className="flex flex-col gap-1.5 sm:flex-row">
                          <input
                            type="text"
                            aria-label={`今日待办回复 ${c.author}`}
                            maxLength={200}
                            value={value}
                            onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))}
                            className="flex-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                          />
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={isSending || isModerating || !value.trim()}
                              onClick={() => void handleSendCommentReply(c)}
                              className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                            >
                              <Send className="h-3 w-3" />
                              {isSending ? '发送中…' : '一键回复'}
                            </button>
                            <button
                              type="button"
                              disabled={isSending || isModerating}
                              onClick={() => void handleModerateComment(c, 'ignore')}
                              className="rounded border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 whitespace-nowrap"
                            >
                              忽略
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
