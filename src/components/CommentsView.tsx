import React, { useMemo, useState } from 'react';
import { EyeOff, Info, MessageSquare, RefreshCw, Send, Sparkles } from 'lucide-react';
import type { CommentRecord } from '../domain/types';
import { isOwnerAuthoredComment } from '../domain/reconcile-local';
import { readJsonResponse } from '../lib/api-fetch';
import { formatUtc8DateTime, matchesSearchTokens, shortCode } from '../lib/studio-display';
import type { StudioState } from '../types/ui';
import { PaginationBar, paginateSlice } from './PaginationBar';

interface CommentsViewProps {
  state: StudioState;
  onRefresh: () => Promise<void>;
}

function commentStatusMeta(status: CommentRecord['status']): { label: string; cls: string } {
  if (status === 'inbox') return { label: '待处理', cls: 'border-amber-200 bg-amber-50 text-amber-800' };
  if (status === 'replied') return { label: '已回复', cls: 'border-emerald-200 bg-emerald-50 text-emerald-700' };
  if (status === 'hidden') return { label: '已隐藏', cls: 'border-slate-200 bg-slate-100 text-slate-600' };
  return { label: '已忽略', cls: 'border-slate-200 bg-slate-50 text-slate-500' };
}

export const CommentsView: React.FC<CommentsViewProps> = ({ state, onRefresh }) => {
  const [filter, setFilter] = useState<'inbox' | 'all'>('inbox');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 10;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const postedFirstSet = useMemo(() => {
    const set = new Set<string>();
    for (const v of state.videos) {
      if (v.first_comment?.trim()) {
        set.add(v.first_comment.replace(/\s+/g, ' ').trim().toLowerCase());
      }
    }
    for (const sp of state.specs) {
      if (sp.spec.publish.first_comment?.trim()) {
        set.add(sp.spec.publish.first_comment.replace(/\s+/g, ' ').trim().toLowerCase());
      }
    }
    return set;
  }, [state.videos, state.specs]);

  const inboxOnlyComments = useMemo(
    () =>
      state.comments.filter(
        (c) =>
          c.status === 'inbox' &&
          !isOwnerAuthoredComment({
            author: c.author,
            text: c.text,
            isReplyToFirstComment: c.is_reply_to_first_comment,
            channelTitle: state.channel.title,
            postedFirstComments: postedFirstSet,
          })
      ),
    [state.comments, state.channel.title, postedFirstSet]
  );

  const visibleComments = useMemo(() => {
    const base = filter === 'inbox' ? inboxOnlyComments : state.comments;
    if (!searchQuery.trim()) return base;
    return base.filter((c) =>
      matchesSearchTokens(
        searchQuery,
        [c.text, c.author, c.video_title, c.yt_video_id, c.yt_comment_id],
        [{ prefix: '评论', id: c.id }]
      )
    );
  }, [inboxOnlyComments, state.comments, filter, searchQuery]);

  const pagedComments = useMemo(
    () => paginateSlice(visibleComments, page, PAGE_SIZE),
    [visibleComments, page]
  );

  const getDraftValue = (c: CommentRecord) => drafts[c.id] ?? c.ai_draft ?? '';

  const handleSync = async () => {
    setSyncing(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/comments/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: state.channel.id }),
      });
      const parsed = await readJsonResponse<{ syncedCount?: number; addedCount?: number }>(res, '拉取评论失败');
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: parsed.data.error ?? '拉取评论失败' });
      } else {
        setStatusMsg({
          ok: true,
          text: `已同步远端评论 ${parsed.data.syncedCount ?? 0} 条（新增 ${parsed.data.addedCount ?? 0} 条进入收件箱）`,
        });
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : '拉取评论失败' });
    } finally {
      setSyncing(false);
    }
  };

  const handleDraft = async (comment: CommentRecord, mode: 'ai' | 'local' = 'ai') => {
    setBusyId(comment.id);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/comments/${comment.id}/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const parsed = await readJsonResponse<{ comment?: { ai_draft?: string }; source?: string }>(
        res,
        mode === 'local' ? '本地起草失败' : 'AI 起草失败'
      );
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: parsed.data.error ?? '起草失败' });
      } else {
        setDrafts((prev) => ({ ...prev, [comment.id]: parsed.data.comment?.ai_draft ?? '' }));
        if (mode === 'local') {
          setStatusMsg({ ok: true, text: '已使用本地规则生成 0 AI 额度草稿，可微调后发送。' });
        }
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : '起草失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleSend = async (comment: CommentRecord) => {
    const text = getDraftValue(comment).trim();
    if (!text) return;
    setBusyId(comment.id);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/comments/${comment.id}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const parsed = await readJsonResponse(res, '发送失败');
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: parsed.data.error ?? '发送失败' });
      } else {
        setStatusMsg({ ok: true, text: `已回复 ${comment.author}（消耗 50 配额单位）` });
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : '发送回复失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleModerate = async (comment: CommentRecord, action: 'hide' | 'ignore') => {
    setBusyId(comment.id);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/comments/${comment.id}/moderate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const parsed = await readJsonResponse(res, '操作失败');
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: parsed.data.error ?? '操作失败' });
      } else {
        setStatusMsg({
          ok: true,
          text: action === 'hide' ? `已隐藏垃圾评论 (${comment.author})` : '已忽略评论',
        });
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : '评论处理失败' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex flex-wrap max-w-full items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setFilter('inbox');
              setPage(1);
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
              filter === 'inbox' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            待处理收件箱 ({inboxOnlyComments.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setFilter('all');
              setPage(1);
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
              filter === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            全部记录 ({state.comments.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setPage(1);
            }}
            placeholder="搜索评论、作者、评论·XXXX 或 YT ID…"
            aria-label="搜索评论"
            className="w-44 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
          />
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync()}
            className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            同步 YouTube 频道评论
          </button>
        </div>
      </div>

      <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white p-3.5 text-xs text-slate-600">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
        <span>
          优先级规则：对首评的回复 &gt; 提问评论 &gt; 正向互动 &gt; 垃圾评论。默认由 AI 按频道语气起草（{state.profile.brand.tone_rules}），经人工确认后发送；YouTube API 不支持置顶首评，需在 Studio 手动置顶。
        </span>
      </div>

      {statusMsg && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            statusMsg.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      <div className="space-y-3">
        {pagedComments.items.map((c) => {
          const isBusy = busyId === c.id;
          const statusMeta = commentStatusMeta(c.status);
          return (
            <div key={c.id} className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <MessageSquare className="h-3.5 w-3.5 text-slate-400" />
                  <span
                    title={c.id}
                    className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700"
                  >
                    {shortCode('评论', c.id)}
                  </span>
                  <span className="font-semibold text-slate-900">{c.author}</span>
                  <span className="text-slate-400">·</span>
                  <span className="font-mono text-slate-600">{c.video_title}</span>
                  {c.is_reply_to_first_comment && (
                    <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-white">
                      回复首评
                    </span>
                  )}
                  {c.is_question && (
                    <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                      观众提问
                    </span>
                  )}
                  {c.ai_suggested_action === 'hide' && (
                    <span className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 font-mono text-[10px] text-rose-700">
                      疑似垃圾建议隐藏
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono text-slate-500 tabular-nums">
                    权重 {c.priority_score} · {formatUtc8DateTime(c.created_at)}
                  </span>
                  <span className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${statusMeta.cls}`}>
                    {statusMeta.label}
                  </span>
                </div>
              </div>

              <p className="text-sm text-slate-800">{c.text}</p>

              {c.status === 'inbox' ? (
                <div className="space-y-2 border-t border-slate-100 pt-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      aria-label={`回复 ${c.author}`}
                      maxLength={200}
                      value={getDraftValue(c)}
                      onChange={(e) => setDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))}
                      placeholder="输入或点击「AI 起草」生成回复（≤ 200 字符）..."
                      className="flex-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDraft(c, 'local')}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                      >
                        本地草稿 (0 AI)
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDraft(c, 'ai')}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        AI 起草
                      </button>
                      <button
                        type="button"
                        disabled={isBusy || !getDraftValue(c).trim()}
                        onClick={() => void handleSend(c)}
                        className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Send className="h-3.5 w-3.5" />
                        确认发送
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleModerate(c, 'hide')}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 whitespace-nowrap"
                      >
                        <EyeOff className="h-3.5 w-3.5" />
                        隐藏
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                c.reply_text && (
                  <div className="rounded bg-slate-50 p-2.5 text-xs text-slate-700">
                    <span className="font-medium text-slate-900">已回复：</span>
                    {c.reply_text}
                    {c.replied_at && (
                      <span className="ml-2 font-mono text-[11px] text-slate-400">
                        ({formatUtc8DateTime(c.replied_at)} UTC+8)
                      </span>
                    )}
                  </div>
                )
              )}
            </div>
          );
        })}

        {visibleComments.length === 0 && (
          <div className="rounded-lg border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
            收件箱暂无待处理评论。
          </div>
        )}
      </div>
      {pagedComments.totalItems > 0 && (
        <div className="rounded-lg border border-slate-200 bg-white">
          <PaginationBar
            page={pagedComments.page}
            pageSize={PAGE_SIZE}
            totalItems={pagedComments.totalItems}
            onPageChange={setPage}
          />
        </div>
      )}
    </div>
  );
};
