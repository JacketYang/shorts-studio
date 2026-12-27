import React, { useEffect, useMemo, useState } from 'react';
import {
  auditActionLabel,
  auditPayloadSummary,
  auditToneDotClass,
  formatAuditRelative,
  formatAuditTime,
  localTimeZoneLabel,
} from '../lib/audit-format';
import {
  formatAuditEntityLabel,
  getReviewQueueSpecs,
  mechanicLabel,
  shortCode,
  specStatusMeta,
} from '../lib/studio-display';
import { AlertTriangle, ArrowRight, CheckCircle2, Clock, Target, TrendingUp, Zap } from 'lucide-react';
import { computeRecentStayedMedian } from '../domain/analytics';
import {
  buildGateAActionPlan,
  computeChannelDiagnostics,
  computeYppProjection,
  evaluateGates,
} from '../domain/strategy';
import { buildRenderedMediaItems } from '../lib/rendered-media';
import type { StudioState } from '../types/ui';
import { AutopilotCard } from './AutopilotCard';
import { DailyTodoCard } from './DailyTodoCard';
import { PaginationBar, paginateSlice } from './PaginationBar';
import { RenderedMediaGallery } from './RenderedMediaGallery';

type OverviewSection = 'actions' | 'milestones' | 'diagnostics';

interface OverviewViewProps {
  state: StudioState;
  onRefresh?: () => Promise<void>;
  onNavigate: (tab: string, intent?: string) => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({ state, onRefresh, onNavigate }) => {
  const activeRemote = state.remote_videos.filter((v) => !v.is_legacy);
  const totalViews = activeRemote.reduce((s, v) => s + v.views, 0);
  const totalSubs = activeRemote.reduce((s, v) => s + (v.subs_gained - v.subs_lost), 0);
  const subPerK = totalViews > 0 ? (totalSubs / totalViews) * 1000 : 0;
  const medianStayed = computeRecentStayedMedian(state.remote_videos, 30);
  const breakouts = activeRemote.filter((v) => v.performance_tier === 'breakout').length;
  const legacyCount = state.remote_videos.filter((v) => v.is_legacy && v.privacy === 'public').length;

  const readySpecs = state.specs.filter((s) => s.status === 'spec_ready').length;
  const inReview = getReviewQueueSpecs(state.specs, state.renders).length;
  const scheduled = state.videos.filter((v) => v.state === 'scheduled' || v.state === 'semi_manual_pending').length;
  const published = state.videos.filter((v) => v.state === 'published').length;
  const [renderingSpecId, setRenderingSpecId] = useState<string | null>(null);
  const [renderNotice, setRenderNotice] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<OverviewSection>('actions');
  const [pendingPage, setPendingPage] = useState(1);
  const [flagshipPage, setFlagshipPage] = useState(1);
  const [auditPage, setAuditPage] = useState(1);

  const oauthDaysElapsed = state.channel.oauth_connected_at
    ? (Date.now() - new Date(state.channel.oauth_connected_at).getTime()) / 86_400_000
    : 0;
  const oauthExpiringSoon =
    state.channel.status === 'reauth_required' ||
    (state.channel.oauth_connected && oauthDaysElapsed >= 6);

  const diagnostics = useMemo(
    () => computeChannelDiagnostics(state.remote_videos),
    [state.remote_videos]
  );

  // Interactive Dual-Track YPP & Gate Inputs
  const detectedLong = activeRemote.filter((v) => v.duration_sec > 65);
  const detectedLongHours = Number(
    detectedLong.reduce((s, v) => s + (v.watch_hours || 0), 0).toFixed(1)
  );

  const [weeklyShortsCount, setWeeklyShortsCount] = useState(7);
  const [avgViewsPerShort, setAvgViewsPerShort] = useState(() =>
    Math.max(1000, diagnostics.medianViews || 1500)
  );
  const [subsPer1kInput, setSubsPer1kInput] = useState(() =>
    Math.max(0.5, Number((diagnostics.subsPer1k || 1.2).toFixed(2)))
  );
  const [longVideosCount, setLongVideosCount] = useState(() => detectedLong.length);
  const [longAvgMin, setLongAvgMin] = useState(3.0);
  const [publicWatchHours, setPublicWatchHours] = useState(() => detectedLongHours);
  const [weeklyLongCount, setWeeklyLongCount] = useState(2);
  const [avgLongHoursPerVideo, setAvgLongHoursPerVideo] = useState(110);

  useEffect(() => {
    setAvgViewsPerShort(Math.max(1000, diagnostics.medianViews || 1500));
    setSubsPer1kInput(Math.max(0.5, Number((diagnostics.subsPer1k || 1.2).toFixed(2))));
    setLongVideosCount(detectedLong.length);
    setPublicWatchHours(detectedLongHours);
  }, [state.channel.id, diagnostics.medianViews, diagnostics.subsPer1k, detectedLong.length, detectedLongHours]);

  const gates = useMemo(
    () =>
      evaluateGates(state.remote_videos, {
        longVideosCount,
        longAvgWatchMin: longAvgMin,
        publicWatchHours,
      }),
    [state.remote_videos, longVideosCount, longAvgMin, publicWatchHours]
  );

  const gateAActionPlan = useMemo(
    () =>
      buildGateAActionPlan({
        remoteVideos: state.remote_videos,
        specs: state.specs,
        renders: state.renders,
        videos: state.videos,
        compilations: state.compilations,
        comments: state.comments,
        longStats: {
          longVideosCount,
          longAvgWatchMin: longAvgMin,
          publicWatchHours,
        },
      }),
    [
      state.remote_videos,
      state.specs,
      state.renders,
      state.videos,
      state.compilations,
      state.comments,
      longVideosCount,
      longAvgMin,
      publicWatchHours,
    ]
  );

  const yppProjection = useMemo(
    () =>
      computeYppProjection({
        currentSubs: Math.max(0, totalSubs),
        currentShorts90dViews: totalViews,
        weeklyShortsCount,
        avgViewsPerShort,
        subsPer1kViews: subsPer1kInput,
        currentLongWatchHours: publicWatchHours,
        weeklyLongVideosCount: weeklyLongCount,
        avgLongWatchHoursPerVideo: avgLongHoursPerVideo,
      }),
    [
      totalSubs,
      totalViews,
      weeklyShortsCount,
      avgViewsPerShort,
      subsPer1kInput,
      publicWatchHours,
      weeklyLongCount,
      avgLongHoursPerVideo,
    ]
  );

  const renderedMediaCount = useMemo(
    () =>
      buildRenderedMediaItems({
        specs: state.specs,
        renders: state.renders,
        compilations: state.compilations,
        videos: state.videos,
        remoteVideos: state.remote_videos,
      }).length,
    [state.specs, state.renders, state.compilations, state.videos, state.remote_videos]
  );

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">继续观看率中位数 (近 30 条)</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {medianStayed.toFixed(1)}%
            </span>
            <span className="text-xs text-slate-500">Gate A 目标 ≥ 52%</span>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">订阅转化率</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums whitespace-nowrap">
              {subPerK.toFixed(2)}
            </span>
            <span className="text-xs text-slate-500 whitespace-nowrap">/千播放 · 目标 ≥ 2.0</span>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">破圈视频数 (≥ 10k 或 5x 中位数)</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums whitespace-nowrap">
              {breakouts} / {activeRemote.length}
            </span>
            <span className="text-xs text-slate-500 whitespace-nowrap">净增订阅 +{totalSubs}</span>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">项目日配额余量 (PT 午夜重置)</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {state.quota.remaining_units.toLocaleString()}
            </span>
            <span className="text-xs text-slate-500">/ {state.quota.daily_limit.toLocaleString()} 单位</span>
          </div>
        </div>
      </div>

      {/* Actionable Operational Alerts */}
      {(!state.channel.api_audit_verified || legacyCount > 0 || state.channel.status === 'paused' || oauthExpiringSoon) && (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-sm font-semibold text-slate-900">当前频道运行提示</div>
          {oauthExpiringSoon && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-2.5 text-sm">
              <div className="flex items-center gap-2 text-rose-700">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  {state.channel.status === 'reauth_required'
                    ? 'YouTube OAuth 刷新令牌已过期（测试应用 7 天限制或被撤销），请一键重新授权以恢复自动上传与同步。'
                    : 'YouTube 测试应用 OAuth 令牌已使用超过 6 天，即将于 7 天期限到期，建议提前刷新授权。'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('channels')}
                className="text-xs font-medium text-slate-900 underline underline-offset-4 hover:text-slate-700 whitespace-nowrap shrink-0"
              >
                前往刷新授权
              </button>
            </div>
          )}
          {!state.channel.api_audit_verified && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-2.5 text-sm">
              <div className="flex items-center gap-2 text-amber-700">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  YouTube API 尚未标记为「已通过合规审计」：上传视频将被锁为私享，已启用半手动发布包降级流程。
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('channels')}
                className="text-xs font-medium text-slate-900 underline underline-offset-4 hover:text-slate-700 whitespace-nowrap shrink-0"
              >
                前往频道设置确认
              </button>
            </div>
          )}
          {legacyCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-2.5 text-sm">
              <div className="flex items-center gap-2 text-slate-700">
                <Clock className="h-4 w-4 shrink-0 text-slate-500" />
                <span>检测到 {legacyCount} 条历史无关中文视频仍为公开状态，建议批量设为不公开以聚焦频道定位。</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('videos')}
                className="text-xs font-medium text-slate-900 underline underline-offset-4 hover:text-slate-700 whitespace-nowrap shrink-0"
              >
                前往批量治理
              </button>
            </div>
          )}
        </div>
      )}

      {/* Overview Sub-Tab Bar (mirrors SettingsView) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap max-w-full items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
          {[
            {
              id: 'actions' as const,
              label: `今日执行与成片 (${gateAActionPlan.pendingRenderItems.length} 待出片 · ${renderedMediaCount} 已成片)`,
            },
            { id: 'milestones' as const, label: '12 周门限与 YPP 测算' },
            { id: 'diagnostics' as const, label: `系列诊断与审计日志 (${state.audit_log.length})` },
          ].map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => setActiveSection(sec.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeSection === sec.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {sec.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-500">
          <span>
            Gate A {gates[0]?.passedCount ?? 0}/{gates[0]?.totalMetrics ?? 0}
          </span>
          <span>·</span>
          <span>
            12 周达标 {gates.filter((g) => g.passed).length}/{gates.length}
          </span>
        </div>
      </div>

      {/* Section 1 (Default): Daily Todo + Pipeline + Pending Renders + Gate A Console + Rendered Showcase + Recent Activity */}
      {activeSection === 'actions' && (
        <div className="space-y-6">
        <AutopilotCard state={state} onRefresh={onRefresh} onNavigate={onNavigate} />
        <DailyTodoCard state={state} onRefresh={onRefresh} onNavigate={onNavigate} />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5 flex flex-col gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">今日生产流水线</h2>
              <p className="mt-1 text-xs text-slate-500">
                差异度守卫：{state.profile.novelty_mode === 'block' ? '强制阻断' : '告警校准'} · 审核：{state.profile.review_mode}
              </p>

              <div className="mt-3 divide-y divide-slate-100">
                <button
                  type="button"
                  onClick={() => onNavigate('library')}
                  className="flex w-full items-center justify-between py-2 text-left hover:bg-slate-50/70"
                >
                  <span className="text-sm text-slate-700">待渲染创作规格</span>
                  <span className="flex items-center gap-2 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {readySpecs}
                    <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('review')}
                  className="flex w-full items-center justify-between py-2 text-left hover:bg-slate-50/70"
                >
                  <span className="text-sm text-slate-700">待人工审核</span>
                  <span className="flex items-center gap-2 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {inReview}
                    <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('calendar')}
                  className="flex w-full items-center justify-between py-2 text-left hover:bg-slate-50/70"
                >
                  <span className="text-sm text-slate-700">已排期 / 待上传发布</span>
                  <span className="flex items-center gap-2 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {scheduled}
                    <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('videos')}
                  className="flex w-full items-center justify-between py-2 text-left hover:bg-slate-50/70"
                >
                  <span className="text-sm text-slate-700">已公开发布 ✓</span>
                  <span className="flex items-center gap-2 font-mono text-sm font-semibold text-emerald-700 tabular-nums">
                    {published}
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  </span>
                </button>
              </div>
            </div>

            {/* Pending Render Breakdown with Unique IDs + Pagination */}
            <div data-testid="overview-pending-render-list" className="border-t border-slate-200 pt-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900">
                  待渲染 / 待出片明细 ({gateAActionPlan.pendingRenderItems.length})
                </span>
                <span className="text-[11px] text-slate-500">含唯一标识</span>
              </div>
              {renderNotice && (
                <div className="rounded border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] text-sky-800">
                  {renderNotice}
                </div>
              )}
              {gateAActionPlan.pendingRenderItems.length === 0 ? (
                <div className="rounded border border-slate-100 bg-slate-50 px-3 py-3 text-xs text-slate-500">
                  当前频道无待渲染规格或待出片任务。
                </div>
              ) : (() => {
                const pagedPending = paginateSlice(gateAActionPlan.pendingRenderItems, pendingPage, 4);
                return (
                  <div className="rounded border border-slate-200 bg-slate-50/60">
                    <div className="divide-y divide-slate-100">
                      {pagedPending.items.map((item) => {
                        const stMeta = specStatusMeta(item.status as Parameters<typeof specStatusMeta>[0]);
                        return (
                          <div key={item.specId} className="p-2.5 space-y-1.5 text-xs">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                title={`Spec ID: ${item.specId} · Key: ${item.specKey}`}
                                className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-800"
                              >
                                {shortCode('规格', item.specId)}
                              </span>
                              {item.renderId ? (
                                <span
                                  title={item.renderId}
                                  className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-600"
                                >
                                  {shortCode('渲染', item.renderId)}
                                </span>
                              ) : (
                                <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] text-amber-800">
                                  未建渲染任务
                                </span>
                              )}
                              <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${stMeta.toneClass}`}>
                                {stMeta.label}
                              </span>
                            </div>
                            <div className="font-medium text-slate-900 leading-snug">{item.title}</div>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
                              <span className="font-mono break-all">
                                ID: {item.workbenchId || item.specKey || item.specId} · {item.durationSec}s
                              </span>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {item.renderId ? (
                                  <button
                                    type="button"
                                    onClick={() => onNavigate('studio', `render:${item.renderId}`)}
                                    className="rounded border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-800 hover:bg-slate-100"
                                  >
                                    去制作渲染 ↗
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      disabled={renderingSpecId === item.specId}
                                      onClick={async () => {
                                        setRenderingSpecId(item.specId);
                                        setRenderNotice(null);
                                        try {
                                          const res = await fetch(`/api/specs/${item.specId}/render`, {
                                            method: 'POST',
                                          });
                                          const data = await res.json();
                                          if (!res.ok) {
                                            setRenderNotice(data.error ?? '生成渲染记录失败');
                                          } else {
                                            await onRefresh?.();
                                            const createdId = data?.render?.id;
                                            onNavigate('studio', createdId ? `render:${createdId}` : `spec:${item.specId}`);
                                          }
                                        } finally {
                                          setRenderingSpecId(null);
                                        }
                                      }}
                                      className="rounded bg-slate-900 px-2 py-0.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                                    >
                                      {renderingSpecId === item.specId ? '渲染中…' : '立即渲染'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onNavigate('library', `spec:${item.specId}`)}
                                      className="rounded border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-100"
                                    >
                                      创意库 ↗
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <PaginationBar
                      compact
                      page={pagedPending.page}
                      pageSize={4}
                      totalItems={pagedPending.totalItems}
                      onPageChange={setPendingPage}
                    />
                  </div>
                );
              })()}
            </div>
          </div>

          {/* Gate A Actionable Execution Console */}
          <div
            data-testid="gate-a-action-panel"
            className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7 space-y-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-amber-600" />
                <h2 className="text-base font-semibold text-slate-900">
                  第 4 周 Gate A 止血行动台（直接执行，不再只立 Flag）
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                {gateAActionPlan.dragSeries.length > 0 && (
                  <span className="rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-rose-800">
                    拖后腿：{gateAActionPlan.dragSeries.map((d) => `${d.labelZh} ${d.medianStayed}%`).join(' / ')}
                  </span>
                )}
                {gateAActionPlan.winnerSeries.length > 0 && (
                  <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-800">
                    主攻赢家：{gateAActionPlan.winnerSeries.slice(0, 3).map((w) => `${w.labelZh} ${w.medianStayed}%`).join(' · ')}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {gateAActionPlan.actions.map((act) => {
                const pagedFlagships =
                  act.id === 'render_flagships'
                    ? paginateSlice(gateAActionPlan.unrenderedFlagships, flagshipPage, 3)
                    : null;
                return (
                  <div
                    key={act.id}
                    className="flex flex-col justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/50 p-3.5"
                  >
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`whitespace-nowrap shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                              act.severity === 'critical'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            P{act.priority} · {act.severity === 'critical' ? '立刻止血' : '关键提效'}
                          </span>
                          <span className="font-mono text-[11px] text-slate-600">{act.metricBadge}</span>
                        </div>
                      </div>
                      <div className="text-sm font-semibold text-slate-900">{act.titleZh}</div>
                      <p className="text-xs leading-relaxed text-slate-600">{act.reasonZh}</p>

                      {pagedFlagships && pagedFlagships.totalItems > 0 && (
                        <div
                          data-testid="overview-flagship-render-list"
                          className="mt-2 rounded border border-slate-200 bg-white"
                        >
                          <div className="divide-y divide-slate-100">
                            {pagedFlagships.items.map((item) => (
                              <div
                                key={item.specId}
                                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span
                                      title={`Spec ID: ${item.specId}`}
                                      className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 font-mono text-[10px] font-semibold text-slate-800"
                                    >
                                      {shortCode('规格', item.specId)}
                                    </span>
                                    <span
                                      title={item.renderId ?? '尚未建立 Render 记录'}
                                      className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 font-mono text-[10px] text-slate-600"
                                    >
                                      {item.renderId ? shortCode('渲染', item.renderId) : '未建渲染'}
                                    </span>
                                    <span className="font-mono text-[10px] text-slate-500">
                                      {item.workbenchId || item.specKey}
                                    </span>
                                    <span className="text-slate-400">
                                      · {mechanicLabel(item.engine)} · {item.durationSec}s
                                    </span>
                                  </div>
                                  <div className="mt-0.5 truncate font-medium text-slate-800" title={item.title}>
                                    {item.title}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onNavigate(
                                      item.renderId ? 'studio' : 'library',
                                      item.renderId ? `render:${item.renderId}` : `spec:${item.specId}`
                                    )
                                  }
                                  className="shrink-0 rounded border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-100"
                                >
                                  {item.renderId ? '定位渲染 ↗' : '定位规格 ↗'}
                                </button>
                              </div>
                            ))}
                          </div>
                          <PaginationBar
                            compact
                            page={pagedFlagships.page}
                            pageSize={3}
                            totalItems={pagedFlagships.totalItems}
                            onPageChange={setFlagshipPage}
                          />
                        </div>
                      )}
                    </div>
                    <div className="flex items-center justify-end pt-1">
                      <button
                        type="button"
                        onClick={() => onNavigate(act.targetTab, act.targetIntent)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                      >
                        <span>{act.ctaLabelZh}</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Homepage Rendered Media Showcase (9:16 + 16:9) */}
        <RenderedMediaGallery
          state={state}
          onNavigate={onNavigate}
          pageSize={6}
          title="已渲染成片与合集展示"
          subtitle="首页直达查看已完成渲染的 9:16 竖屏 Shorts 与 16:9 横屏长片，支持在线试播、核对文件大小、下载及前往发布。"
          headerAction={
            <button
              type="button"
              onClick={() => onNavigate('studio', 'media')}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              进入完整成片库 ↗
            </button>
          }
        />

        {/* Compact Homepage Recent Activity & Diagnostics Bridge */}
        <div
          data-testid="overview-recent-activity-panel"
          className="rounded-lg border border-slate-200 bg-white p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                最近运行记录与诊断速览 ({state.audit_log.length})
              </h2>
              {diagnostics.bySeries.length > 0 && (
                <p className="mt-0.5 text-xs text-slate-500">
                  已同步 {diagnostics.activeCount} 条频道视频 · 近 14 天中位留存{' '}
                  <span className="font-mono font-semibold text-slate-800">
                    {diagnostics.recent14MedianStayed.toFixed(1)}%
                  </span>
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveSection('milestones')}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                查看 12 周门限 →
              </button>
              <button
                type="button"
                onClick={() => setActiveSection('diagnostics')}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-900 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                查看完整诊断与日志 →
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="pb-2 pr-4 font-medium">
                    时间
                    <span className="ml-1 font-normal text-slate-400">({localTimeZoneLabel()})</span>
                  </th>
                  <th className="pb-2 pr-4 font-medium">动作</th>
                  <th className="pb-2 pr-4 font-medium">对象标识</th>
                  <th className="pb-2 font-medium">详情</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {state.audit_log.slice(0, 5).map((entry) => {
                  const rel = formatAuditRelative(entry.at);
                  const entityBadge = formatAuditEntityLabel(entry.entity);
                  return (
                    <tr key={entry.id} className="h-9 hover:bg-slate-50">
                      <td className="py-1.5 pr-4 tabular-nums whitespace-nowrap text-slate-700">
                        <span>{formatAuditTime(entry.at)}</span>
                        {rel && <span className="ml-1.5 text-[11px] text-slate-400">{rel}</span>}
                      </td>
                      <td className="py-1.5 pr-4 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5 font-medium text-slate-900">
                          <span
                            className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${auditToneDotClass(entry.action)}`}
                          />
                          {auditActionLabel(entry.action)}
                        </span>
                      </td>
                      <td className="py-1.5 pr-4 whitespace-nowrap">
                        <span
                          title={entry.entity}
                          className="inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700"
                        >
                          {entityBadge}
                        </span>
                      </td>
                      <td className="py-1.5 text-slate-600">
                        <div className="max-w-[420px] truncate" title={auditPayloadSummary(entry.payload)}>
                          {auditPayloadSummary(entry.payload) || '—'}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {state.audit_log.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-xs text-slate-400">
                      暂无频道运行日志
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      )}

      {/* Section 2: 12-Week Gate A/B/C + YPP Calculator */}
      {activeSection === 'milestones' && (
        <div className="space-y-6">
          <div className="rounded-lg border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-slate-700" />
                <h2 className="text-base font-semibold text-slate-900">12 周三阶段验收门限 (Gate A / B / C)</h2>
              </div>
              <span className="text-xs text-slate-500">
                Shorts 负责扩盘引流，16:9 横版合集长视频冲刺公开观看时长
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
              {gates.map((gate) => (
                <div
                  key={gate.id}
                  data-testid={`gate-card-${gate.id}`}
                  className={`rounded-lg border p-4 ${
                    gate.passed
                      ? 'border-emerald-200 bg-emerald-50/40'
                      : 'border-slate-200 bg-slate-50/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-slate-900">{gate.title}</div>
                      <div className="text-[11px] text-slate-500">{gate.windowLabel}</div>
                    </div>
                    <span
                      className={`rounded px-2 py-0.5 font-mono text-xs font-semibold ${
                        gate.passed
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-200/80 text-slate-700'
                      }`}
                    >
                      {gate.passedCount}/{gate.totalMetrics}
                    </span>
                  </div>
                  <div className="mt-3 space-y-2">
                    {gate.metrics.map((m) => (
                      <div key={m.key} className="space-y-1 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-600">{m.labelZh}</span>
                          <span className="font-mono tabular-nums text-slate-900">
                            <span className={m.passed ? 'font-semibold text-emerald-700' : 'text-slate-800'}>
                              {m.actual}
                              {m.unit}
                            </span>{' '}
                            <span className="text-slate-400">
                              / ≥{m.target}
                              {m.unit}
                            </span>
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                          <div
                            className={`h-full transition-all ${
                              m.passed ? 'bg-emerald-600' : 'bg-slate-700'
                            }`}
                            style={{ width: `${m.progressPct}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-slate-700" />
                <h2 className="text-base font-semibold text-slate-900">2027-02-01 YPP 双轨达标测算器</h2>
              </div>
              <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700">
                推荐主轨：
                {yppProjection.fullTier2027.recommendedTrack === 'shorts_views'
                  ? 'Shorts 90天 2,000万冲线'
                  : yppProjection.fullTier2027.recommendedTrack === 'dual'
                    ? '长短双轨齐进'
                    : '16:9 长视频 8,000h 破局'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 text-xs">
              <label className="block">
                <span className="text-slate-600">每周 Shorts 条数</span>
                <input
                  type="number"
                  min={1}
                  max={21}
                  value={weeklyShortsCount}
                  onChange={(e) => setWeeklyShortsCount(Math.max(0, Number(e.target.value) || 0))}
                  className="mt-1 w-full rounded border border-slate-200 px-2.5 py-1.5 font-mono text-slate-900"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">Shorts 均播</span>
                <input
                  type="number"
                  min={100}
                  step={500}
                  value={avgViewsPerShort}
                  onChange={(e) => setAvgViewsPerShort(Math.max(0, Number(e.target.value) || 0))}
                  className="mt-1 w-full rounded border border-slate-200 px-2.5 py-1.5 font-mono text-slate-900"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">千播净增订阅</span>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={subsPer1kInput}
                  onChange={(e) => setSubsPer1kInput(Math.max(0, Number(e.target.value) || 0))}
                  className="mt-1 w-full rounded border border-slate-200 px-2.5 py-1.5 font-mono text-slate-900"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">每周 16:9 合集条数</span>
                <input
                  type="number"
                  min={0}
                  max={14}
                  value={weeklyLongCount}
                  onChange={(e) => setWeeklyLongCount(Math.max(0, Number(e.target.value) || 0))}
                  className="mt-1 w-full rounded border border-slate-200 px-2.5 py-1.5 font-mono text-slate-900"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">单条长视频时长 (h)</span>
                <input
                  type="number"
                  min={0}
                  step={10}
                  value={avgLongHoursPerVideo}
                  onChange={(e) => setAvgLongHoursPerVideo(Math.max(0, Number(e.target.value) || 0))}
                  className="mt-1 w-full rounded border border-slate-200 px-2.5 py-1.5 font-mono text-slate-900"
                />
              </label>
              <label className="block">
                <span className="text-slate-600">已累计长视频 (h)</span>
                <input
                  type="number"
                  min={0}
                  step={5}
                  value={publicWatchHours}
                  onChange={(e) => setPublicWatchHours(Math.max(0, Number(e.target.value) || 0))}
                  className="mt-1 w-full rounded border border-slate-200 px-2.5 py-1.5 font-mono text-slate-900"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                <div className="font-semibold text-slate-800">早期会员/打赏档 (500 订 + 300万 / 3,000h)</div>
                <div className="flex justify-between">
                  <span className="text-slate-500">500 订阅预计</span>
                  <span className="font-mono font-semibold text-slate-900">
                    {yppProjection.earlyTier.weeksToSubs !== null
                      ? `${yppProjection.earlyTier.weeksToSubs} 周`
                      : '需提升播放'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">90d Shorts 稳态</span>
                  <span className="font-mono text-slate-800">
                    {yppProjection.steady90dShortsViews.toLocaleString()} ({yppProjection.earlyTier.shortsRatioPct}%)
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">365d 长视频稳态</span>
                  <span className="font-mono text-slate-800">
                    {yppProjection.steady365dLongHours.toLocaleString()}h ({yppProjection.earlyTier.hoursRatioPct}%)
                  </span>
                </div>
              </div>

              <div className="rounded-md border border-slate-900/15 bg-slate-900/[0.03] p-3 space-y-1.5">
                <div className="font-semibold text-slate-900">2027 全量广告分润 (1,000 订 + 2,000万 / 8,000h)</div>
                <div className="flex justify-between">
                  <span className="text-slate-500">1,000 订阅预计</span>
                  <span className="font-mono font-semibold text-slate-900">
                    {yppProjection.fullTier2027.weeksToSubs !== null
                      ? `${yppProjection.fullTier2027.weeksToSubs} 周 (+${yppProjection.weeklySubsGain}/周)`
                      : '需提升转化'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">8,000h 长视频轨道</span>
                  <span className="font-mono font-semibold text-emerald-700">
                    {yppProjection.fullTier2027.weeksToWatchHours !== null
                      ? `${yppProjection.fullTier2027.weeksToWatchHours} 周 (${yppProjection.fullTier2027.hoursRatioPct}%)`
                      : '未开启长视频'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">2,000万 Shorts 轨道</span>
                  <span className="font-mono text-slate-800">
                    {yppProjection.fullTier2027.weeksToShorts20m !== null
                      ? `${yppProjection.fullTier2027.weeksToShorts20m} 周`
                      : `${yppProjection.fullTier2027.shortsRatioPct}% 稳态`}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Section 3: Series/Duration Diagnostics + Paginated Audit Log */}
      {activeSection === 'diagnostics' && (() => {
        const pagedAudit = paginateSlice(state.audit_log, auditPage, 8);
        return (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="space-y-5 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5">
              <div>
                <h2 className="text-base font-semibold text-slate-900">系列 × 时长留存诊断</h2>
                <p className="mt-1 text-xs text-slate-500">
                  基于已同步 {diagnostics.activeCount} 条有效视频（近 14 天 {diagnostics.recent14Count} 条中位继续观看{' '}
                  <span className="font-mono font-semibold text-slate-800">
                    {diagnostics.recent14MedianStayed.toFixed(1)}%
                  </span>
                  ）
                </p>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="pb-2 pr-3 font-medium">内容系列</th>
                      <th className="pb-2 pr-3 font-medium text-right">条数</th>
                      <th className="pb-2 pr-3 font-medium text-right">总播放</th>
                      <th className="pb-2 pr-3 font-medium text-right">中位留存</th>
                      <th className="pb-2 font-medium text-right">千播净订</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {diagnostics.bySeries.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-4 text-center text-slate-400">
                          暂无已同步频道视频数据
                        </td>
                      </tr>
                    ) : (
                      diagnostics.bySeries.map((row) => (
                        <tr key={row.series} className="hover:bg-slate-50">
                          <td className="py-2 pr-3 font-medium text-slate-800">{row.labelZh}</td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-600">{row.count}</td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-700">
                            {row.totalViews.toLocaleString()}
                          </td>
                          <td
                            className={`py-2 pr-3 text-right font-mono font-semibold tabular-nums ${
                              row.medianStayed >= 52
                                ? 'text-emerald-700'
                                : row.medianStayed < 42
                                  ? 'text-rose-700'
                                  : 'text-slate-800'
                            }`}
                          >
                            {row.medianStayed.toFixed(1)}%
                          </td>
                          <td className="py-2 text-right font-mono tabular-nums text-slate-700">
                            {row.subsPer1k.toFixed(2)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="border-t border-slate-100 pt-4">
                <div className="mb-2 text-xs font-semibold text-slate-700">时长区间留存分布（目标锁定 22–30s 黄金区）</div>
                <div className="space-y-2">
                  {diagnostics.byDuration.map((b) => (
                    <div
                      key={b.bucket}
                      className={`flex items-center justify-between rounded-md px-3 py-1.5 text-xs ${
                        b.isSweetSpot ? 'border border-emerald-200 bg-emerald-50/70' : 'bg-slate-50'
                      }`}
                    >
                      <span className={b.isSweetSpot ? 'font-semibold text-emerald-900' : 'text-slate-700'}>
                        {b.labelZh}
                      </span>
                      <div className="flex items-center gap-4 font-mono tabular-nums">
                        <span className="text-slate-500">{b.count} 条</span>
                        <span
                          className={`w-14 text-right font-semibold ${
                            b.count === 0
                              ? 'text-slate-400'
                              : b.medianStayed >= 52
                                ? 'text-emerald-700'
                                : b.medianStayed < 42
                                  ? 'text-rose-700'
                                  : 'text-slate-800'
                          }`}
                        >
                          {b.count > 0 ? `${b.medianStayed.toFixed(1)}%` : '—'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-slate-900">频道审计与运行记录</h2>
                  <span className="text-xs text-slate-500">当前频道 ({state.channel.title})</span>
                </div>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                        <th className="pb-2 pr-4">
                          时间
                          <span className="ml-1 font-normal text-slate-400">({localTimeZoneLabel()})</span>
                        </th>
                        <th className="pb-2 pr-4">动作</th>
                        <th className="pb-2 pr-4">对象标识</th>
                        <th className="pb-2">详情</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {pagedAudit.items.map((entry) => {
                        const rel = formatAuditRelative(entry.at);
                        const entityBadge = formatAuditEntityLabel(entry.entity);
                        return (
                          <tr key={entry.id} className="h-10 hover:bg-slate-50">
                            <td className="py-2 pr-4 tabular-nums whitespace-nowrap">
                              <div className="text-slate-700">{formatAuditTime(entry.at)}</div>
                              {rel && <div className="text-[11px] text-slate-400">{rel}</div>}
                            </td>
                            <td className="py-2 pr-4 whitespace-nowrap">
                              <span className="inline-flex items-center gap-1.5 font-medium text-slate-900">
                                <span
                                  className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${auditToneDotClass(entry.action)}`}
                                />
                                {auditActionLabel(entry.action)}
                              </span>
                            </td>
                            <td className="py-2 pr-4 whitespace-nowrap">
                              <span
                                title={entry.entity}
                                className="inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700"
                              >
                                {entityBadge}
                              </span>
                            </td>
                            <td className="py-2 text-slate-600">
                              <div className="max-w-[320px] truncate" title={auditPayloadSummary(entry.payload)}>
                                {auditPayloadSummary(entry.payload) || '—'}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {pagedAudit.totalItems === 0 && (
                        <tr>
                          <td colSpan={4} className="py-8 text-center text-xs text-slate-400">
                            暂无频道运行日志
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              <PaginationBar
                page={pagedAudit.page}
                pageSize={8}
                totalItems={pagedAudit.totalItems}
                onPageChange={setAuditPage}
              />
            </div>
          </div>
        );
      })()}
    </div>
  );
};
