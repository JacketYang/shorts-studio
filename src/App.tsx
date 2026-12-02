import { useCallback, useEffect, useState } from 'react';
import {
  BarChart2,
  CalendarDays,
  Check,
  CheckSquare,
  Clapperboard,
  Compass,
  Copy,
  Film,
  FolderKanban,
  GitCommitHorizontal,
  LayoutDashboard,
  Menu,
  MessageSquare,
  Plus,
  Settings,
  X,
} from 'lucide-react';
import { CalendarView } from './components/CalendarView';
import { CommentsView } from './components/CommentsView';
import { InsightsView } from './components/InsightsView';
import { LibraryView } from './components/LibraryView';
import { OverviewView } from './components/OverviewView';
import { ReviewView } from './components/ReviewView';
import { SettingsView } from './components/SettingsView';
import { StudioView } from './components/StudioView';
import { VideosView } from './components/VideosView';
import { WorkbenchView } from './components/WorkbenchView';
import { formatUtc8DateTime, getReviewQueueSpecs } from './lib/studio-display';
import type { StudioState } from './types/ui';
import { buildCatalog } from './workbench/catalog/catalog';

const WORKBENCH_CATALOG_COUNT = buildCatalog().length;

type NavTab =
  | 'overview'
  | 'workbench'
  | 'library'
  | 'studio'
  | 'review'
  | 'calendar'
  | 'videos'
  | 'comments'
  | 'insights'
  | 'channels';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: '总览', icon: LayoutDashboard },
  { id: 'workbench', label: `视频工坊 (${WORKBENCH_CATALOG_COUNT})`, icon: Film },
  { id: 'library', label: '创意库与导入', icon: FolderKanban },
  { id: 'studio', label: '制作与渲染', icon: Clapperboard },
  { id: 'review', label: '审核队列', icon: CheckSquare },
  { id: 'calendar', label: '排期与配额', icon: CalendarDays },
  { id: 'videos', label: '频道视频与数据', icon: BarChart2 },
  { id: 'comments', label: '评论中心', icon: MessageSquare },
  { id: 'insights', label: '情报与趋势', icon: Compass },
  { id: 'channels', label: '频道与设置', icon: Settings },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [channelId, setChannelId] = useState<string>('ch-physics-music');
  const [state, setState] = useState<StudioState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [buildCardOpen, setBuildCardOpen] = useState(false);
  const [copiedBuild, setCopiedBuild] = useState(false);

  const fetchState = useCallback(async (targetChannelId: string) => {
    try {
      const res = await fetch(`/api/state?channelId=${encodeURIComponent(targetChannelId)}`);
      if (!res.ok) throw new Error('无法加载工作台状态');
      const data = (await res.json()) as StudioState;
      setState(data);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchState(channelId);
  }, [channelId, fetchState]);

  /** 深链接意图：切到某页时可直接落在指定子标签或执行指定意图 */
  const [navIntent, setNavIntent] = useState<string | null>(null);

  const handleNavigate = (tab: string, intent?: string) => {
    setActiveTab(tab as NavTab);
    setNavIntent(intent ?? null);
    setMobileMenuOpen(false);
    if (!intent && typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
  };

  const handleNavigateWithIntent = (tab: NavTab, intent: string) => {
    setActiveTab(tab);
    setNavIntent(intent);
    setMobileMenuOpen(false);
  };

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];
  const reviewCount = state ? getReviewQueueSpecs(state.specs, state.renders).length : 0;
  const buildInfo = state?._build;

  const buildSourceLabel = (source?: string) => {
    if (source === 'env') return 'GitHub / 部署环境变量';
    if (source === 'git') return '本地 Git 仓库';
    if (source === 'bundle') return '前端构建产物指纹';
    return '代码运行时指纹';
  };

  const handleCopyBuildInfo = async () => {
    if (!buildInfo) return;
    const summary = [
      `rev=${buildInfo.rev}`,
      buildInfo.full_sha ? `sha=${buildInfo.full_sha}` : null,
      buildInfo.branch ? `branch=${buildInfo.branch}` : null,
      buildInfo.commit_message ? `msg=${buildInfo.commit_message}` : null,
      `deployed_utc8=${formatUtc8DateTime(buildInfo.deployed_at ?? buildInfo.started_at, { withSeconds: true })}`,
      `started_utc8=${formatUtc8DateTime(buildInfo.started_at, { withSeconds: true })}`,
      `env=${buildInfo.env}`,
    ]
      .filter(Boolean)
      .join(' | ');
    try {
      await navigator.clipboard?.writeText(summary);
      setCopiedBuild(true);
      setTimeout(() => setCopiedBuild(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const renderBuildFooter = () => {
    if (!buildInfo) return null;
    const displayTime = formatUtc8DateTime(buildInfo.deployed_at ?? buildInfo.started_at);
    const fullTip = [
      `运行版本: ${buildInfo.rev}${buildInfo.branch ? ` (${buildInfo.branch})` : ''}`,
      buildInfo.commit_message ? `提交说明: ${buildInfo.commit_message}` : null,
      `部署时间: ${formatUtc8DateTime(buildInfo.deployed_at ?? buildInfo.started_at, { withSeconds: true })} UTC+8`,
      `服务启动: ${formatUtc8DateTime(buildInfo.started_at, { withSeconds: true })} UTC+8`,
    ]
      .filter(Boolean)
      .join('\n');

    return (
      <div className="relative border-t border-slate-200 p-3">
        {buildCardOpen && (
          <div
            role="dialog"
            aria-label="运行版本详情"
            className="mb-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-700 space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">当前运行版本</span>
              <button
                type="button"
                aria-label="关闭版本详情"
                onClick={() => setBuildCardOpen(false)}
                className="rounded p-0.5 text-slate-400 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="font-mono text-xs font-semibold text-slate-900 break-all">
              {buildInfo.full_sha ? buildInfo.full_sha.slice(0, 12) : buildInfo.rev}
              {buildInfo.branch ? ` · ${buildInfo.branch}` : ''}
            </div>
            {buildInfo.commit_message && (
              <div className="text-slate-600 line-clamp-2" title={buildInfo.commit_message}>
                {buildInfo.commit_message}
              </div>
            )}
            <div className="space-y-0.5 pt-1 text-[10px] text-slate-500 font-mono">
              <div>来源: {buildSourceLabel(buildInfo.source)}</div>
              <div>部署: {formatUtc8DateTime(buildInfo.deployed_at ?? buildInfo.started_at, { withSeconds: true })} UTC+8</div>
              <div>启动: {formatUtc8DateTime(buildInfo.started_at, { withSeconds: true })} UTC+8</div>
              <div>模式: {buildInfo.env}</div>
            </div>
            <button
              type="button"
              onClick={handleCopyBuildInfo}
              className="mt-1 inline-flex w-full items-center justify-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
            >
              {copiedBuild ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              <span>{copiedBuild ? '已复制版本信息' : '复制版本信息'}</span>
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={() => setBuildCardOpen((v) => !v)}
          aria-expanded={buildCardOpen}
          title={fullTip}
          className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-[11px] text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors"
        >
          <span className="flex items-center gap-2 min-w-0">
            <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span className="min-w-0">
              <span className="block font-mono font-semibold text-slate-800 truncate">
                版本 {buildInfo.rev}
                {buildInfo.branch ? ` · ${buildInfo.branch}` : ''}
              </span>
              <span className="block font-mono text-[10px] text-slate-500 truncate">
                {displayTime} UTC+8
              </span>
            </span>
          </span>
        </button>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar (Sticky / Floating) */}
      <aside className="hidden md:sticky md:top-0 md:flex md:h-screen md:w-60 md:shrink-0 md:flex-col md:border-r md:border-slate-200 md:bg-white">
        <div className="flex h-14 sm:h-16 shrink-0 items-center border-b border-slate-200 px-6">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Shorts Studio
          </span>
        </div>
        <nav aria-label="主导航" className="flex-1 overflow-y-auto space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`flex w-full items-center justify-between rounded-md px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.id === 'review' && reviewCount > 0 && (
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      active ? 'text-slate-200' : 'text-slate-500'
                    }`}
                  >
                    {reviewCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        {renderBuildFooter()}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div className="fixed inset-0 bg-slate-950/40" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative z-10 flex w-64 flex-col bg-white border-r border-slate-200">
            <div className="flex h-14 items-center justify-between border-b border-slate-200 px-4">
              <span className="font-display text-base font-bold text-slate-900">Shorts Studio</span>
              <button
                type="button"
                aria-label="关闭导航"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded p-1.5 text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 p-3">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavigate(item.id)}
                    className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2.5 text-sm font-medium ${
                      activeTab === item.id ? 'bg-slate-900 text-white' : 'text-slate-700'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            {renderBuildFooter()}
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar Contract (Sticky / Floating): Breadcrumb / Channel Switcher / 1 Primary Action */}
        <header className="sticky top-0 z-30 flex h-14 sm:h-16 shrink-0 items-center justify-between gap-2 sm:gap-4 border-b border-slate-200 bg-white/95 backdrop-blur-xs px-3 sm:px-4 md:px-8">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              aria-label="打开菜单"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-md p-2 text-slate-600 hover:bg-slate-100 md:hidden shrink-0"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="hidden sm:block truncate text-sm font-semibold text-slate-900 md:text-base">
              {state ? `${state.channel.title} / ${activeNav.label}` : '加载中...'}
            </h1>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 min-w-0 shrink-0">
            {state && (
              <select
                aria-label="切换隔离频道"
                value={state.channel.id}
                onChange={(e) => setChannelId(e.target.value)}
                className="max-w-[195px] sm:max-w-[260px] truncate rounded-md border border-slate-200 bg-white px-2.5 sm:px-3 py-1.5 text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none"
              >
                {state.channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.title} ({ch.slug})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => handleNavigateWithIntent('library', 'import')}
              title="前往创意库的「导入 JSON 与模板」"
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 sm:px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">导入或生成 Spec</span>
              <span className="sm:hidden">导入</span>
            </button>
          </div>
        </header>

        <main
          className={
            activeTab === 'workbench'
              ? 'flex-1 p-4 md:p-6 w-full max-w-[1600px] mx-auto'
              : 'flex-1 p-4 md:p-8 max-w-[1360px] w-full mx-auto'
          }
        >
          {loading && !state && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="h-24 animate-pulse rounded-lg border border-slate-200 bg-white" />
                ))}
              </div>
              <div className="h-64 animate-pulse rounded-lg border border-slate-200 bg-white" />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
              {error}
            </div>
          )}

          {state && (
            <>
              {activeTab === 'overview' && (
                <OverviewView
                  state={state}
                  onRefresh={() => fetchState(state.channel.id)}
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'workbench' && (
                <WorkbenchView
                  state={state}
                  initialIntent={navIntent ?? undefined}
                  onIntentConsumed={() => setNavIntent(null)}
                  onRefresh={() => fetchState(state.channel.id)}
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'library' && (
                <LibraryView
                  state={state}
                  initialSubTab={navIntent ?? undefined}
                  onIntentConsumed={() => setNavIntent(null)}
                  onRefresh={() => fetchState(state.channel.id)}
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'studio' && (
                <StudioView
                  state={state}
                  initialIntent={navIntent ?? undefined}
                  onIntentConsumed={() => setNavIntent(null)}
                  onRefresh={() => fetchState(state.channel.id)}
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'review' && (
                <ReviewView
                  state={state}
                  initialIntent={navIntent ?? undefined}
                  onIntentConsumed={() => setNavIntent(null)}
                  onRefresh={() => fetchState(state.channel.id)}
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'calendar' && (
                <CalendarView state={state} onRefresh={() => fetchState(state.channel.id)} />
              )}
              {activeTab === 'videos' && (
                <VideosView
                  state={state}
                  onRefresh={() => fetchState(state.channel.id)}
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'comments' && (
                <CommentsView state={state} onRefresh={() => fetchState(state.channel.id)} />
              )}
              {activeTab === 'insights' && (
                <InsightsView
                  state={state}
                  onRefresh={() => fetchState(state.channel.id)}
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'channels' && (
                <SettingsView
                  state={state}
                  onRefresh={() => fetchState(state.channel.id)}
                  onSwitchChannel={(id) => setChannelId(id)}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
