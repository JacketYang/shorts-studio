import React, { useMemo, useState } from 'react';
import { Bot, CheckCircle2, Play, RefreshCw, AlertCircle, UserCheck } from 'lucide-react';
import { readJsonResponse } from '../lib/api-fetch';
import { formatUtc8DateTime } from '../lib/studio-display';
import type { ChannelAutopilotConfig } from '../domain/types';
import type { StudioState } from '../types/ui';

interface AutopilotCardProps {
  state: StudioState;
  onRefresh?: () => Promise<void>;
  onNavigate: (tab: string, intent?: string) => void;
}

const DEFAULT_CFG: ChannelAutopilotConfig = {
  enabled: false,
  auto_reply_comments: false,
  auto_publish_scheduled: false,
  daily_reply_cap: 15,
  last_run_at: null,
  last_run_status: null,
  last_run_summary: null,
  last_run_error: null,
};

export const AutopilotCard: React.FC<AutopilotCardProps> = ({ state, onRefresh, onNavigate }) => {
  const cfg = useMemo<ChannelAutopilotConfig>(
    () => ({ ...DEFAULT_CFG, ...(state.profile.autopilot ?? {}) }),
    [state.profile.autopilot]
  );

  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const oauthReady = Boolean(state.channel.oauth_connected);
  const dueScheduledCount = useMemo(() => {
    const renderMap = new Map(state.renders.map((r) => [r.id, r]));
    return state.videos.filter(
      (v) =>
        v.state === 'scheduled' &&
        !v.yt_video_id &&
        Date.parse(v.scheduled_at) <= Date.now() &&
        Boolean(renderMap.get(v.render_id)?.media_ready)
    ).length;
  }, [state.videos, state.renders]);

  const pendingInboxCount = useMemo(
    () => state.comments.filter((c) => c.status === 'inbox' && c.ai_suggested_action !== 'hide').length,
    [state.comments]
  );

  const savePatch = async (
    patch: Partial<Pick<ChannelAutopilotConfig, 'enabled' | 'auto_reply_comments' | 'auto_publish_scheduled' | 'daily_reply_cap'>>
  ) => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/channels/${state.channel.id}/autopilot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const parsed = await readJsonResponse(res, '保存自动运营设置失败');
      if (!parsed.ok) {
        throw new Error(parsed.data.error || '保存自动运营设置失败');
      }
      if (onRefresh) await onRefresh();
    } catch (err: unknown) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    setRunning(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/channels/${state.channel.id}/autopilot/run-now`, {
        method: 'POST',
      });
      const parsed = await readJsonResponse<{ ok?: boolean; summary?: string }>(res, '执行自动运营巡检失败');
      if (!parsed.ok) {
        throw new Error(parsed.data.error || '执行自动运营巡检失败');
      }
      const data = parsed.data;
      setNotice({
        ok: data.ok !== false,
        text: data.summary || '巡检已完成',
      });
      if (onRefresh) await onRefresh();
    } catch (err: unknown) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : '巡检失败' });
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white">
            <Bot className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">无人值守自动运营</h2>
              <span
                className={`text-xs font-medium ${
                  cfg.enabled && oauthReady ? 'text-emerald-700' : 'text-slate-500'
                }`}
              >
                {cfg.enabled && oauthReady ? '运行中 · 每 15 分钟巡检' : '未开启'}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              服务端后台自动执行：评论回复（过滤垃圾与自评）、到期已出片视频发布与首评。选片已锁定高留存 25–30s 古典音乐 + 钟摆/物理，屏蔽 sorting / sortrace / rps。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={running || !oauthReady}
            onClick={() => void handleRunNow()}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {running ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            立即执行一轮
          </button>
        </div>
      </div>

      {!oauthReady && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span>当前频道尚未完成 YouTube OAuth 授权，启用自动运营前需先连接频道。</span>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="font-medium underline hover:text-amber-700"
          >
            去连接 YouTube
          </button>
        </div>
      )}

      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
        <label className="flex items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 p-3 cursor-pointer">
          <div>
            <div className="text-xs font-semibold text-slate-900">启用 24/7 自动运营</div>
            <div className="mt-0.5 text-[11px] text-slate-500">服务端常驻定时巡检总开关</div>
          </div>
          <input
            type="checkbox"
            checked={cfg.enabled}
            disabled={saving || !oauthReady}
            onChange={(e) => void savePatch({ enabled: e.target.checked })}
            className="mt-0.5 h-4 w-4 accent-slate-900"
          />
        </label>

        <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3">
          <label className="flex items-start justify-between gap-3 cursor-pointer">
            <div>
              <div className="text-xs font-semibold text-slate-900">自动回复观众评论</div>
              <div className="mt-0.5 text-[11px] text-slate-500">待处理 {pendingInboxCount} 条</div>
            </div>
            <input
              type="checkbox"
              checked={cfg.auto_reply_comments}
              disabled={saving || !oauthReady}
              onChange={(e) => void savePatch({ auto_reply_comments: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-slate-900"
            />
          </label>
          <div className="mt-2 flex items-center justify-between text-[11px] text-slate-600">
            <span>每日上限</span>
            <select
              aria-label="每日自动回复上限"
              value={cfg.daily_reply_cap}
              disabled={saving}
              onChange={(e) => void savePatch({ daily_reply_cap: Number(e.target.value) })}
              className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-mono text-slate-800"
            >
              {[5, 10, 15, 30].map((n) => (
                <option key={n} value={n}>
                  {n} 条/天
                </option>
              ))}
            </select>
          </div>
        </div>

        <label className="flex items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 p-3 cursor-pointer">
          <div>
            <div className="text-xs font-semibold text-slate-900">到期自动发布视频（含首评）</div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              当前到期可发 {dueScheduledCount} 条 · 每次最多发 1 条
            </div>
          </div>
          <input
            type="checkbox"
            checked={cfg.auto_publish_scheduled}
            disabled={saving || !oauthReady}
            onChange={(e) => void savePatch({ auto_publish_scheduled: e.target.checked })}
            className="mt-0.5 h-4 w-4 accent-slate-900"
          />
        </label>
      </div>

      {notice && (
        <div
          className={`mt-3 flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${
            notice.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {notice.ok ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <AlertCircle className="h-3.5 w-3.5 shrink-0" />}
          <span>{notice.text}</span>
        </div>
      )}

      <div className="mt-3 flex flex-col gap-2 border-t border-slate-100 pt-3 text-xs text-slate-600 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 truncate">
          <span className="font-medium text-slate-700">最近巡检：</span>
          {cfg.last_run_at ? (
            <span>
              {formatUtc8DateTime(cfg.last_run_at)} · {cfg.last_run_summary || '完成'}
            </span>
          ) : (
            <span className="text-slate-400">尚未执行</span>
          )}
        </div>
      </div>

      <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700">
        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
          <UserCheck className="h-3.5 w-3.5 text-slate-600" />
          <span>仅需你介入的 2 件事</span>
        </div>
        <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-slate-600">
          <li>每周在浏览器工作台点一次批量生成 7 条 25–30s 储备 MP4（渲染引擎依赖浏览器 Canvas / WebAudio）。</li>
          <li>发片后在 YouTube Studio 把 Shorts 的 Related Video 指向长视频 <span className="font-mono text-slate-800">LBxvIs-DwWs</span>（YouTube API 不开放此字段）。</li>
        </ol>
      </div>
    </section>
  );
};
