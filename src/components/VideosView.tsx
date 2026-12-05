import React, { useMemo, useState } from 'react';
import { BarChart3, ChevronDown, ChevronUp, Edit3, EyeOff, FileSpreadsheet, Layers, RefreshCw, ShieldCheck, Sparkles, Trash2 } from 'lucide-react';
import type { RemoteVideo } from '../domain/types';
import { postAiWithPolling, readJsonResponse } from '../lib/api-fetch';
import {
  aiProviderLabel,
  formatUtc8DateTime,
  matchesSearchTokens,
  performanceTierLabel,
  privacyLabel,
  shortCode,
} from '../lib/studio-display';
import type { StudioState } from '../types/ui';
import { buildCatalog } from '../workbench/catalog/catalog';
import { reconcileRemoteVideosToWorkbench } from '../workbench/reconcile';
import { PaginationBar, paginateSlice } from './PaginationBar';

interface VideosViewProps {
  state: StudioState;
  onRefresh: () => Promise<void>;
  onNavigate: (tab: string) => void;
}

const SAMPLE_STUDIO_CSV = `Content,Video title,Video publish time,Duration,Views,Engaged views,Average percentage viewed,Average view duration,Subscribers gained,Watch time (hours)
YT_CSV_01,Canon in D on Spinning Pentagon Xylophone,2026-11-12,26,12400,7936,104.2%,27,32,93.0
YT_CSV_02,16 Balls 4 Bins Spiral Gate,2026-11-11,22,1180,510,79.5%,17,1,5.6
YT_CSV_03,消防安全巡检实操要点,2024-07-10,380,2,1,12.0%,45,0,0.02`;

const BUCKET_LABELS: Record<'core_60' | 'adjacent_30' | 'explore_10', string> = {
  core_60: '60% 主打 (Core)',
  adjacent_30: '30% 相邻 (Adjacent)',
  explore_10: '10% 探索 (Explore)',
};

export const VideosView: React.FC<VideosViewProps> = ({ state, onRefresh, onNavigate }) => {
  const [subTab, setSubTab] = useState<'all' | 'legacy' | 'csv' | 'scoreboard'>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [csvText, setCsvText] = useState(SAMPLE_STUDIO_CSV);
  const [statusMsg, setStatusMsg] = useState<{
    ok: boolean;
    text: string;
    actionUrl?: string;
    actionLabel?: string;
    needsReauth?: boolean;
  } | null>(null);
  const [sequelReadyCount, setSequelReadyCount] = useState<number>(0);
  const [expandCount, setExpandCount] = useState<2 | 3 | 4>(3);
  const [deleteTarget, setDeleteTarget] = useState<RemoteVideo | null>(null);
  const [confirmTitle, setConfirmTitle] = useState('');
  const [editTarget, setEditTarget] = useState<RemoteVideo | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [expandedCurveId, setExpandedCurveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showExpansion, setShowExpansion] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [privacyFilter, setPrivacyFilter] = useState<'all' | 'public' | 'unlisted' | 'private'>('all');
  const [videosPage, setVideosPage] = useState(1);
  const [armsPage, setArmsPage] = useState(1);
  const VIDEOS_PAGE_SIZE = 15;
  const ARMS_PAGE_SIZE = 10;

  const sched = state.channel.sync_schedule;
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [schedEnabled, setSchedEnabled] = useState<boolean>(sched?.enabled ?? false);
  const [schedRunsPerDay, setSchedRunsPerDay] = useState<1 | 2 | 3 | 4 | 6>(sched?.runs_per_day ?? 3);
  const [schedBusy, setSchedBusy] = useState(false);

  React.useEffect(() => {
    if (state.channel.sync_schedule) {
      setSchedEnabled(state.channel.sync_schedule.enabled);
      setSchedRunsPerDay(state.channel.sync_schedule.runs_per_day);
    }
  }, [state.channel.id, state.channel.sync_schedule?.enabled, state.channel.sync_schedule?.runs_per_day]);

  // T13：把每条 arm 对应的 arc / fx 找出来。arm 的 key 是
  // `${mechanic} · ${hook_style}`，与 bandit 里的拼法一致。
  // 旧视频没有这两个字段时显示 "-"。
  const { arcByArm, fxByArm } = useMemo(() => {
    const arc = new Map<string, string>();
    const fx = new Map<string, string>();
    const specByTitle = new Map(
      (state.specs ?? []).map((sr) => [sr.spec.publish.title.toLowerCase(), sr.spec]),
    );
    for (const v of state.remote_videos ?? []) {
      const sp = specByTitle.get(v.title.toLowerCase());
      if (!sp) continue;
      const key = `${sp.axes.mechanic} · ${sp.axes.hook_style}`;
      const arcPreset = sp.axes.arc_preset ?? sp.scene.arc?.preset;
      const fxLevel = sp.axes.fx_level ?? sp.scene.style?.fx?.level;
      // 同一 arm 可能有多条视频，取第一个有值的
      if (arcPreset && !arc.has(key)) arc.set(key, arcPreset);
      if (typeof fxLevel === 'number' && !fx.has(key)) fx.set(key, String(fxLevel));
    }
    return { arcByArm: arc, fxByArm: fx };
  }, [state.remote_videos, state.specs]);

  // T13：各 arc 的平均继续观看率。至少 3 条样本才显示数字。
  const arcStayedStats = useMemo(() => {
    const acc = new Map<string, { sum: number; n: number }>();
    const specByTitle = new Map(
      (state.specs ?? []).map((sr) => [sr.spec.publish.title.toLowerCase(), sr.spec]),
    );
    for (const v of state.remote_videos ?? []) {
      if (v.is_legacy) continue;
      const sp = specByTitle.get(v.title.toLowerCase());
      if (!sp) continue;
      const arcPreset = sp.axes.arc_preset ?? sp.scene.arc?.preset;
      if (!arcPreset) continue;
      const cur = acc.get(arcPreset) ?? { sum: 0, n: 0 };
      cur.sum += v.stayed_to_watch_pct;
      cur.n += 1;
      acc.set(arcPreset, cur);
    }
    return [...acc.entries()]
      .map(([preset, { sum, n }]) => ({ preset, n, avg: n > 0 ? sum / n : 0 }))
      .sort((a, b) => b.avg - a.avg);
  }, [state.remote_videos, state.specs]);

  const recipes = useMemo(() => buildCatalog(), []);
  const reconciliation = useMemo(
    () =>
      reconcileRemoteVideosToWorkbench({
        recipes,
        remoteVideos: state.remote_videos,
        specs: state.specs,
        videos: state.videos,
        manualLinks: state.workbench_links,
      }),
    [recipes, state.remote_videos, state.specs, state.videos, state.workbench_links]
  );

  const displayedVideos = useMemo(() => {
    const base =
      subTab === 'legacy'
        ? state.remote_videos.filter((v) => v.is_legacy)
        : state.remote_videos;
    return base.filter((v) => {
      if (privacyFilter !== 'all' && v.privacy !== privacyFilter) return false;
      if (!searchQuery.trim()) return true;
      const vid = state.videos.find((lv) => lv.yt_video_id === v.yt_video_id);
      return matchesSearchTokens(
        searchQuery,
        [v.title, v.yt_video_id, v.series_tag],
        [
          { prefix: '视频', id: v.id },
          { prefix: '排期', id: vid?.id },
          { prefix: '规格', id: vid?.spec_id },
          { prefix: '渲染', id: vid?.render_id },
        ]
      );
    });
  }, [subTab, state.remote_videos, state.videos, searchQuery, privacyFilter]);

  const pagedVideos = useMemo(
    () => paginateSlice(displayedVideos, videosPage, VIDEOS_PAGE_SIZE),
    [displayedVideos, videosPage]
  );

  const pagedArms = useMemo(
    () => paginateSlice(state.scoreboard.arms, armsPage, ARMS_PAGE_SIZE),
    [state.scoreboard.arms, armsPage]
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSyncRemote = async () => {
    setBusy(true);
    setStatusMsg(null);
    setSequelReadyCount(0);
    try {
      const res = await fetch(`/api/channels/${encodeURIComponent(state.channel.id)}/sync`, {
        method: 'POST',
      });
      const parsed = await readJsonResponse<{
        syncedCount?: number;
        quotaUsed?: number;
        analyticsMatchedCount?: number;
        analyticsSource?: string;
        analyticsWarning?: string;
        analyticsEnableUrl?: string;
        analyticsNeedsReauth?: boolean;
        reconciledWorkbenchCount?: number;
      }>(res, '同步 YouTube 远端视频失败');
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: parsed.data.error ?? '同步 YouTube 远端视频失败' });
      } else {
        const anaCount = parsed.data.analyticsMatchedCount ?? 0;
        const anaNote =
          anaCount > 0
            ? `，其中 ${anaCount} 条已拉取 YouTube Analytics 真实留存/分享/涨粉数据`
            : parsed.data.analyticsWarning
              ? `（Analytics 提示：${parsed.data.analyticsWarning}）`
              : '（新视频 Analytics 数据尚未生成时暂用估算，可稍后再同步或导入 Studio CSV）';
        const wbCount = parsed.data.reconciledWorkbenchCount ?? 0;
        const wbNote = wbCount > 0 ? `；已自动反查匹配工坊已发配方 ${wbCount} 条` : '';
        setStatusMsg({
          ok: true,
          text: `已从 YouTube API 同步 ${parsed.data.syncedCount ?? 0} 条远端视频${anaNote}${wbNote}（消耗配额 ${
            parsed.data.quotaUsed ?? 0
          } 单位）`,
          actionUrl: parsed.data.analyticsEnableUrl,
          actionLabel: parsed.data.analyticsEnableUrl ? '前往开启 Analytics API ↗' : undefined,
          needsReauth: parsed.data.analyticsNeedsReauth,
        });
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? `同步失败：${err.message}` : '同步远端视频请求失败' });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSyncSchedule = async (runNow = false) => {
    setSchedBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/channels/${encodeURIComponent(state.channel.id)}/sync-schedule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: schedEnabled,
          runs_per_day: schedRunsPerDay,
          run_now: runNow,
        }),
      });
      const parsed = await readJsonResponse<{
        sync_schedule?: { enabled: boolean; runs_per_day: number; interval_hours: number; next_auto_sync_at: string | null };
        syncResult?: { syncedCount?: number; analyticsMatchedCount?: number };
      }>(res, '保存定时拉取设置失败');
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: parsed.data.error ?? '保存定时拉取设置失败' });
      } else {
        const s = parsed.data.sync_schedule;
        const syncNote = parsed.data.syncResult
          ? `；已立即拉取 ${parsed.data.syncResult.syncedCount ?? 0} 条视频`
          : '';
        setStatusMsg({
          ok: true,
          text: s?.enabled
            ? `已启用后台定时拉取：每日 ${s.runs_per_day} 次（每 ${s.interval_hours} 小时）${syncNote}`
            : `已关闭后台定时自动拉取${syncNote}`,
        });
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? `保存定时设置失败：${err.message}` : '保存定时拉取设置失败',
      });
    } finally {
      setSchedBusy(false);
    }
  };

  const handleGenerateNextEpisode = async (video: RemoteVideo) => {
    setBusy(true);
    setStatusMsg(null);
    setSequelReadyCount(0);
    try {
      const netSubs = video.subs_gained - video.subs_lost;
      const summary = `Views=${video.views}, Engaged=${video.engaged_views}, Stayed=${video.stayed_to_watch_pct.toFixed(
        1
      )}%, AvgViewPct=${video.avg_view_pct.toFixed(1)}%, NetSubs=${netSubs}, Tier=${video.performance_tier ?? 'solid'}`;
      const parsed = await postAiWithPolling<{
        created?: unknown[];
        series?: { title?: string; nextEpisodeStart?: number };
        model?: string;
        cost_usd?: number;
      }>(
        '/api/ai/next-episode',
        {
          channelId: state.channel.id,
          sourceVideoId: video.id,
          sourceTitle: video.title,
          sourceMetricsSummary: summary,
        },
        {
          fallbackError: '生成下一集失败',
          onProgress: (p) => {
            const sec = Math.floor(p.elapsed_ms / 1000);
            setStatusMsg({
              ok: true,
              text: `正在后台调用 ${aiProviderLabel((p.provider as 'gemini' | 'openai-compatible' | 'anthropic') ?? 'gemini')} · ${
                p.model || 'AI'
              }（思考档位 ${p.thinking_level ?? 'max'}）深度策划续集… 已耗时 ${sec}s`,
            });
          },
        }
      );
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: `「做下一集」失败：${parsed.data.error ?? '生成下一集失败'}` });
      } else {
        const count = Array.isArray(parsed.data.created) ? parsed.data.created.length : 0;
        const epLabel = parsed.data.series
          ? `（系列 ${parsed.data.series.title} 第 ${parsed.data.series.nextEpisodeStart} 集起）`
          : '';
        setSequelReadyCount(count);
        setStatusMsg({
          ok: true,
          text: `已基于「${video.title}」生成 ${count} 条合规续集创意${epLabel}（模型 ${parsed.data.model ?? 'AI'} · $${Number(
            parsed.data.cost_usd ?? 0
          ).toFixed(4)}）`,
        });
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? `「做下一集」请求异常：${err.message}` : '「做下一集」请求失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleExpandBatch = async (mode: 'local' | 'ai') => {
    setBusy(true);
    setStatusMsg(null);
    setSequelReadyCount(0);
    try {
      const parsed = await postAiWithPolling<{
        created?: unknown[];
        model?: string;
        cost_usd?: number;
      }>(
        '/api/analytics/expand-batch',
        {
          channelId: state.channel.id,
          count: expandCount,
          mode,
        },
        {
          fallbackError: '数据扩散创作失败',
          onProgress:
            mode === 'ai'
              ? (p) => {
                  const sec = Math.floor(p.elapsed_ms / 1000);
                  setStatusMsg({
                    ok: true,
                    text: `正在后台调用 ${aiProviderLabel(
                      (p.provider as 'gemini' | 'openai-compatible' | 'anthropic') ?? 'gemini'
                    )} · ${p.model || 'AI'}（思考档位 ${p.thinking_level ?? 'max'}）数据驱动扩散中… 已耗时 ${sec}s`,
                  });
                }
              : undefined,
        }
      );
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: `数据扩散创作失败：${parsed.data.error ?? '请求错误'}` });
      } else {
        const count = Array.isArray(parsed.data.created) ? parsed.data.created.length : 0;
        setSequelReadyCount(count);
        setStatusMsg({
          ok: true,
          text:
            mode === 'local'
              ? `已完成无 AI 数据合规扩散：基于高表现爆款与 60/30/10 配比生成 ${count} 条可发布 VideoSpec（已通过公版音频/防撞/9:16 校验）`
              : `已完成 AI 数据驱动扩散：模型 ${parsed.data.model ?? 'AI'} 生成 ${count} 条合规 VideoSpec（$${Number(
                  parsed.data.cost_usd ?? 0
                ).toFixed(4)}）`,
        });
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? `数据扩散创作异常：${err.message}` : '数据扩散创作请求失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleBatchPrivacy = async (privacy: 'unlisted' | 'private') => {
    if (selectedIds.length === 0) return;
    setBusy(true);
    setStatusMsg(null);
    setSequelReadyCount(0);
    try {
      const res = await fetch('/api/videos/batch-privacy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: state.channel.id,
          videoIds: selectedIds,
          privacy,
        }),
      });
      const parsed = await readJsonResponse<{ updatedCount?: number }>(res, '批量修改可见性失败');
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: parsed.data.error ?? '批量修改可见性失败' });
      } else {
        setStatusMsg({
          ok: true,
          text: `已将 ${parsed.data.updatedCount ?? 0} 条视频批量设为「${privacyLabel(privacy)}」并写入审计日志`,
        });
        setSelectedIds([]);
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? `批量修改失败：${err.message}` : '批量修改可见性失败' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportCsv = async () => {
    setBusy(true);
    setStatusMsg(null);
    setSequelReadyCount(0);
    try {
      const res = await fetch('/api/analytics/import-csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: state.channel.id,
          csvText,
        }),
      });
      const parsed = await readJsonResponse<{ importedCount?: number }>(res, 'CSV 导入失败');
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: parsed.data.error ?? 'CSV 导入失败' });
      } else {
        setStatusMsg({
          ok: true,
          text: `已解析并更新 ${parsed.data.importedCount ?? 0} 条视频指标快照（含继续观看率估算与评分分层）`,
        });
        await onRefresh();
        setSubTab('all');
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? `CSV 导入异常：${err.message}` : 'CSV 导入失败' });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/remote-videos/${deleteTarget.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: state.channel.id,
          confirmTitle,
        }),
      });
      const parsed = await readJsonResponse(res, '删除失败');
      if (!parsed.ok) {
        setStatusMsg({ ok: false, text: parsed.data.error ?? '删除失败' });
      } else {
        setStatusMsg({ ok: true, text: `已删除远端记录「${deleteTarget.title}」并记录审计日志` });
        setDeleteTarget(null);
        setConfirmTitle('');
        await onRefresh();
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? `删除异常：${err.message}` : '删除请求失败' });
    } finally {
      setBusy(false);
    }
  };

  const renderRetentionCurve = (video: RemoteVideo) => {
    const curve = video.retention_curve ?? [];
    if (curve.length < 2) {
      return (
        <div className="text-xs text-slate-500">
          暂无分段留存曲线快照（连接 YouTube OAuth 并同步后自动拉取 audienceWatchRatio）。
        </div>
      );
    }

    const width = 440;
    const height = 110;
    const padX = 28;
    const padY = 14;
    const innerW = width - padX * 2;
    const innerH = height - padY * 2;
    const maxY = Math.max(1.2, ...curve.map((p) => p.watch_ratio));

    const points = curve
      .map((p) => {
        const x = padX + Math.max(0, Math.min(1, p.ratio)) * innerW;
        const y = padY + (1 - p.watch_ratio / maxY) * innerH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

    const baselineY = padY + (1 - 1 / maxY) * innerH;
    const startRatio = curve[0]?.watch_ratio ?? 0;
    const midPoint = curve[Math.floor(curve.length / 2)];
    const endRatio = curve[curve.length - 1]?.watch_ratio ?? 0;

    return (
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="overflow-x-auto">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="h-28 w-full max-w-[440px] rounded border border-slate-200 bg-white"
            role="img"
            aria-label={`${video.title} 留存曲线`}
          >
            <line
              x1={padX}
              y1={baselineY}
              x2={width - padX}
              y2={baselineY}
              stroke="#cbd5e1"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <polyline fill="none" stroke="#0f172a" strokeWidth="2" points={points} />
            {curve.map((p, idx) => {
              const cx = padX + Math.max(0, Math.min(1, p.ratio)) * innerW;
              const cy = padY + (1 - p.watch_ratio / maxY) * innerH;
              return <circle key={idx} cx={cx} cy={cy} r="2.5" fill="#0f172a" />;
            })}
            <text x={4} y={baselineY + 3} fontSize="9" fill="#64748b">
              100%
            </text>
            <text x={padX} y={height - 2} fontSize="9" fill="#64748b">
              0s
            </text>
            <text x={width - padX - 18} y={height - 2} fontSize="9" fill="#64748b">
              {video.duration_sec}s
            </text>
          </svg>
        </div>
        <div className="grid grid-cols-3 gap-3 text-xs font-mono tabular-nums">
          <div className="rounded border border-slate-200 bg-white px-3 py-2">
            <div className="font-sans text-[11px] text-slate-500">开场留存</div>
            <div className="mt-0.5 font-semibold text-slate-900">{(startRatio * 100).toFixed(0)}%</div>
          </div>
          <div className="rounded border border-slate-200 bg-white px-3 py-2">
            <div className="font-sans text-[11px] text-slate-500">中段 (50%)</div>
            <div className="mt-0.5 font-semibold text-slate-900">
              {((midPoint?.watch_ratio ?? 0) * 100).toFixed(0)}%
            </div>
          </div>
          <div className="rounded border border-slate-200 bg-white px-3 py-2">
            <div className="font-sans text-[11px] text-slate-500">完播/循环尾</div>
            <div className="mt-0.5 font-semibold text-slate-900">{(endRatio * 100).toFixed(0)}%</div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
          {[
            { id: 'all', label: `全部视频 (${state.remote_videos.length})` },
            { id: 'legacy', label: `旧视频治理 (${state.remote_videos.filter((v) => v.is_legacy).length})` },
            { id: 'scoreboard', label: '机制记分牌' },
            { id: 'csv', label: '导入 Studio CSV' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSubTab(tab.id as typeof subTab);
                setVideosPage(1);
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                subTab === tab.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || schedBusy}
            onClick={handleSyncRemote}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            同步 YouTube 远端视频
          </button>

          <button
            type="button"
            data-testid="toggle-sync-schedule-btn"
            onClick={() => setScheduleOpen((v) => !v)}
            aria-expanded={scheduleOpen}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
              sched?.enabled
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <span>
              {sched?.enabled
                ? `定时拉取 · 每日 ${sched.runs_per_day} 次 (每${sched.interval_hours}h)`
                : '定时拉取设置 (未开启)'}
            </span>
            {scheduleOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>

          {(subTab === 'all' || subTab === 'legacy') && (
            <>
              {state.remote_videos.some((v) => v.is_legacy && v.privacy === 'public') && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      state.remote_videos.filter((v) => v.is_legacy && v.privacy === 'public').map((v) => v.id)
                    )
                  }
                  className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  全选旧中文视频 ({state.remote_videos.filter((v) => v.is_legacy && v.privacy === 'public').length})
                </button>
              )}
              {selectedIds.length > 0 && (
                <>
                  <span className="text-xs text-slate-600">已选 {selectedIds.length} 条</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleBatchPrivacy('unlisted')}
                    className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    批量设为不公开 (Unlisted)
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleBatchPrivacy('private')}
                    className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    批量设为私享
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {scheduleOpen && (
        <div
          data-testid="sync-schedule-panel"
          className="rounded-lg border border-slate-200 bg-white px-4 py-3.5 text-xs text-slate-700 space-y-3 shadow-2xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="font-semibold text-slate-900">
                后台定时自动拉取 YouTube 频道视频与 Analytics 数据
              </div>
              <div className="text-[11px] text-slate-500">
                仅在频道已连接 OAuth 且服务在线时按周期执行；支持随 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px]">/api/cron/tick</code> 或内建定时器触发。
              </div>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-medium text-slate-800">
              <input
                type="checkbox"
                data-testid="sync-schedule-enabled-checkbox"
                checked={schedEnabled}
                onChange={(e) => setSchedEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900"
              />
              <span>{schedEnabled ? '已启用自动拉取' : '启用自动拉取'}</span>
            </label>
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-slate-600">每日拉取频次（点击切换）</div>
            <div className="flex flex-wrap gap-2">
              {([
                { n: 1 as const, label: '每日 1 次', sub: '每 24h · 约 8 配额/天' },
                { n: 2 as const, label: '每日 2 次', sub: '每 12h · 约 16 配额/天' },
                { n: 3 as const, label: '每日 3 次（推荐）', sub: '每 8h · 约 24 配额/天' },
                { n: 4 as const, label: '每日 4 次', sub: '每 6h · 高频日更 2+ 条适用' },
                { n: 6 as const, label: '每日 6 次', sub: '每 4h · 新爆款冲量观察' },
              ]).map((opt) => {
                const active = schedRunsPerDay === opt.n;
                return (
                  <button
                    key={opt.n}
                    type="button"
                    data-testid={`sync-runs-${opt.n}-btn`}
                    onClick={() => setSchedRunsPerDay(opt.n)}
                    className={`rounded-md border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-semibold leading-tight">{opt.label}</div>
                    <div className={`mt-0.5 text-[10px] ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                      {opt.sub}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
            <span className="font-semibold text-slate-800">频次建议依据：</span>
            推荐 <strong>每日 3 次（每 8 小时）</strong>：单次拉取频道列表 + 视频统计约消耗 <strong>5–10 配额单位</strong>，每日 3 次仅占 YouTube Data API 默认 10,000 免费配额的 <strong>&lt;0.3%</strong>，同时能覆盖北美/欧洲 Shorts 首波分发、晚间流量高峰以及 Analytics v2 分批结算；YouTube 留存率与 Engaged Views 并非秒级刷新，高于 6 次/天没有额外收益。日更 ≥2 条时可调至 4 次/天，停更观察期用 2 次/天即可。
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-2.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600 font-mono tabular-nums">
              <span>
                下次计划：{sched?.next_auto_sync_at ? formatUtc8DateTime(sched.next_auto_sync_at) : '未排程'}
              </span>
              <span>
                上次自动：{sched?.last_auto_sync_at ? formatUtc8DateTime(sched.last_auto_sync_at) : '尚无记录'}
                {sched?.last_auto_sync_status === 'ok' && typeof sched.last_auto_sync_count === 'number'
                  ? ` · 同步 ${sched.last_auto_sync_count} 条`
                  : ''}
                {sched?.last_auto_sync_status === 'error' && sched.last_auto_sync_error
                  ? ` · 失败: ${sched.last_auto_sync_error}`
                  : ''}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="save-sync-schedule-btn"
                disabled={schedBusy || busy}
                onClick={() => handleSaveSyncSchedule(false)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                {schedBusy ? '保存中...' : '保存定时策略'}
              </button>
              <button
                type="button"
                data-testid="save-and-run-sync-btn"
                disabled={schedBusy || busy || !state.channel.oauth_connected}
                onClick={() => handleSaveSyncSchedule(true)}
                className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {schedBusy ? '执行中...' : '保存并立即拉取一次'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Data-Driven Channel Strategy Summary & Compliant Expansion (Collapsible details) */}
      {(subTab === 'all' || subTab === 'legacy') && (() => {
        const active = state.remote_videos.filter((v) => !v.is_legacy && v.views > 0);
        const legacyPublicCount = state.remote_videos.filter((v) => v.is_legacy && v.privacy === 'public').length;
        const topSub = [...active].sort((a, b) => b.subs_gained - a.subs_gained || b.engaged_views - a.engaged_views)[0];
        const topStayed = [...active].filter((v) => v.views >= 300).sort((a, b) => b.stayed_to_watch_pct - a.stayed_to_watch_pct)[0];
        const lowStayedCount = active.filter((v) => v.stayed_to_watch_pct > 0 && v.stayed_to_watch_pct < 38).length;
        return (
          <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs text-slate-700 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <Layers className="h-4 w-4 text-slate-600 shrink-0" />
                <span className="font-semibold text-slate-900">数据合规扩散创作 (60/30/10)</span>
                {active.length > 0 && (
                  <button
                    type="button"
                    aria-expanded={showExpansion}
                    onClick={() => setShowExpansion((v) => !v)}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                  >
                    {showExpansion ? '收起数据摘要' : '展开表现摘要'}
                    {showExpansion ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="扩散生成条数"
                  value={expandCount}
                  onChange={(e) => setExpandCount(Number(e.target.value) as 2 | 3 | 4)}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                >
                  <option value={2}>扩散 2 条</option>
                  <option value={3}>扩散 3 条</option>
                  <option value={4}>扩散 4 条</option>
                </select>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleExpandBatch('local')}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                  无 AI 合规扩散 ({expandCount}条)
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleExpandBatch('ai')}
                  className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  AI 数据扩散 ({expandCount}条)
                </button>
              </div>
            </div>

            {showExpansion && active.length > 0 && (
              <div className="grid grid-cols-1 gap-2 md:grid-cols-3 pt-1 border-t border-slate-100">
                <div className="rounded border border-slate-100 bg-slate-50 px-3 py-2">
                  <div className="text-[11px] text-slate-500">最高涨粉 / 主打扩产方向</div>
                  <div className="mt-0.5 font-medium text-slate-900 truncate">
                    {topSub ? `${topSub.title} (+${topSub.subs_gained} 订)` : '—'}
                  </div>
                </div>
                <div className="rounded border border-slate-100 bg-slate-50 px-3 py-2">
                  <div className="text-[11px] text-slate-500">最高继续观看率样本</div>
                  <div className="mt-0.5 font-medium text-slate-900 truncate">
                    {topStayed ? `${topStayed.stayed_to_watch_pct.toFixed(1)}% · ${topStayed.title}` : '—'}
                  </div>
                </div>
                <div className="rounded border border-slate-100 bg-slate-50 px-3 py-2">
                  <div className="text-[11px] text-slate-500">自动降权 / 待治理项</div>
                  <div className="mt-0.5 font-medium text-slate-900">
                    {lowStayedCount} 条低留存(&lt;38%)已避开 · {legacyPublicCount} 条旧视频待不公开
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {!state.channel.oauth_connected && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          <span>当前频道尚未完成 YouTube OAuth 授权，远端同步将以提示拦截；可前往「频道与设置」连接真实频道。</span>
          <button
            type="button"
            onClick={() => onNavigate('channels')}
            className="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
          >
            去连接 OAuth
          </button>
        </div>
      )}

      {statusMsg && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-xs font-medium ${
            statusMsg.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span className="min-w-0 flex-1">{statusMsg.text}</span>
          {(statusMsg.actionUrl || statusMsg.needsReauth || sequelReadyCount > 0) && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {statusMsg.actionUrl && (
                <a
                  href={statusMsg.actionUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded border border-emerald-400 bg-white px-2.5 py-1 text-emerald-900 hover:bg-emerald-100 whitespace-nowrap"
                >
                  {statusMsg.actionLabel ?? '打开设置页面 ↗'}
                </a>
              )}
              {statusMsg.needsReauth && (
                <button
                  type="button"
                  onClick={() => onNavigate('channels')}
                  className="rounded border border-amber-300 bg-white px-2.5 py-1 text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                >
                  前往频道与设置重新授权
                </button>
              )}
              {sequelReadyCount > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => onNavigate('library')}
                    className="rounded border border-emerald-300 bg-white px-2.5 py-1 text-emerald-900 hover:bg-emerald-100 whitespace-nowrap"
                  >
                    前往创意库查看
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('studio')}
                    className="rounded bg-slate-900 px-2.5 py-1 text-white hover:bg-slate-800 whitespace-nowrap"
                  >
                    前往制作与渲染
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {(subTab === 'all' || subTab === 'legacy') && (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
            <div className="inline-flex flex-wrap items-center gap-1 rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[11px]">
              {[
                { id: 'all', label: '全部可见性' },
                { id: 'public', label: '公开' },
                { id: 'unlisted', label: '不公开' },
                { id: 'private', label: '私享' },
              ].map((flt) => (
                <button
                  key={flt.id}
                  type="button"
                  onClick={() => {
                    setPrivacyFilter(flt.id as typeof privacyFilter);
                    setVideosPage(1);
                  }}
                  className={`rounded px-2.5 py-1 font-medium transition-colors whitespace-nowrap shrink-0 ${
                    privacyFilter === flt.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {flt.label}
                </button>
              ))}
            </div>
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setVideosPage(1);
              }}
              placeholder="搜索标题、视频/规格标识或 YT ID…"
              aria-label="搜索频道视频"
              className="w-48 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="w-10 px-4 py-3 whitespace-nowrap">选择</th>
                <th className="px-4 py-3">视频编号 / 标题 / 发布时间 (UTC+8)</th>
                <th className="px-4 py-3 whitespace-nowrap">可见状态</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">播放 / 深度观看</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">继续观看%</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">订阅净增</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">表现分层</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {pagedVideos.items.map((v) => {
                const isExpanded = expandedCurveId === v.id;
                const hasCurve = (v.retention_curve?.length ?? 0) >= 2;
                const tierMeta = performanceTierLabel(v.performance_tier);
                const videoCode = shortCode('视频', v.id);
                const wbMatch = reconciliation.byYtVideoId.get(v.yt_video_id);
                return (
                  <React.Fragment key={v.id}>
                    <tr className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          aria-label={`选择 ${v.title}`}
                          checked={selectedIds.includes(v.id)}
                          onChange={() => toggleSelect(v.id)}
                          className="h-4 w-4 rounded border-slate-300"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            title={`内部 ID: ${v.id} / YT: ${v.yt_video_id}`}
                            className="inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 shrink-0"
                          >
                            {videoCode}
                          </span>
                          <span className="font-medium text-slate-900">{v.title}</span>
                          {wbMatch && (
                            <button
                              type="button"
                              onClick={() => onNavigate('workbench')}
                              title={`已在视频工坊自动标记为「已发上 YouTube」（匹配方式：${wbMatch.confidence}）`}
                              className="inline-block rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-800 hover:bg-emerald-100"
                            >
                              工坊:{wbMatch.baseId}
                            </button>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {formatUtc8DateTime(v.published_at)} (UTC+8) · {v.duration_sec}秒 · YT:{v.yt_video_id}
                          {v.is_legacy ? ' · 历史旧视频' : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${
                            v.privacy === 'public'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : v.privacy === 'unlisted'
                                ? 'border-slate-200 bg-slate-50 text-slate-600'
                                : 'border-amber-200 bg-amber-50 text-amber-800'
                          }`}
                        >
                          {privacyLabel(v.privacy)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                        {v.views.toLocaleString()} / {v.engaged_views.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {v.stayed_to_watch_pct.toFixed(1)}%
                        {v.stayed_is_estimated ? ' (估算)' : ''}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                        {v.subs_gained - v.subs_lost >= 0 ? `+${v.subs_gained - v.subs_lost}` : v.subs_gained - v.subs_lost}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <span className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${tierMeta.toneClass}`}>
                          {tierMeta.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setExpandedCurveId(isExpanded ? null : v.id)}
                            aria-label={`留存曲线 ${v.title}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                          >
                            {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                            <span>{hasCurve ? '留存曲线' : '详情'}</span>
                          </button>
                          {!v.is_legacy && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleGenerateNextEpisode(v)}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-50"
                            >
                              <Sparkles className="h-3 w-3" />
                              做下一集
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditTarget(v);
                              setEditTitle(v.title);
                              setEditDescription('');
                            }}
                            aria-label={`编辑 ${v.title}`}
                            className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteTarget(v);
                              setConfirmTitle('');
                            }}
                            aria-label={`删除 ${v.title}`}
                            className="rounded border border-slate-200 p-1 text-slate-500 hover:border-rose-200 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-slate-50/80">
                        <td colSpan={8} className="px-4 py-3">
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                              <span className="font-medium text-slate-800">
                                观众留存曲线 (audienceWatchRatio) · 平均观看时长 {v.avg_view_sec}s ({v.avg_view_pct.toFixed(1)}%)
                              </span>
                              <span className="font-mono tabular-nums">
                                奖励分: {(v.reward_score ?? 0).toFixed(2)} · 互动: {v.likes} 赞 / {v.comments} 评 / {v.shares} 转
                              </span>
                            </div>
                            {renderRetentionCurve(v)}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {displayedVideos.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    当前筛选下暂无视频记录。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
          <PaginationBar
            page={pagedVideos.page}
            pageSize={VIDEOS_PAGE_SIZE}
            totalItems={pagedVideos.totalItems}
            onPageChange={setVideosPage}
          />
        </div>
      )}

      {subTab === 'scoreboard' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <BarChart3 className="h-4 w-4 text-slate-500" />
              Thompson Sampling 机制记分牌（下周 60 / 30 / 10 题材配比建议）
            </div>
            <p className="text-xs text-slate-700">{state.scoreboard.weeklyHighlight}</p>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                <div className="text-xs font-semibold text-slate-900">60% 主打扩产 (Core)</div>
                <div className="mt-1.5 space-y-1 font-mono text-xs text-slate-700">
                  {state.scoreboard.recommendedMix.core60.map((arm) => (
                    <div key={arm}>{arm}</div>
                  ))}
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                <div className="text-xs font-semibold text-slate-900">30% 相邻变体 (Adjacent)</div>
                <div className="mt-1.5 space-y-1 font-mono text-xs text-slate-700">
                  {state.scoreboard.recommendedMix.adjacent30.map((arm) => (
                    <div key={arm}>{arm}</div>
                  ))}
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                <div className="text-xs font-semibold text-slate-900">10% 全新探索 (Explore)</div>
                <div className="mt-1.5 space-y-1 font-mono text-xs text-slate-700">
                  {state.scoreboard.recommendedMix.explore10.map((arm) => (
                    <div key={arm}>{arm}</div>
                  ))}
                </div>
              </div>
            </div>

            {/* T13：各 arc 的平均继续观看率汇总。至少 3 条样本才显示数字。 */}
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <BarChart3 className="h-3.5 w-3.5 text-slate-500" />
                各 arc 的平均继续观看率
                <span className="font-normal text-slate-500">（每档至少 3 条样本才显示数字）</span>
              </div>
              {arcStayedStats.length === 0 ? (
                <div className="mt-2 rounded border border-slate-200 bg-white px-3 py-2 text-xs text-slate-500">
                  暂无 arc 数据。旧视频没有记录 arc，或还没有导入带 arc 的 Spec 的指标。
                </div>
              ) : (
                <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-5">
                  {arcStayedStats.map((row) => (
                    <div key={row.preset} className="rounded border border-slate-200 bg-white px-3 py-2">
                      <div className="font-mono text-[11px] text-slate-500">{row.preset}</div>
                      <div className="mt-0.5 text-sm font-semibold tabular-nums text-slate-900">
                        {row.n >= 3 ? `${row.avg.toFixed(1)}%` : '-'}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {row.n >= 3 ? `${row.n} 条样本` : `样本不足 (${row.n}/3)`}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-4">组合臂 (Mechanic · Hook)</th>
                    <th className="py-2 pr-4 text-right">视频数</th>
                    <th className="py-2 pr-4 text-right">总播放</th>
                    <th className="py-2 pr-4 text-right">平均奖励分</th>
                    <th className="py-2 pr-4 text-right">继续观看%</th>
                    <th className="py-2 pr-4 text-right">订阅 / 千播</th>
                    <th className="py-2 pr-4 text-right">arc</th>
                    <th className="py-2 pr-4 text-right">fx</th>
                    <th className="py-2 pr-4 text-right">TS 采样分</th>
                    <th className="py-2 text-right">下周配比槽位</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {pagedArms.items.map((arm) => (
                    <tr key={arm.arm} className="h-10">
                      <td className="py-2 pr-4 font-sans font-medium text-slate-900">{arm.arm}</td>
                      <td className="py-2 pr-4 text-right text-slate-700">{arm.count}</td>
                      <td className="py-2 pr-4 text-right text-slate-900">{arm.totalViews.toLocaleString()}</td>
                      <td className="py-2 pr-4 text-right text-slate-700">{arm.avgReward.toFixed(2)}</td>
                      <td className="py-2 pr-4 text-right text-slate-700">{arm.avgStayedPct.toFixed(1)}%</td>
                      <td className="py-2 pr-4 text-right text-slate-900">{arm.subsPer1k.toFixed(2)}</td>
                      <td className="py-2 pr-4 text-right text-slate-700">
                        {arcByArm.get(arm.arm) ?? '-'}
                      </td>
                      <td className="py-2 pr-4 text-right text-slate-700">
                        {fxByArm.get(arm.arm) ?? '-'}
                      </td>
                      <td className="py-2 pr-4 text-right font-semibold text-slate-900">
                        {arm.thompsonSampleScore.toFixed(2)}
                      </td>
                      <td className="py-2 text-right font-sans text-slate-700">
                        {BUCKET_LABELS[arm.allocationBucket]}
                      </td>
                    </tr>
                  ))}
                  {state.scoreboard.arms.length === 0 && (
                    <tr>
                      <td colSpan={10} className="py-4 text-center font-sans text-slate-500">
                        暂无已发布的非历史视频指标，导入 CSV 或同步 YouTube 数据后自动计算。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={pagedArms.page}
              pageSize={ARMS_PAGE_SIZE}
              totalItems={pagedArms.totalItems}
              onPageChange={setArmsPage}
            />
          </div>
        </div>
      )}

      {subTab === 'csv' && (
        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <FileSpreadsheet className="h-4 w-4 text-slate-500" />
              导入 YouTube Studio 导出 CSV
            </div>
            <div className="flex items-center gap-2">
              <label className="cursor-pointer rounded border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50">
                选择 .csv 文件
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = () => {
                      if (typeof reader.result === 'string') {
                        setCsvText(reader.result);
                      }
                    };
                    reader.readAsText(file, 'utf-8');
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => setCsvText(SAMPLE_STUDIO_CSV)}
                className="rounded border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
              >
                重置示例 CSV
              </button>
            </div>
          </div>
          <p className="text-xs text-slate-500">
            支持中英文 YouTube Studio 表头；当未包含继续观看率时，系统会自动使用 engagedViews / views 进行估算并标注。
          </p>
          <textarea
            aria-label="YouTube Studio CSV 内容"
            rows={8}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            className="w-full rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900"
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={handleImportCsv}
              className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              解析并更新频道指标
            </button>
          </div>
        </div>
      )}

      {/* Edit Metadata Dialog */}
      {editTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="编辑视频元数据"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setStatusMsg(null);
              try {
                const res = await fetch(`/api/remote-videos/${editTarget.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    channelId: state.channel.id,
                    title: editTitle,
                    description: editDescription || undefined,
                  }),
                });
                const parsed = await readJsonResponse<{ video?: { title?: string }; quotaUsed?: number }>(
                  res,
                  '更新元数据失败'
                );
                if (!parsed.ok) {
                  setStatusMsg({ ok: false, text: parsed.data.error ?? '更新元数据失败' });
                } else {
                  setStatusMsg({
                    ok: true,
                    text: `已更新「${parsed.data.video?.title ?? editTitle}」元数据${
                      parsed.data.quotaUsed ? `（已同步至 YouTube，消耗 ${parsed.data.quotaUsed} 配额单位）` : '（仅更新本地快照）'
                    }`,
                  });
                  setEditTarget(null);
                  await onRefresh();
                }
              } catch (err) {
                setStatusMsg({
                  ok: false,
                  text: err instanceof Error ? `更新元数据失败：${err.message}` : '更新元数据请求失败',
                });
              } finally {
                setBusy(false);
              }
            }}
            className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">编辑视频标题与描述</h3>
            <div className="space-y-3 text-xs">
              <div>
                <label htmlFor="edit-rv-title" className="block font-medium text-slate-700 mb-1">
                  标题 (≤ 100 字符)
                </label>
                <input
                  id="edit-rv-title"
                  type="text"
                  required
                  maxLength={100}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full rounded border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label htmlFor="edit-rv-desc" className="block font-medium text-slate-700 mb-1">
                  描述（留空则保留远端现有描述）
                </label>
                <textarea
                  id="edit-rv-desc"
                  rows={4}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  placeholder="可选更新描述内容..."
                  className="w-full rounded border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="rounded border border-slate-200 px-3 py-1.5 text-xs text-slate-700"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy || !editTitle.trim()}
                className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                保存更新
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Safe Delete Confirmation Dialog */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="确认删除视频"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">二次确认：永久删除视频记录</h3>
            <p className="text-xs text-slate-600">
              删除操作不可恢复（建议优先使用「批量设为不公开」）。若确认删除，请输入完整标题：
            </p>
            <div className="rounded bg-slate-100 p-2 font-mono text-xs text-slate-900 select-all">
              {deleteTarget.title}
            </div>
            <input
              type="text"
              aria-label="输入视频标题确认删除"
              value={confirmTitle}
              onChange={(e) => setConfirmTitle(e.target.value)}
              placeholder="输入上方完整标题"
              className="w-full rounded border border-slate-200 px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded border border-slate-200 px-3 py-1.5 text-xs text-slate-700"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy || confirmTitle !== deleteTarget.title}
                onClick={handleConfirmDelete}
                className="rounded bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
              >
                确认永久删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
