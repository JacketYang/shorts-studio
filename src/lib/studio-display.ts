import { DEFAULT_TIMEZONE, utcToZonedWallTime } from '../domain/timezone';
import type {
  AiProviderType,
  RemoteVideo,
  RenderRecord,
  SpecLifecycleStatus,
  SpecRecord,
  VideoRecord,
} from '../domain/types';

export const UTC8_TZ = DEFAULT_TIMEZONE; // 'Asia/Shanghai'
export const STUDIO_TIMEZONE_LABEL = '北京时间 UTC+8';

export function isSpecPendingReview(spec: SpecRecord): boolean {
  return spec.status === 'in_review' || spec.status === 'rendered';
}

export function getReviewQueueSpecs(specs: SpecRecord[], renders: RenderRecord[] = []): SpecRecord[] {
  const renderSpecIds = new Set(renders.map((r) => r.spec_id));
  return specs
    .filter(isSpecPendingReview)
    .sort((a, b) => {
      const aPrimary = a.status === 'in_review' ? 0 : 1;
      const bPrimary = b.status === 'in_review' ? 0 : 1;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      const aHasRender = renderSpecIds.has(a.id) ? 0 : 1;
      const bHasRender = renderSpecIds.has(b.id) ? 0 : 1;
      return aHasRender - bHasRender;
    });
}

function getUtc8Parts(iso: string): Record<string, string> | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: UTC8_TZ,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const out: Record<string, string> = {};
  for (const p of dtf.formatToParts(d)) {
    out[p.type] = p.value;
  }
  return out;
}

export function formatUtc8DateTime(iso: string, opts?: { withSeconds?: boolean }): string {
  if (!iso) return '—';
  const parts = getUtc8Parts(iso);
  if (!parts) return iso;
  const base = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  return opts?.withSeconds ? `${base}:${parts.second}` : base;
}

export function formatUtc8Date(iso: string): string {
  if (!iso) return '—';
  const parts = getUtc8Parts(iso);
  if (!parts) return iso;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function formatUtc8Time(iso: string): string {
  if (!iso) return '—';
  const parts = getUtc8Parts(iso);
  if (!parts) return iso;
  return `${parts.hour}:${parts.minute}`;
}

export function formatUtc8WeekdayLabel(input: Date | string): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(d.getTime())) return String(input);
  return d.toLocaleDateString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    timeZone: UTC8_TZ,
  });
}

export function toUtc8WallDateKey(input: Date | string): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(d.getTime())) return '';
  return utcToZonedWallTime(d, UTC8_TZ).slice(0, 10);
}

/**
 * 基于 FNV-1a 32位哈希生成稳定的 4 位短标识（如 规格·4A2F），
 * 方便中文使用者一眼分辨规格、渲染、排期与视频，同时保留原始 ID 于 title 悬浮提示。
 */
export function shortCode(prefix: string, rawId: string | null | undefined): string {
  if (!rawId || !rawId.trim()) return `${prefix}·----`;
  const s = rawId.trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex4 = ((hash >>> 0) & 0xffff).toString(16).toUpperCase().padStart(4, '0');
  return `${prefix}·${hex4}`;
}

export function matchesSearchTokens(
  query: string,
  fields: Array<string | null | undefined>,
  codedIds: Array<{ prefix: string; id: string | null | undefined }> = []
): boolean {
  const kw = query.trim().toLowerCase();
  if (!kw) return true;
  const compactKw = kw.replace(/[·•.\s_-]+/g, '');
  for (const raw of fields) {
    if (!raw) continue;
    const lower = raw.toLowerCase();
    if (lower.includes(kw)) return true;
    if (compactKw && lower.replace(/[·•.\s_-]+/g, '').includes(compactKw)) return true;
  }
  for (const { prefix, id } of codedIds) {
    if (!id) continue;
    if (id.toLowerCase().includes(kw)) return true;
    const code = shortCode(prefix, id).toLowerCase();
    if (code.includes(kw)) return true;
    if (compactKw && code.replace(/[·•.\s_-]+/g, '').includes(compactKw)) return true;
  }
  return false;
}

export function formatAuditEntityLabel(entity: string): string {
  if (!entity) return '—';
  if (entity === 'ai_config') return 'AI 引擎配置';
  if (entity === 'secrets') return '平台凭据';
  if (entity === 'storage_config') return '存储配置';
  const idx = entity.indexOf(':');
  if (idx === -1) return entity;
  const kind = entity.slice(0, idx);
  const id = entity.slice(idx + 1);
  const map: Record<string, string> = {
    spec: '规格',
    render: '渲染',
    video: '排期',
    remote_video: '视频',
    remote: '视频',
    idea: '创意',
    comment: '评论',
    compilation: '合集',
    channel: '频道',
    melody: '旋律',
    batch: '批次',
  };
  const prefix = map[kind];
  if (!prefix) return entity;
  if (kind === 'channel') return `频道·${id}`;
  return shortCode(prefix, id);
}

const MECHANIC_LABELS: Record<string, string> = {
  'melody-bounce': '旋律弹跳',
  'ball-sort': '彩色球分拣',
  'pendulum-wave': '单摆谐振波',
  'orbit-sync': '行星轨道共振',
  'rings-escape': '旋转圆环逃逸',
  hop: '旋律跳跃',
  rain: '雨滴奏乐',
  ring: '圆环旋律',
  multiply: '碰撞裂变',
  plinko: '普林科弹珠',
  sort: '排序之声',
  sorting: '视觉排序',
  Pendulum: '物理单摆',
  pendulum: '双摆/单摆',
  gravity: '多球引力盒',
  spiral: '螺旋共振',
  maze: '重力迷宫',
  domino: '多米诺连锁',
  marble: '弹珠竞速',
  spirograph: '万花尺曲线',
  fourier: '傅里叶本轮',
  lorenz: '洛伦兹吸引子',
  sandpile: '分形沙堆',
  voronoi: '泰森多边形',
  flowfield: '噪声流场',
  metaballs: '融球流体',
};

export function mechanicLabel(mechanic: string): string {
  return MECHANIC_LABELS[mechanic] ?? mechanic;
}

const ARENA_LABELS: Record<string, string> = {
  hexagon: '六边形框',
  circle: '圆形共振框',
  triangle: '三角形框',
  funnel: '漏斗轨道',
  'step-bins': '阶梯分拣仓',
  'wave-beam': '谐波悬梁',
  'concentric-rings': '同心轨道圈',
  'c-rings': '缺口圆环',
  'neon-stage': '霓虹舞台',
  workbench: '工坊物理画布',
};

export function arenaLabel(arena: string): string {
  return ARENA_LABELS[arena] ?? arena;
}

const RULE_LABELS: Record<string, string> = {
  'split-on-bounce': '碰撞分裂',
  'grow-on-bounce': '弹跳膨胀',
  'speed-up': '碰撞加速',
  'shrink-wall': '边界收缩',
  'pitch-climb': '音高阶梯攀升',
  'color-filter': '颜色分流过滤',
  'color-filter-gate': '颜色门控分流',
  'harmonic-sweep': '谐波扫频对齐',
  'phase-flip': '相位翻转',
  'gravity-pulse': '重力脉冲',
  'harmonic-align': '相位同步共振',
  'reverse-outer': '外圈反向旋转',
  'pulse-rings': '脉冲共振环',
  'ring-escape': '缺口逃逸升级',
  'deterministic-sim': '确定性物理音画',
};

export function ruleLabel(rule: string): string {
  return RULE_LABELS[rule] ?? rule;
}

const HOOK_STYLE_LABELS: Record<string, string> = {
  countdown: '倒计时悬念',
  mystery: '猜歌名悬念',
  prediction: '赢家预测',
  escalation: '指数升级',
  contrast: '反差对比',
};

export function hookStyleLabel(style: string): string {
  return HOOK_STYLE_LABELS[style] ?? style;
}

export function licenseLabel(license: string): { label: string; compliant: boolean; toneClass: string } {
  if (license === 'public-domain') {
    return {
      label: '公版授权 (PD)',
      compliant: true,
      toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    };
  }
  if (license === 'cc0') {
    return {
      label: 'CC0 无版权',
      compliant: true,
      toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    };
  }
  if (license === 'original') {
    return {
      label: '原创自制',
      compliant: true,
      toneClass: 'border-sky-200 bg-sky-50 text-sky-700',
    };
  }
  return {
    label: `待核查 (${license})`,
    compliant: false,
    toneClass: 'border-amber-200 bg-amber-50 text-amber-700',
  };
}

export function privacyLabel(privacy: string): string {
  if (privacy === 'public') return '已公开';
  if (privacy === 'unlisted') return '不公开';
  if (privacy === 'private') return '私享';
  return privacy;
}

export function performanceTierLabel(tier?: string): { label: string; toneClass: string } {
  if (tier === 'breakout') return { label: '爆款破圈', toneClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
  if (tier === 'solid') return { label: '稳健达标', toneClass: 'bg-sky-50 text-sky-700 border-sky-200' };
  if (tier === 'flop') return { label: '低迷待优', toneClass: 'bg-rose-50 text-rose-700 border-rose-200' };
  return { label: '观察中', toneClass: 'bg-slate-100 text-slate-600 border-slate-200' };
}

export function specStatusMeta(status: SpecLifecycleStatus): { label: string; toneClass: string } {
  const map: Record<SpecLifecycleStatus, { label: string; toneClass: string }> = {
    idea: { label: '创意草稿', toneClass: 'border-slate-200 bg-slate-50 text-slate-600' },
    spec_ready: { label: '待渲染', toneClass: 'border-slate-200 bg-slate-50 text-slate-700' },
    queued: { label: '排队渲染', toneClass: 'border-sky-200 bg-sky-50 text-sky-700' },
    rendering: { label: '渲染中', toneClass: 'border-sky-200 bg-sky-50 text-sky-700' },
    rendered: { label: '渲染就绪', toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-700' },
    qa_failed: { label: 'QA 未通过', toneClass: 'border-rose-200 bg-rose-50 text-rose-700' },
    in_review: { label: '审核中', toneClass: 'border-amber-200 bg-amber-50 text-amber-800' },
    approved: { label: '已审核', toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-700' },
    rejected: { label: '已驳回', toneClass: 'border-rose-200 bg-rose-50 text-rose-700' },
    scheduled: { label: '已排期', toneClass: 'border-indigo-200 bg-indigo-50 text-indigo-700' },
    published: { label: '已发布', toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
    measured: { label: '已采集表现', toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  };
  return map[status] ?? { label: status, toneClass: 'border-slate-200 bg-slate-50 text-slate-700' };
}

export function describeVideoPublishStatus(
  video: VideoRecord,
  remoteVideos: RemoteVideo[] = []
): { label: string; detail: string; toneClass: string } {
  const matchedRemote =
    (video.yt_video_id && remoteVideos.find((r) => r.yt_video_id === video.yt_video_id)) ||
    remoteVideos.find((r) => r.title.trim().toLowerCase() === video.title.trim().toLowerCase());

  if (video.state === 'withdrawn') {
    return {
      label: '已撤回',
      detail: '已设为私享并停止发布',
      toneClass: 'border-rose-200 bg-rose-50 text-rose-700',
    };
  }

  if (matchedRemote?.privacy === 'public' || (video.state === 'published' && video.privacy === 'public')) {
    return {
      label: '已公开发布 ✓',
      detail: video.published_at ? `公开时间 ${formatUtc8DateTime(video.published_at)}` : 'YouTube 已公开可见',
      toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    };
  }

  if (video.state === 'failed') {
    return {
      label: '上传失败 · 待重试',
      detail: video.error_message || '可点击幂等恢复上传',
      toneClass: 'border-rose-200 bg-rose-50 text-rose-700',
    };
  }

  if (video.state === 'uploading') {
    return {
      label: '正在上传 YT',
      detail: '传输成片至 YouTube',
      toneClass: 'border-sky-200 bg-sky-50 text-sky-700',
    };
  }

  if (video.yt_video_id) {
    const schedMs = Date.parse(video.scheduled_at);
    if (video.state === 'published' && video.privacy === 'private' && !Number.isNaN(schedMs) && schedMs > Date.now()) {
      return {
        label: '已传YT·定时公开',
        detail: `将于 ${formatUtc8DateTime(video.scheduled_at)} 自动公开`,
        toneClass: 'border-sky-200 bg-sky-50 text-sky-800',
      };
    }
    if (video.privacy === 'unlisted') {
      return {
        label: '已传YT(不公开)',
        detail: '已上传至 YouTube，可见性为不公开',
        toneClass: 'border-amber-200 bg-amber-50 text-amber-800',
      };
    }
    return {
      label: '已传YT(私享·待公开)',
      detail: '已上传至 YouTube，当前仅私享可见',
      toneClass: 'border-amber-200 bg-amber-50 text-amber-800',
    };
  }

  if (video.state === 'semi_manual_pending') {
    return {
      label: '已排期·待传YouTube',
      detail: `本地半手动发布包 · 计划 ${formatUtc8DateTime(video.scheduled_at)}`,
      toneClass: 'border-amber-200 bg-amber-50 text-amber-800',
    };
  }

  if (video.state === 'scheduled') {
    return {
      label: '已排期·未传YouTube',
      detail: `计划时间 ${formatUtc8DateTime(video.scheduled_at)}`,
      toneClass: 'border-indigo-200 bg-indigo-50 text-indigo-700',
    };
  }

  return {
    label: `已发布 (${privacyLabel(video.privacy)})`,
    detail: video.published_at ? formatUtc8DateTime(video.published_at) : '',
    toneClass: 'border-slate-200 bg-slate-50 text-slate-700',
  };
}

export function describeSpecPublishStage(
  spec: SpecRecord,
  videos: VideoRecord[] = [],
  remoteVideos: RemoteVideo[] = []
): { label: string; detail: string; toneClass: string } {
  const matchedVideos = videos.filter((v) => v.spec_id === spec.id);
  const activeVideo =
    matchedVideos.find((v) => v.state !== 'withdrawn') ?? matchedVideos[0] ?? null;
  if (activeVideo) {
    return describeVideoPublishStatus(activeVideo, remoteVideos);
  }

  const matchedRemote = remoteVideos.find(
    (r) => !r.is_legacy && r.title.trim().toLowerCase() === spec.spec.publish.title.trim().toLowerCase()
  );
  if (matchedRemote) {
    return matchedRemote.privacy === 'public'
      ? {
          label: '已公开发布 ✓',
          detail: `远端播放 ${matchedRemote.views.toLocaleString()}`,
          toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-800',
        }
      : {
          label: `已传YT(${privacyLabel(matchedRemote.privacy)})`,
          detail: `远端 ID ${matchedRemote.yt_video_id}`,
          toneClass: 'border-amber-200 bg-amber-50 text-amber-800',
        };
  }

  switch (spec.status) {
    case 'idea':
    case 'spec_ready':
      return { label: '未渲染', detail: '尚未进入渲染队列', toneClass: 'border-slate-200 bg-slate-50 text-slate-600' };
    case 'queued':
    case 'rendering':
      return { label: '渲染中', detail: '正在合成音画', toneClass: 'border-sky-200 bg-sky-50 text-sky-700' };
    case 'rendered':
      return { label: '渲染就绪·待审校', detail: '成片已生成，可进审核队列', toneClass: 'border-sky-200 bg-sky-50 text-sky-700' };
    case 'qa_failed':
      return { label: 'QA 未通过', detail: '需调整参数后重渲', toneClass: 'border-rose-200 bg-rose-50 text-rose-700' };
    case 'in_review':
      return { label: '审核中', detail: '待审核队列人工放行', toneClass: 'border-amber-200 bg-amber-50 text-amber-800' };
    case 'approved':
      return { label: '已审核·待排期', detail: '等待分配发布时间', toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-700' };
    case 'rejected':
      return { label: '已驳回', detail: '需修改后重投', toneClass: 'border-rose-200 bg-rose-50 text-rose-700' };
    case 'scheduled':
      return { label: '已排期·未传YouTube', detail: '请在排期页执行上传', toneClass: 'border-indigo-200 bg-indigo-50 text-indigo-700' };
    case 'published':
    case 'measured':
      return { label: '已公开发布 ✓', detail: '已完成发布', toneClass: 'border-emerald-200 bg-emerald-50 text-emerald-800' };
    default:
      return { label: spec.status, detail: '', toneClass: 'border-slate-200 bg-slate-50 text-slate-700' };
  }
}

export function jobTypeLabel(type: string): string {
  const map: Record<string, string> = {
    render: '确定性渲染',
    upload: '上传 YouTube',
    sync_videos: '同步远端视频',
    snapshot_metrics: '拉取表现快照',
    sync_comments: '同步评论',
    cleanup: '磁盘清理',
    replenish: '自动补货 Spec',
    l1_auto_approve: 'L1 超时过审',
  };
  return map[type] ?? type;
}

export function jobStatusLabel(status: string): string {
  const map: Record<string, string> = {
    queued: '排队中',
    running: '运行中',
    completed: '已完成',
    failed: '失败',
  };
  return map[status] ?? status;
}

export function aiPurposeLabel(purpose: string): string {
  const map: Record<string, string> = {
    specgen: '创意批量生成',
    next_episode: '做下一集续集',
    qa_vision: '视觉安全区抽检',
    comment_draft: '评论回复起草',
    metadata_rewrite: '标题文案防重润色',
    data_expand: '表现数据扩散创作',
  };
  return map[purpose] ?? purpose;
}

export function aiProviderLabel(provider: AiProviderType | string): string {
  if (provider === 'gemini') return 'Gemini 原生协议';
  if (provider === 'openai-compatible') return 'OpenAI 兼容接口';
  if (provider === 'anthropic') return 'Anthropic Claude';
  return provider;
}
