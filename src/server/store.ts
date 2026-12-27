import fs from 'node:fs';
import path from 'node:path';
import {
  computeScoreboardAndMix,
  evaluateChannelTrustLevel,
  findL1AutoApproveCandidates,
} from '../domain/bandit.ts';
import { scoreChannelVideos } from '../domain/analytics.ts';
import { sha256Hex } from '../domain/hash.ts';
import { INITIAL_MELODIES } from '../domain/melodies.ts';
import { evaluateNovelty } from '../domain/novelty.ts';
import {
  canConsumeQuota,
  computeQuotaSummary,
  findNextPublishSlot,
  getPacificDateString,
  YOUTUBE_QUOTA_COSTS,
} from '../domain/quota.ts';
import {
  isOwnerAuthoredComment,
  reconcileChannelRecordsWithRemote,
} from '../domain/reconcile-local.ts';
import { runDeterministicSimulation } from '../domain/simulation.ts';
import { FIXTURE_BALL_SORT, FIXTURE_MELODY_BOUNCE, FIXTURE_ORBIT_SYNC, FIXTURE_PENDULUM_WAVE, TEMPLATE_REGISTRY } from '../domain/templates.ts';
import type {
  AICallEntry,
  AiProviderConfig,
  AiProviderSlotConfig,
  AiProviderType,
  AuditLogEntry,
  Channel,
  ChannelProfile,
  CommentRecord,
  CompilationRecord,
  DbAdapterConfig,
  IdeaRecord,
  JobItem,
  MelodyEntry,
  QuotaLedgerEntry,
  ReferenceChannelRecord,
  ReferenceVideoRecord,
  RemoteVideo,
  RenderRecord,
  ReviewRecord,
  ServerEnvStatus,
  SpecRecord,
  StorageConfig,
  ThinkingLevel,
  TrendSignalRecord,
  VideoRecord,
  VideoSpec,
  WorkbenchPublishedLink,
  WorkspaceMergeSummary,
} from '../domain/types.ts';
export type { WorkspaceMergeSummary };
import { computeSpecHash } from '../domain/videospec.ts';
import {
  cleanupChannelMediaFiles,
  DEFAULT_DB_CONFIG,
  DEFAULT_STORAGE_CONFIG,
  normalizeDbConfig,
  normalizeStorageConfig,
} from './storage.ts';
import { normalizeSyncSchedule } from './auto-sync.ts';
import { getAppBaseUrl, getYoutubeRedirectUri, isYoutubeApiKeyConfigured, isYoutubeOAuthConfigured } from './youtube.ts';
import {
  bindSecretsSource,
  describeSecret,
  isSecretConfigured,
  SECRET_ENV_MAP,
  SECRET_LABELS,
  type AppSecrets,
} from './secrets.ts';
import {
  auditPublishMetadata,
  DEFAULT_METADATA_REWRITE_PROMPT,
  sanitizeYoutubeSnippet,
} from '../domain/metadata-guard.ts';
import {
  extractWorkbenchMetaFromSpec,
  WORKBENCH_ENGINE_LABELS,
  workbenchItemToStudioSpec,
  type WorkbenchEnqueueItem,
} from '../workbench/bridge.ts';
import { songById } from '../workbench/catalog/songs.ts';
import { clampTempoScale } from '../workbench/engine/presets.ts';
import { THEMES } from '../workbench/engine/util.ts';

export function defaultSlotForProvider(provider: AiProviderType): AiProviderSlotConfig {
  if (provider === 'openai-compatible') {
    return { base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', thinking_level: 'max' };
  }
  if (provider === 'anthropic') {
    return { base_url: 'https://api.anthropic.com', model: 'claude-3-7-sonnet-20250219', thinking_level: 'max' };
  }
  return { base_url: '', model: 'gemini-4-hydrogen', thinking_level: 'max' };
}

function normalizeThinkingLevel(raw: unknown, fallback: ThinkingLevel = 'max'): ThinkingLevel {
  return raw === 'off' || raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'max' ? raw : fallback;
}

export const DEFAULT_AI_CONFIG: AiProviderConfig = {
  provider: 'gemini',
  base_url: '',
  model: 'gemini-4-hydrogen',
  thinking_level: 'max',
  providers: {
    gemini: defaultSlotForProvider('gemini'),
    'openai-compatible': defaultSlotForProvider('openai-compatible'),
    anthropic: defaultSlotForProvider('anthropic'),
  },
  prompts: {
    specgen_system: `你是一个 YouTube Shorts 频道的创意总监，频道发布"代码渲染的物理 + 旋律模拟"短视频。你的目标不是"生成一个能渲染的 JSON"，而是写出"头 2 秒留得住人、中间有升级、结尾有高潮、观众想转发"的视频规格。

频道的真实数据告诉我们：
- 目前频道继续观看率中位约 ~49%、4 周目标是冲过 52% 并避开 <38% 低留存题材，分享率偏低。所以每条视频必须有"强钩子"和"值得转发的瞬间"。
- 继续观看最高的视频具备：明确的数字承诺（例如"10 秒内完成"）、逐步升级的结构（同一旋律越来越快）、观众熟悉的旋律。
- 最差的视频是：讲解型、对同一机制换皮重复的。

必须遵守：
1. 严格保留系统指定的 mechanic、arena、rule、music_piece、hook_style、title_pattern、ending，不要更改。
2. concept.twist（必填，≥12 字符）：用一句话写出这条视频里"出人意料的那一刻"——例如数量突然暴增、规则突变、静音后爆发、结尾揭晓答案。没有 twist 的方案不允许输出。
3. scene.arc.preset（必填）：按钩子类型选择——prediction/mystery → "drop" 或 "tease-then-build"；escalation → "ramp" 或 "countdown"；contrast → "wave"。climax_at 取 0.8–0.9。
4. scene.style.fx.level 取 2 或 3；旋律型视频建议 3。
5. 强度下限（不要保守）：旋转速度的绝对值 ≥ 12°/s；balls.speed ≥ 0.8；分裂/变化规则的 every_n_bounces ≤ 3；摆的数量 ≥ 12；轨道数 ≥ 8。
6. hook_line ≤ 6 个英文单词，必须是"问题"或"具体数字承诺"，不要写科普式开场。timeline 里的 hook 必须在 t=0、dur ≤ 2.2。
7. title ≤ 100 字符，不含 #标签，最多 1 个 emoji，不能复用近期标题骨架；标题里要包含一个具体数字或明确的结果承诺，禁止虚构未验证的百分比声称（如 90% pick wrong）。
8. duration：全部紧凑控制在 22–30 秒最佳留存区间（尤其是钟摆/卡农/排序竞速控制在 24–29 秒）；描述底部加一句 "Simulated with custom code, no real footage."。
9. 每 3 条里至少有 1 条使用"熟悉旋律（recognizability ≥ 4）"或算法双栏对比（sortrace）；单栏排序和球桶分拣类每周最多 1 条。
10. novelty_notes ≥ 25 字符，必须说明"结构上"和"听感上"与最近视频的具体区别（不是只换颜色）。
11. first_comment ≤ 140 字符，必须是让人想回答的问题（猜歌名/猜加速比/猜先停时刻）。
12. 不要输出任何解释文字，只输出符合 schema 的 JSON。`,
    next_episode: `你是 YouTube Shorts 频道续集策划。上一集的内容、机制与 twist 会一并给你。

续集必须遵守：
1. 机制、arena、rule、music_piece 与上一集保持一致，让观众一眼认出是同一个系列。
2. 强度必须比上一集升一级（intensity step-up）：从下面挑一项并明确写进 concept.twist 之外的参数里——arc.preset 往更激烈的方向走（如 tease-then-build → drop）、climax_at 提前 0.02–0.05、fx.level 提到 3、叠加规则的 every_n_bounces 减 1、或 balls.speed 提高 0.1 以上。至少要改两项。
3. concept.twist 必填且必须与上一集不同：不允许复用同样的"那一刻"。可以升级它（暴增 → 二次暴增）、反转它（结尾揭晓 → 开头就揭晓但结果相反），或换一类反转。
4. hook_line ≤ 6 个英文单词，必须是"问题"或"具体数字承诺"；标题含具体数字或明确结果承诺。
5. novelty_notes ≥ 25 字符，必须写清"结构上"和"听感上"比上一集强在哪里。
6. scene.arc.preset 必填、scene.style.fx.level 取 2 或 3。
7. 不要输出任何解释文字，只输出符合 schema 的 JSON。`,
    comment_reply:
      'Write a concise, friendly reply (max 200 chars, max 1 emoji). If spam, scam, links, or abuse, set action="hide" and text="".',
    metadata_rewrite: DEFAULT_METADATA_REWRITE_PROMPT,
  },
};

export function normalizeAiConfig(
  raw?: (Omit<Partial<AiProviderConfig>, 'prompts'> & { prompts?: Partial<AiProviderConfig['prompts']> }) | null
): AiProviderConfig {
  const provider: AiProviderType =
    raw?.provider === 'openai-compatible' || raw?.provider === 'anthropic' ? raw.provider : 'gemini';

  const providers: Record<AiProviderType, AiProviderSlotConfig> = {
    gemini: defaultSlotForProvider('gemini'),
    'openai-compatible': defaultSlotForProvider('openai-compatible'),
    anthropic: defaultSlotForProvider('anthropic'),
  };

  for (const key of ['gemini', 'openai-compatible', 'anthropic'] as AiProviderType[]) {
    const slotRaw = raw?.providers?.[key];
    if (slotRaw && typeof slotRaw === 'object') {
      const def = defaultSlotForProvider(key);
      providers[key] = {
        base_url: typeof slotRaw.base_url === 'string' ? slotRaw.base_url.trim() : def.base_url,
        model: typeof slotRaw.model === 'string' && slotRaw.model.trim() ? slotRaw.model.trim() : def.model,
        thinking_level: normalizeThinkingLevel(slotRaw.thinking_level, def.thinking_level),
      };
    }
  }

  const activeDef = providers[provider];
  const activeBaseUrl = typeof raw?.base_url === 'string' ? raw.base_url.trim() : activeDef.base_url;
  const activeModel =
    typeof raw?.model === 'string' && raw.model.trim() ? raw.model.trim() : activeDef.model;
  const activeThinking = normalizeThinkingLevel(raw?.thinking_level, activeDef.thinking_level);

  providers[provider] = {
    base_url: activeBaseUrl,
    model: activeModel,
    thinking_level: activeThinking,
  };

  return {
    provider,
    base_url: activeBaseUrl,
    model: activeModel,
    thinking_level: activeThinking,
    providers,
    prompts: {
      specgen_system:
        typeof raw?.prompts?.specgen_system === 'string' && raw.prompts.specgen_system.trim()
          ? raw.prompts.specgen_system
          : DEFAULT_AI_CONFIG.prompts.specgen_system,
      next_episode:
        typeof raw?.prompts?.next_episode === 'string' && raw.prompts.next_episode.trim()
          ? raw.prompts.next_episode
          : DEFAULT_AI_CONFIG.prompts.next_episode,
      comment_reply:
        typeof raw?.prompts?.comment_reply === 'string' && raw.prompts.comment_reply.trim()
          ? raw.prompts.comment_reply
          : DEFAULT_AI_CONFIG.prompts.comment_reply,
      metadata_rewrite:
        typeof raw?.prompts?.metadata_rewrite === 'string' && raw.prompts.metadata_rewrite.trim()
          ? raw.prompts.metadata_rewrite
          : DEFAULT_AI_CONFIG.prompts.metadata_rewrite,
    },
  };
}

export function getServerEnvStatus(): ServerEnvStatus {
  const isSet = (val: string | undefined, placeholders: string[] = []) => {
    if (!val) return false;
    const trimmed = val.trim();
    if (!trimmed) return false;
    return !placeholders.some((p) => trimmed.startsWith(p));
  };
  return {
    gemini_key: isSecretConfigured('gemini_api_key'),
    custom_ai_key: isSecretConfigured('custom_ai_api_key'),
    anthropic_key: isSecretConfigured('anthropic_api_key'),
    youtube_api_key: isYoutubeApiKeyConfigured(),
    google_client_id: isSecretConfigured('google_client_id'),
    google_client_secret: isSecretConfigured('google_client_secret'),
    s3_credentials:
      isSecretConfigured('storage_access_key_id') && isSecretConfigured('storage_secret_access_key'),
    webdav_credentials:
      isSecretConfigured('webdav_username') && isSecretConfigured('webdav_password'),
    database_url: isSet(process.env.DATABASE_URL, ['MY_', 'postgres://user:pass']),
  };
}

export interface StudioDatabase {
  channels: Channel[];
  profiles: ChannelProfile[];
  ai_config: AiProviderConfig;
  storage_config: StorageConfig;
  db_config: DbAdapterConfig;
  melodies: MelodyEntry[];
  specs: SpecRecord[];
  renders: RenderRecord[];
  reviews: ReviewRecord[];
  videos: VideoRecord[];
  remote_videos: RemoteVideo[];
  compilations: CompilationRecord[];
  quota_ledger: QuotaLedgerEntry[];
  ai_calls: AICallEntry[];
  audit_log: AuditLogEntry[];
  jobs: JobItem[];
  ideas: IdeaRecord[];
  comments: CommentRecord[];
  reference_channels: ReferenceChannelRecord[];
  reference_videos: ReferenceVideoRecord[];
  trend_signals: TrendSignalRecord[];
  /** 按频道保存的工坊已发布绑定/手动确认记录 */
  workbench_links?: Record<string, Record<string, WorkbenchPublishedLink>>;
  /** 后台表单保存的凭据；留空则回退到环境变量 */
  secrets?: Partial<AppSecrets>;
}

export function resolveDbPath(overridePath?: string): string {
  const raw = overridePath?.trim() || process.env.STORAGE_DB_PATH?.trim() || './data/studio-db.json';
  return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
}

const DB_PATH = resolveDbPath();

export function createSeedDatabase(): StudioDatabase {
  const now = '2026-11-13T08:00:00.000Z';
  const channels: Channel[] = [
    {
      id: 'ch-physics-music',
      slug: 'physics-music',
      yt_channel_id: 'UC_PHYSICS_MUSIC_01',
      title: 'Physics & Music Shorts',
      status: 'audit_pending',
      api_audit_verified: false,
      gcp_project_ref: 'proj-shorts-studio',
      created_at: '2026-10-26T00:00:00.000Z',
    },
    {
      id: 'ch-algo-sounds',
      slug: 'algo-sounds',
      yt_channel_id: 'UC_ALGO_SOUNDS_02',
      title: 'Algorithm & Math Acoustics',
      status: 'connected',
      api_audit_verified: false,
      gcp_project_ref: 'proj-shorts-studio',
      created_at: '2026-11-01T00:00:00.000Z',
    },
  ];

  const profiles: ChannelProfile[] = [
    {
      channel_id: 'ch-physics-music',
      locale: 'en-US',
      niche: 'melody-physics-simulations',
      brand: {
        primary_color: '#0F172A',
        palette_family: 'neon',
        tone_rules: 'Concise, curious, invite viewers to guess the melody or winning bin',
        forbidden_topics: ['clickbait', 'copyrighted pop songs', 'politics'],
      },
      allowed_templates: ['melody-bounce', 'ball-sort', 'pendulum-wave', 'orbit-sync'],
      review_mode: 'L0',
      trust_level: 0,
      novelty_mode: 'warn',
      daily_cap: 3,
      is_new_channel: false,
      tz: 'America/New_York',
      posting_windows: [
        ['17:00', '22:00'],
        ['12:00', '14:00'],
      ],
      ai_budget_monthly_usd: 5,
    },
    {
      channel_id: 'ch-algo-sounds',
      locale: 'en-US',
      niche: 'sorting-algorithms-and-math-sonification',
      brand: {
        primary_color: '#1E293B',
        palette_family: 'mono',
        tone_rules: 'Minimalist, analytical, pure acoustic math tone',
        forbidden_topics: ['hyperbolic claims', 'pop music'],
      },
      allowed_templates: ['ball-sort', 'melody-bounce', 'pendulum-wave', 'orbit-sync'],
      review_mode: 'L0',
      trust_level: 0,
      novelty_mode: 'block',
      daily_cap: 2,
      is_new_channel: true,
      tz: 'America/New_York',
      posting_windows: [['18:00', '21:00']],
      ai_budget_monthly_usd: 5,
    },
  ];

  const spec1: VideoSpec = structuredClone(FIXTURE_MELODY_BOUNCE);
  const spec2: VideoSpec = structuredClone(FIXTURE_BALL_SORT);
  const spec3: VideoSpec = {
    ...structuredClone(FIXTURE_MELODY_BOUNCE),
    spec_key: 'mb-ode-to-joy-triangle-grow-0003',
    concept: {
      working_title: 'Ode to Joy with growing ball in rotating triangle',
      hook_line: 'Wait for the final bounce',
      hook_style: 'escalation',
      payoff: 'Ball grows 3% on each bounce inside a spinning triangle until it fills the frame.',
      emotion: 'satisfying',
      series: { slug: 'name-that-tune', episode: 2, title: 'Name That Tune' },
      novelty_notes:
        'Episode 2 switches to a rotating triangle arena with grow-on-bounce rule and Ode to Joy melody instead of Canon in D.',
    },
    scene: {
      ...structuredClone(FIXTURE_MELODY_BOUNCE.scene),
      seed: 441209,
      params: {
        arena: { shape: 'triangle', size: 0.8, wall_thickness: 0.012, rotation_deg_per_s: 12 },
        balls: { count_start: 1, radius: 0.022, speed: 0.58, restitution: 1.01, gravity: 0.15, max_count: 1 },
        rule: { type: 'grow_on_bounce', scale_factor: 1.035 },
        note_trigger: { on: 'ball_wall_collision', velocity_from: 'impact' },
      },
    },
    timeline: [
      { t: 0, dur: 1.5, type: 'text', role: 'hook', text: 'Wait for the final bounce', position: 'top-safe' },
      { t: -2, dur: 2, type: 'text', role: 'end_card', text: 'Name That Tune • Part 2', position: 'bottom-safe' },
    ],
    audio: {
      ...structuredClone(FIXTURE_MELODY_BOUNCE.audio),
      music: {
        melody_ref: { source: 'library', id: 'pd:ode-to-joy' },
        transpose: 0,
        tempo_bpm: 112,
        instrument: 'glockenspiel',
        note_mapping: 'per_collision',
        wrap: 'loop',
        reverb: 0.1,
      },
    },
    publish: {
      ...structuredClone(FIXTURE_MELODY_BOUNCE.publish),
      title: '1 Ball Grows Every Bounce Until It Fills the Triangle',
      first_comment: 'Recognize this Beethoven melody? Comment below 👇',
    },
    axes: {
      mechanic: 'melody-bounce',
      arena: 'triangle',
      rule: 'grow-on-bounce',
      music_piece: 'pd:ode-to-joy',
      hook_style: 'escalation',
      title_pattern: 'statement',
      ending: 'loop',
      palette_family: 'neon',
      instrument: 'glockenspiel',
    },
  };

  // Channel 2 isolated spec
  const specCh2: VideoSpec = {
    ...structuredClone(FIXTURE_BALL_SORT),
    spec_key: 'bs-algo-quicksort-mono-0001',
    channel_slug: 'algo-sounds',
    concept: {
      working_title: 'Monochrome Peg Array Acoustic Sort',
      hook_line: 'Can 32 spheres self-sort?',
      hook_style: 'countdown',
      payoff: 'Monochrome spheres cascade through staggered pegs into 4 harmonic bins.',
      emotion: 'curious',
      series: null,
      novelty_notes: 'Channel B monochrome aesthetic with 32 balls and stepped bins.',
    },
    axes: {
      mechanic: 'ball-sort',
      arena: 'stairs',
      rule: 'moving-gate',
      music_piece: 'gen:lydian-3141',
      hook_style: 'countdown',
      title_pattern: 'question',
      ending: 'reveal',
      palette_family: 'mono',
      instrument: 'pluck',
    },
    publish: {
      ...structuredClone(FIXTURE_BALL_SORT.publish),
      title: '32 Spheres Sort Into Harmonic Bins in 22s',
      first_comment: 'Which frequency sounded cleanest to you?',
    },
  };

  const specs: SpecRecord[] = [
    {
      id: 'spec-1',
      channel_id: 'ch-physics-music',
      spec: spec1,
      spec_hash: computeSpecHash(spec1),
      schema_version: 'videospec/1',
      status: 'in_review',
      series_id: 'name-that-tune',
      episode: 1,
      created_at: '2026-11-12T10:00:00.000Z',
      updated_at: now,
    },
    {
      id: 'spec-2',
      channel_id: 'ch-physics-music',
      spec: spec2,
      spec_hash: computeSpecHash(spec2),
      schema_version: 'videospec/1',
      status: 'spec_ready',
      series_id: null,
      episode: null,
      created_at: '2026-11-12T12:00:00.000Z',
      updated_at: now,
    },
    {
      id: 'spec-3',
      channel_id: 'ch-physics-music',
      spec: spec3,
      spec_hash: computeSpecHash(spec3),
      schema_version: 'videospec/1',
      status: 'scheduled',
      series_id: 'name-that-tune',
      episode: 2,
      created_at: '2026-11-11T09:00:00.000Z',
      updated_at: now,
    },
    {
      id: 'spec-ch2-1',
      channel_id: 'ch-algo-sounds',
      spec: specCh2,
      spec_hash: computeSpecHash(specCh2),
      schema_version: 'videospec/1',
      status: 'spec_ready',
      series_id: null,
      episode: null,
      created_at: '2026-11-12T14:00:00.000Z',
      updated_at: now,
    },
    {
      id: 'spec-4',
      channel_id: 'ch-physics-music',
      spec: structuredClone(FIXTURE_PENDULUM_WAVE),
      spec_hash: computeSpecHash(FIXTURE_PENDULUM_WAVE),
      schema_version: 'videospec/1',
      status: 'spec_ready',
      series_id: 'harmonic-waves',
      episode: 1,
      created_at: '2026-11-12T15:00:00.000Z',
      updated_at: now,
    },
    {
      id: 'spec-5',
      channel_id: 'ch-physics-music',
      spec: structuredClone(FIXTURE_ORBIT_SYNC),
      spec_hash: computeSpecHash(FIXTURE_ORBIT_SYNC),
      schema_version: 'videospec/1',
      status: 'spec_ready',
      series_id: null,
      episode: null,
      created_at: '2026-11-12T15:10:00.000Z',
      updated_at: now,
    },
  ];

  // Render spec1 and spec3 deterministically
  const mel1 = INITIAL_MELODIES.find((m) => m.id === 'pd:canon-in-d');
  const sim1 = runDeterministicSimulation(spec1, mel1);
  const nov1 = evaluateNovelty(spec1, {
    channelProfile: profiles[0],
    channelHistory: [{ spec_id: 'spec-3', spec: spec3, created_at: '2026-11-11T09:00:00.000Z' }],
    crossChannelSpecs: [{ channel_id: 'ch-algo-sounds', spec: specCh2 }],
    now: new Date(now),
  });

  const mel3 = INITIAL_MELODIES.find((m) => m.id === 'pd:ode-to-joy');
  const sim3 = runDeterministicSimulation(spec3, mel3);
  const nov3 = evaluateNovelty(spec3, {
    channelProfile: profiles[0],
    channelHistory: [],
    crossChannelSpecs: [{ channel_id: 'ch-algo-sounds', spec: specCh2 }],
    now: new Date(now),
  });

  const renders: RenderRecord[] = [
    {
      id: 'rnd-1',
      channel_id: 'ch-physics-music',
      spec_id: 'spec-1',
      template_version: '1.0.0',
      status: 'completed',
      worker: 'local-deterministic-worker',
      started_at: '2026-11-12T10:05:00.000Z',
      ended_at: '2026-11-12T10:05:18.000Z',
      duration_ms: 18240,
      sim_hash: sim1.sim_hash,
      file_sha256: sha256Hex(`mp4:${sim1.sim_hash}`),
      events: sim1.events.slice(0, 120),
      qa_checks: sim1.qa_checks,
      qa_passed: sim1.qa_passed,
      novelty: nov1,
    },
    {
      id: 'rnd-3',
      channel_id: 'ch-physics-music',
      spec_id: 'spec-3',
      template_version: '1.0.0',
      status: 'completed',
      worker: 'github-actions-ubuntu',
      started_at: '2026-11-11T09:10:00.000Z',
      ended_at: '2026-11-11T09:12:40.000Z',
      duration_ms: 160000,
      sim_hash: sim3.sim_hash,
      file_sha256: sha256Hex(`mp4:${sim3.sim_hash}`),
      events: sim3.events.slice(0, 120),
      qa_checks: sim3.qa_checks,
      qa_passed: sim3.qa_passed,
      novelty: nov3,
    },
  ];

  const reviews: ReviewRecord[] = [
    {
      id: 'rev-3',
      channel_id: 'ch-physics-music',
      render_id: 'rnd-3',
      spec_id: 'spec-3',
      mode: 'L0',
      decision: 'approved',
      reason_tags: [],
      note: '第一秒起音明显，三角形旋转缩放清晰',
      decided_by: 'operator@shorts-studio',
      decided_at: '2026-11-11T10:00:00.000Z',
    },
  ];

  const videos: VideoRecord[] = [
    {
      id: 'vid-3',
      channel_id: 'ch-physics-music',
      spec_id: 'spec-3',
      render_id: 'rnd-3',
      yt_video_id: null,
      idempotency_key: 'upload:vid-3',
      state: 'semi_manual_pending',
      scheduled_at: '2026-11-14T22:00:00.000Z',
      published_at: null,
      privacy: 'private',
      title: spec3.publish.title,
      description: spec3.publish.description,
      first_comment: spec3.publish.first_comment ?? '',
      first_comment_posted: false,
      quota_deferred: false,
    },
  ];

  // Grounded in 01-channel-diagnosis.md real metrics snapshot
  const rawRemoteVideos: RemoteVideo[] = [
    {
      id: 'rv-1',
      channel_id: 'ch-physics-music',
      yt_video_id: 'JTrpkr4ZGCo',
      title: 'Canon in D on a Bouncing Ball Xylophone',
      published_at: '2026-11-08T17:00:00Z',
      privacy: 'public',
      duration_sec: 26,
      is_legacy: false,
      series_tag: 'melody-bounce',
      views: 1871,
      engaged_views: 923,
      avg_view_pct: 94.2,
      avg_view_sec: 24,
      stayed_to_watch_pct: 49.3,
      stayed_is_estimated: false,
      likes: 41,
      comments: 2,
      shares: 2,
      subs_gained: 4,
      subs_lost: 0,
      watch_hours: 12.5,
      retention_curve: [
        { ratio: 0.0, watch_ratio: 1.0 },
        { ratio: 0.1, watch_ratio: 0.84 },
        { ratio: 0.25, watch_ratio: 0.78 },
        { ratio: 0.5, watch_ratio: 0.72 },
        { ratio: 0.75, watch_ratio: 0.69 },
        { ratio: 1.0, watch_ratio: 0.66 },
      ],
      last_synced: now,
    },
    {
      id: 'rv-2',
      channel_id: 'ch-physics-music',
      yt_video_id: 'YT_ODE_02',
      title: 'Ode to Joy — Pendulum & Bounce Edition',
      published_at: '2026-11-09T17:00:00Z',
      privacy: 'public',
      duration_sec: 24,
      is_legacy: false,
      series_tag: 'melody-bounce',
      views: 1420,
      engaged_views: 702,
      avg_view_pct: 88.5,
      avg_view_sec: 21,
      stayed_to_watch_pct: 49.4,
      stayed_is_estimated: true,
      likes: 28,
      comments: 1,
      shares: 1,
      subs_gained: 2,
      subs_lost: 0,
      watch_hours: 8.2,
      last_synced: now,
    },
    {
      id: 'rv-3',
      channel_id: 'ch-physics-music',
      yt_video_id: 'YT_BINS_03',
      title: '16 Balls, 4 Bins... Can They Sort Themselves?',
      published_at: '2026-11-09T20:00:00Z',
      privacy: 'public',
      duration_sec: 25,
      is_legacy: false,
      series_tag: 'ball-sort',
      views: 1227,
      engaged_views: 758,
      avg_view_pct: 82.0,
      avg_view_sec: 20,
      stayed_to_watch_pct: 61.8,
      stayed_is_estimated: false,
      likes: 19,
      comments: 0,
      shares: 1,
      subs_gained: 1,
      subs_lost: 0,
      watch_hours: 5.4,
      last_synced: now,
    },
    {
      id: 'rv-4',
      channel_id: 'ch-physics-music',
      yt_video_id: 'YT_ORBIT_04',
      title: '14 Orbits Aligning in Harmonic Resonance',
      published_at: '2026-11-07T17:00:00Z',
      privacy: 'public',
      duration_sec: 80,
      is_legacy: false,
      series_tag: 'orbit-sync',
      views: 1290,
      engaged_views: 560,
      avg_view_pct: 64.0,
      avg_view_sec: 51,
      stayed_to_watch_pct: 43.4,
      stayed_is_estimated: true,
      likes: 17,
      comments: 0,
      shares: 1,
      subs_gained: 0,
      subs_lost: 0,
      watch_hours: 6.94,
      last_synced: now,
    },
    {
      id: 'rv-5',
      channel_id: 'ch-physics-music',
      yt_video_id: 'YT_QUICK_05',
      title: 'Quick Sort Algorithm Sounds Like Alien Telemetry',
      published_at: '2026-11-05T17:00:00Z',
      privacy: 'public',
      duration_sec: 16,
      is_legacy: false,
      series_tag: 'sort-sound',
      views: 897,
      engaged_views: 215,
      avg_view_pct: 131.0,
      avg_view_sec: 21,
      stayed_to_watch_pct: 24.0,
      stayed_is_estimated: false,
      likes: 8,
      comments: 0,
      shares: 0,
      subs_gained: 0,
      subs_lost: 1,
      watch_hours: 2.1,
      last_synced: now,
    },
    {
      id: 'rv-leg-1',
      channel_id: 'ch-physics-music',
      yt_video_id: 'YT_LEG_01',
      title: '消防设施操作员实操考核要点讲解',
      published_at: '2024-08-12T10:00:00Z',
      privacy: 'public',
      duration_sec: 485,
      is_legacy: true,
      series_tag: 'legacy-cn',
      views: 1,
      engaged_views: 1,
      avg_view_pct: 14.0,
      avg_view_sec: 68,
      stayed_to_watch_pct: 12.0,
      stayed_is_estimated: true,
      likes: 0,
      comments: 0,
      shares: 0,
      subs_gained: 0,
      subs_lost: 0,
      watch_hours: 0.02,
      last_synced: now,
    },
    {
      id: 'rv-leg-2',
      channel_id: 'ch-physics-music',
      yt_video_id: 'YT_LEG_02',
      title: '城市道路养护与标线施工安全培训',
      published_at: '2024-09-03T10:00:00Z',
      privacy: 'public',
      duration_sec: 320,
      is_legacy: true,
      series_tag: 'legacy-cn',
      views: 2,
      engaged_views: 1,
      avg_view_pct: 11.0,
      avg_view_sec: 35,
      stayed_to_watch_pct: 10.0,
      stayed_is_estimated: true,
      likes: 0,
      comments: 0,
      shares: 0,
      subs_gained: 0,
      subs_lost: 0,
      watch_hours: 0.02,
      last_synced: now,
    },
    {
      id: 'rv-leg-3',
      channel_id: 'ch-physics-music',
      yt_video_id: 'YT_LEG_03',
      title: '高分悬疑电影三分钟解说合集',
      published_at: '2024-11-19T10:00:00Z',
      privacy: 'public',
      duration_sec: 210,
      is_legacy: true,
      series_tag: 'legacy-cn',
      views: 0,
      engaged_views: 0,
      avg_view_pct: 0,
      avg_view_sec: 0,
      stayed_to_watch_pct: 0,
      stayed_is_estimated: true,
      likes: 0,
      comments: 0,
      shares: 0,
      subs_gained: 0,
      subs_lost: 0,
      watch_hours: 0,
      last_synced: now,
    },
  ];

  const remote_videos = scoreChannelVideos(rawRemoteVideos);
  const datePt = getPacificDateString();

  return {
    channels,
    profiles,
    ai_config: structuredClone(DEFAULT_AI_CONFIG),
    storage_config: structuredClone(DEFAULT_STORAGE_CONFIG),
    db_config: structuredClone(DEFAULT_DB_CONFIG),
    melodies: INITIAL_MELODIES,
    specs,
    renders,
    reviews,
    videos,
    remote_videos,
    compilations: [],
    quota_ledger: [
      {
        id: 'ql-seed-1',
        project_ref: 'proj-shorts-studio',
        channel_id: 'ch-physics-music',
        date_pt: datePt,
        units: 52,
        op: 'videos.list',
        ref: 'seed-sync',
        created_at: now,
      },
    ],
    ai_calls: [],
    audit_log: [
      {
        id: 'aud-1',
        channel_id: 'ch-physics-music',
        actor: 'system',
        action: 'channel_initialized',
        entity: 'ch-physics-music',
        payload: { api_audit_verified: false, mode: 'semi_manual_ready' },
        at: now,
      },
    ],
    jobs: [
      {
        id: 'job-seed-sync',
        channel_id: 'ch-physics-music',
        type: 'sync_videos',
        payload: { source: 'initial_seed' },
        status: 'completed',
        run_at: now,
        attempts: 1,
        max_attempts: 3,
        idempotency_key: 'sync:ch-physics-music:init',
        created_at: now,
        updated_at: now,
      },
    ],
    ideas: [
      {
        id: 'idea-seed-1',
        channel_id: 'ch-physics-music',
        batch_id: 'ideas-2026-11-12',
        idea: {
          idea_key: 'idea-pentagon-fur-elise-001',
          channel_slug: 'physics-music',
          mechanic: 'melody-bounce',
          arena: 'polygon',
          rule: 'speed-up',
          music_piece: 'pd:fur-elise',
          hook_style: 'mystery',
          hook_line: 'Can you name this Beethoven piece?',
          title_candidates: [
            'Can You Name This Melody Before Speed Hits 3x?',
            'Wait For The Final Bounce — Fur Elise Edition',
          ],
          payoff: 'Ball accelerates 4% per bounce inside a pentagon until the main motif locks in.',
          series: { slug: 'name-that-tune', episode: 3 },
          novelty_notes: 'Uses pentagon arena with speed-up rule and Fur Elise instead of Canon in D.',
          source: { kind: 'reference_video', ref: 'yt:JTrpkr4ZGCo' },
        },
        status: 'pending',
        spec_id: null,
        created_at: now,
      },
    ],
    comments: [
      {
        id: 'cmt-seed-1',
        channel_id: 'ch-physics-music',
        yt_comment_id: 'yt_c_001',
        yt_video_id: 'JTrpkr4ZGCo',
        video_title: 'Canon in D on a Bouncing Ball Xylophone',
        author: '@math_enjoyer',
        text: 'Guessed Canon in D on the 4th note! Could you try Turkish March in a spinning hexagon next?',
        is_reply_to_first_comment: true,
        is_question: true,
        priority_score: 120,
        status: 'inbox',
        ai_draft: 'Spot on at note 4! Turkish March in a spinning hexagon is queued up next.',
        ai_suggested_action: 'reply',
        created_at: now,
      },
      {
        id: 'cmt-seed-2',
        channel_id: 'ch-physics-music',
        yt_comment_id: 'yt_c_002',
        yt_video_id: 'YT_BINS_03',
        video_title: '16 Balls, 4 Bins... Can They Sort Themselves?',
        author: '@poly_rhythm',
        text: 'Wait how did the green balls filter past the moving gate at 0:14? Is that pure physics?',
        is_reply_to_first_comment: false,
        is_question: true,
        priority_score: 80,
        status: 'inbox',
        created_at: now,
      },
      {
        id: 'cmt-seed-3',
        channel_id: 'ch-physics-music',
        yt_comment_id: 'yt_c_003',
        yt_video_id: 'YT_ODE_02',
        video_title: 'Ode to Joy — Pendulum & Bounce Edition',
        author: '@free_crypto_drop_99',
        text: 'Check out my profile link for 1000x rewards now!! http://spam.example',
        is_reply_to_first_comment: false,
        is_question: false,
        priority_score: 10,
        status: 'inbox',
        ai_suggested_action: 'hide',
        created_at: now,
      },
    ],
    reference_channels: [
      {
        id: 'refc-1',
        channel_id: 'ch-physics-music',
        name: 'Satisfying Physics Simulation',
        handle: null,
        yt_channel_id: 'UCotJqOQEwG9OgDL2coBl9UA',
        tags: ['python-sim', 'synth-from-sim'],
        note: '标杆同机制频道（含合成音效参考）',
        last_polled_at: now,
      },
      {
        id: 'refc-2',
        channel_id: 'ch-physics-music',
        name: 'satisfying.ba11s',
        handle: null,
        yt_channel_id: null,
        tags: ['ball-escape', 'viral-origin'],
        note: '待解析 yt_channel_id（需人工确认后写入）',
        last_polled_at: null,
      },
    ],
    reference_videos: [
      {
        id: 'refv-seed-1',
        channel_id: 'ch-physics-music',
        ref_channel_id: 'refc-1',
        ref_channel_name: 'Satisfying Physics Simulation',
        yt_video_id: 'REF_OUTLIER_01',
        title: '1 Ball Doubles Every Bounce Until It Escapes',
        published_at: '2026-11-06T12:00:00Z',
        views: 420000,
        outlier_ratio: 11.4,
        extracted_axes: {
          mechanic_guess: 'melody-bounce',
          hook_guess: 'escalation',
          title_pattern: 'statement',
        },
      },
    ],
    trend_signals: [
      {
        id: 'tr-seed-1',
        channel_id: 'ch-physics-music',
        source: 'tiktok_creative_center',
        type: 'hashtag',
        name: '#oddlysatisfying',
        rank: 4,
        views: 312182870,
        growth_pct: 12,
        reference_only: false,
        note: 'US 区持续高热标签，适合与物理音效绑定',
        captured_at: now,
      },
      {
        id: 'tr-seed-2',
        channel_id: 'ch-physics-music',
        source: 'tiktok_creative_center',
        type: 'sound',
        name: 'Trending Pop Remix (Copyrighted)',
        rank: 2,
        views: 190000000,
        growth_pct: 28,
        reference_only: true,
        note: '仅作节奏情绪参考，严禁直接使用版权音轨',
        captured_at: now,
      },
    ],
  };
}

export function pruneStaleMockRemoteVideos(remoteVideos: RemoteVideo[]): RemoteVideo[] {
  const channelsWithReal = new Set<string>();
  for (const rv of remoteVideos) {
    if (!rv.yt_video_id.startsWith('YT_')) {
      channelsWithReal.add(rv.channel_id);
    }
  }
  if (channelsWithReal.size === 0) return remoteVideos;
  return remoteVideos.filter(
    (rv) => !channelsWithReal.has(rv.channel_id) || !rv.yt_video_id.startsWith('YT_')
  );
}

let cachedDb: StudioDatabase | null = null;

function normalizeDbShape(raw: Partial<StudioDatabase>): StudioDatabase {
  const seed = createSeedDatabase();
  const profiles = (raw.profiles ?? seed.profiles).map((p) => {
    const allowed = Array.from(new Set([...(p.allowed_templates ?? []), 'pendulum-wave', 'orbit-sync']));
    return { ...p, allowed_templates: allowed };
  });
  const remoteVideos = pruneStaleMockRemoteVideos(raw.remote_videos ?? seed.remote_videos);
  const normalized: StudioDatabase = {
    channels: raw.channels ?? seed.channels,
    profiles,
    ai_config: normalizeAiConfig(raw.ai_config),
    storage_config: normalizeStorageConfig(raw.storage_config),
    db_config: normalizeDbConfig(raw.db_config),
    melodies: raw.melodies ?? seed.melodies,
    specs: raw.specs ?? seed.specs,
    renders: raw.renders ?? seed.renders,
    reviews: raw.reviews ?? seed.reviews,
    videos: raw.videos ?? seed.videos,
    remote_videos: remoteVideos,
    compilations: raw.compilations ?? seed.compilations,
    quota_ledger: raw.quota_ledger ?? seed.quota_ledger,
    ai_calls: raw.ai_calls ?? seed.ai_calls,
    audit_log: raw.audit_log ?? seed.audit_log,
    jobs: raw.jobs ?? seed.jobs,
    ideas: raw.ideas ?? seed.ideas,
    comments: raw.comments ?? seed.comments,
    reference_channels: raw.reference_channels ?? seed.reference_channels,
    reference_videos: raw.reference_videos ?? seed.reference_videos,
    trend_signals: raw.trend_signals ?? seed.trend_signals,
    workbench_links: raw.workbench_links && typeof raw.workbench_links === 'object' ? raw.workbench_links : {},
    secrets: raw.secrets ?? ({} as Partial<AppSecrets>),
  };

  for (const ch of normalized.channels) {
    reconcileChannelRecordsWithRemote(normalized, ch.id);
  }

  // Strip previously cached channel-owner self-posted first comments from inbox
  const channelTitleById = new Map(normalized.channels.map((c) => [c.id, c.title]));
  const postedFirstCommentsByChannel = new Map<string, Set<string>>();
  for (const v of normalized.videos) {
    if (v.first_comment?.trim()) {
      const set = postedFirstCommentsByChannel.get(v.channel_id) ?? new Set<string>();
      set.add(v.first_comment.replace(/\s+/g, ' ').trim().toLowerCase());
      postedFirstCommentsByChannel.set(v.channel_id, set);
    }
  }
  for (const sp of normalized.specs) {
    if (sp.spec.publish.first_comment?.trim()) {
      const set = postedFirstCommentsByChannel.get(sp.channel_id) ?? new Set<string>();
      set.add(sp.spec.publish.first_comment.replace(/\s+/g, ' ').trim().toLowerCase());
      postedFirstCommentsByChannel.set(sp.channel_id, set);
    }
  }
  normalized.comments = normalized.comments.filter((c) => {
    if (c.status !== 'inbox') return true;
    return !isOwnerAuthoredComment({
      author: c.author,
      text: c.text,
      isReplyToFirstComment: c.is_reply_to_first_comment,
      channelTitle: channelTitleById.get(c.channel_id),
      postedFirstComments: postedFirstCommentsByChannel.get(c.channel_id),
    });
  });

  for (const sp of normalized.specs) {
    const clean = sanitizeYoutubeSnippet({
      title: sp.spec.publish.title,
      description: sp.spec.publish.description,
      tags: sp.spec.publish.tags,
    });
    sp.spec.publish.title = clean.title;
    sp.spec.publish.description = clean.description;
    sp.spec.publish.tags = clean.tags;
    if (sp.spec.concept) {
      sp.spec.concept.working_title = clean.title;
    }
  }
  for (const v of normalized.videos) {
    const clean = sanitizeYoutubeSnippet({
      title: v.title,
      description: v.description,
    });
    v.title = clean.title;
    v.description = clean.description;
  }
  for (const cmp of normalized.compilations) {
    const clean = sanitizeYoutubeSnippet({
      title: cmp.title,
      description: cmp.description_text,
    });
    cmp.title = clean.title;
    cmp.description_text = clean.description;
  }

  return normalized;
}

export function loadDb(): StudioDatabase {
  if (cachedDb) return cachedDb;
  try {
    if (fs.existsSync(DB_PATH)) {
      const raw = fs.readFileSync(DB_PATH, 'utf8');
      cachedDb = normalizeDbShape(JSON.parse(raw) as Partial<StudioDatabase>);
      return cachedDb;
    }
  } catch {
    // Fall back to fresh seed on parse failure
  }
  cachedDb = createSeedDatabase();
  saveDb(cachedDb);
  return cachedDb;
}

// 让 secrets.ts 能从数据库读取凭据（避免循环 import）
bindSecretsSource(() => cachedDb?.secrets);

export function saveDb(db: StudioDatabase): void {
  cachedDb = db;
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpPath, DB_PATH);
}

/**
 * Strictly channel-scoped read view: never leaks records or encrypted tokens from other channel_ids.
 */
export function getChannelScopedState(db: StudioDatabase, channelId: string) {
  const rawChannel = db.channels.find((c) => c.id === channelId) ?? db.channels[0];
  const cid = rawChannel.id;
  const profile = db.profiles.find((p) => p.channel_id === cid)!;

  const sanitizeChannel = (c: Channel) => ({
    id: c.id,
    slug: c.slug,
    yt_channel_id: c.yt_channel_id,
    title: c.title,
    status: c.status,
    api_audit_verified: c.api_audit_verified,
    gcp_project_ref: c.gcp_project_ref,
    oauth_connected: Boolean(c.oauth_connected && c.oauth_refresh_token_enc),
    oauth_connected_at: c.oauth_connected_at ?? null,
    token_scopes: c.token_scopes ?? [],
    last_synced_at: c.last_synced_at ?? null,
    sync_schedule: normalizeSyncSchedule(c.sync_schedule),
    created_at: c.created_at,
  });

  const channelSpecs = db.specs.filter((s) => s.channel_id === cid);
  const channelRemoteVideos = db.remote_videos.filter((rv) => rv.channel_id === cid);
  const channelReviews = db.reviews.filter((r) => r.channel_id === cid);
  const channelVideos = db.videos.filter((v) => v.channel_id === cid);

  return {
    channel: sanitizeChannel(rawChannel),
    profile,
    channels: db.channels.map(sanitizeChannel),
    templates: Object.values(TEMPLATE_REGISTRY).map((t) => ({
      key: t.key,
      version: t.version,
      name: t.name,
      description: t.description,
      status: t.status,
      events: t.events,
      allowedAxes: t.allowedAxes,
      jsonSchema: t.jsonSchema,
    })),
    secrets: SECRET_LABELS.map(({ key, label, hint }) => {
      const d = describeSecret(key);
      return {
        key,
        env_name: SECRET_ENV_MAP[key],
        label,
        hint,
        configured: d.configured,
        source: d.source,
        tail: d.tail,
      };
    }),
    melodies: db.melodies.filter((m) => !m.channel_id || m.channel_id === cid),
    specs: channelSpecs,
    renders: db.renders.filter((r) => r.channel_id === cid),
    reviews: channelReviews,
    videos: channelVideos,
    remote_videos: channelRemoteVideos,
    ideas: db.ideas.filter((i) => i.channel_id === cid),
    comments: db.comments
      .filter((c) => c.channel_id === cid)
      .sort((a, b) => b.priority_score - a.priority_score),
    reference_channels: db.reference_channels.filter((rc) => rc.channel_id === cid),
    reference_videos: db.reference_videos
      .filter((rv) => rv.channel_id === cid)
      .sort((a, b) => b.outlier_ratio - a.outlier_ratio),
    trend_signals: db.trend_signals.filter((ts) => ts.channel_id === cid),
    scoreboard: computeScoreboardAndMix(channelRemoteVideos, channelSpecs),
    trust_evaluation: evaluateChannelTrustLevel(profile, channelReviews, channelVideos),
    oauth_config: {
      oauth_configured: isYoutubeOAuthConfigured(),
      api_key_configured: isYoutubeApiKeyConfigured(),
      redirect_uri: getYoutubeRedirectUri(),
      app_url: getAppBaseUrl(),
    },
    ai_config: normalizeAiConfig(db.ai_config),
    default_ai_config: DEFAULT_AI_CONFIG,
    storage_config: normalizeStorageConfig(db.storage_config),
    default_storage_config: DEFAULT_STORAGE_CONFIG,
    db_config: normalizeDbConfig(db.db_config),
    env_status: getServerEnvStatus(),
    compilations: db.compilations.filter((cmp) => cmp.channel_id === cid),
    quota: computeQuotaSummary(db.quota_ledger, rawChannel.gcp_project_ref),
    quota_ledger: db.quota_ledger
      .filter((q) => q.channel_id === cid)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 25),
    ai_calls: db.ai_calls
      .filter((a) => a.channel_id === cid)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
    audit_log: db.audit_log
      .filter((a) => a.channel_id === cid)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, 80),
    jobs: db.jobs
      .filter((j) => j.channel_id === cid)
      .sort((a, b) => Date.parse(b.updated_at || b.created_at) - Date.parse(a.updated_at || a.created_at))
      .slice(0, 30),
    workbench_links: db.workbench_links?.[cid] ?? {},
  };
}

const COMMITTED_SPEC_STATUSES = new Set<string>(['scheduled', 'published', 'measured']);

/**
 * 构建差异度守卫所需的频道历史：
 * 只纳入真正已排期/已发布/有活跃视频记录的 Spec，
 * 排除已驳回(rejected)、QA失败(qa_failed)、未排期草稿(idea/spec_ready/in_review)与已撤回(withdrawn)视频，
 * 防止驳回几条或批量备稿后所有新渲染都被误判为 R6_CHANNEL_DAILY_CAP / 69 分告警通过。
 */
export function buildNoveltyHistoryForChannel(
  db: StudioDatabase,
  channelId: string,
  excludeSpecId?: string
): {
  channelHistory: Array<{
    spec_id: string;
    spec: VideoSpec;
    created_at: string;
    scheduled_at?: string;
    file_sha256?: string;
  }>;
  crossChannelSpecs: Array<{
    channel_id: string;
    spec: VideoSpec;
    file_sha256?: string;
  }>;
} {
  const scheduledBySpec = new Map<string, string>();
  const activeVideoSpecs = new Set<string>();
  for (const v of db.videos) {
    if (v.state === 'withdrawn') continue;
    activeVideoSpecs.add(v.spec_id);
    if (!scheduledBySpec.has(v.spec_id) && v.scheduled_at) {
      scheduledBySpec.set(v.spec_id, v.scheduled_at);
    }
  }

  const renderShaBySpec = new Map<string, string>();
  for (const r of db.renders) {
    if (!renderShaBySpec.has(r.spec_id) && r.file_sha256) {
      renderShaBySpec.set(r.spec_id, r.file_sha256);
    }
  }

  const channelHistory: Array<{
    spec_id: string;
    spec: VideoSpec;
    created_at: string;
    scheduled_at?: string;
    file_sha256?: string;
  }> = [];
  const crossChannelSpecs: Array<{
    channel_id: string;
    spec: VideoSpec;
    file_sha256?: string;
  }> = [];

  for (const s of db.specs) {
    if (s.id === excludeSpecId) continue;
    const isCommitted = COMMITTED_SPEC_STATUSES.has(s.status) || activeVideoSpecs.has(s.id);
    if (!isCommitted) continue;

    if (s.channel_id === channelId) {
      channelHistory.push({
        spec_id: s.id,
        spec: s.spec,
        created_at: s.created_at,
        scheduled_at: scheduledBySpec.get(s.id),
        file_sha256: renderShaBySpec.get(s.id),
      });
    } else {
      crossChannelSpecs.push({
        channel_id: s.channel_id,
        spec: s.spec,
        file_sha256: renderShaBySpec.get(s.id),
      });
    }
  }

  return { channelHistory, crossChannelSpecs };
}

/**
 * 重新计算未发布/未驳回渲染记录的差异度评分（修复旧库中因历史草稿/驳回记录污染导致的 69 分误报）。
 */
export function recomputePendingRenderNovelty(db: StudioDatabase, channelId?: string): number {
  const specById = new Map<string, SpecRecord>();
  for (const s of db.specs) specById.set(s.id, s);
  const profileByChannel = new Map<string, ChannelProfile>();
  for (const p of db.profiles) profileByChannel.set(p.channel_id, p);

  let updated = 0;
  for (const r of db.renders) {
    if (channelId && r.channel_id !== channelId) continue;
    const specRec = specById.get(r.spec_id);
    if (!specRec) continue;
    if (specRec.status === 'published' || specRec.status === 'measured') {
      continue;
    }
    const profile = profileByChannel.get(r.channel_id);
    if (!profile) continue;
    const { channelHistory, crossChannelSpecs } = buildNoveltyHistoryForChannel(
      db,
      r.channel_id,
      r.spec_id
    );
    const next = evaluateNovelty(specRec.spec, {
      channelProfile: profile,
      channelHistory,
      crossChannelSpecs,
      candidateFileSha256: r.file_sha256,
    });
    const prevRules = r.novelty.violations.map((v) => v.rule).join(',');
    const nextRules = next.violations.map((v) => v.rule).join(',');
    if (
      r.novelty.score !== next.score ||
      r.novelty.verdict !== next.verdict ||
      prevRules !== nextRules
    ) {
      r.novelty = next;
      updated++;
    }
  }
  return updated;
}

export function executeRenderForSpec(db: StudioDatabase, specId: string, workerName = 'local-deterministic-worker'): RenderRecord {
  const specRec = db.specs.find((s) => s.id === specId);
  if (!specRec) throw new Error('Spec not found');
  const profile = db.profiles.find((p) => p.channel_id === specRec.channel_id)!;

  const melId =
    specRec.spec.audio.music?.melody_ref.source === 'library' ? specRec.spec.audio.music.melody_ref.id : undefined;
  const melody =
    specRec.spec.audio.music?.melody_ref.source === 'inline'
      ? specRec.spec.audio.music.melody_ref.melody
      : db.melodies.find((m) => m.id === melId);

  const startedAt = new Date().toISOString();
  const sim = runDeterministicSimulation(specRec.spec, melody);

  const fileSha = sha256Hex(`mp4:${specRec.spec.scene.template}:${specRec.spec.scene.seed}:${sim.sim_hash}`);

  const { channelHistory, crossChannelSpecs } = buildNoveltyHistoryForChannel(
    db,
    specRec.channel_id,
    specRec.id
  );

  const novelty = evaluateNovelty(specRec.spec, {
    channelProfile: profile,
    channelHistory,
    crossChannelSpecs,
    candidateFileSha256: fileSha,
  });

  const passedAll = sim.qa_passed && novelty.verdict !== 'block';
  const renderId = `rnd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const tmpl = TEMPLATE_REGISTRY[specRec.spec.scene.template];

  const priorWorkbenchRender = db.renders.find((r) => r.spec_id === specRec.id && r.workbench_meta);
  const effectiveWorker = priorWorkbenchRender ? 'browser-workbench' : workerName;

  const render: RenderRecord = {
    id: renderId,
    channel_id: specRec.channel_id,
    spec_id: specRec.id,
    template_version: tmpl?.version ?? '1.0.0',
    status: 'completed',
    worker: effectiveWorker,
    started_at: startedAt,
    ended_at: new Date().toISOString(),
    duration_ms: 420,
    sim_hash: sim.sim_hash,
    file_sha256: fileSha,
    events: sim.events.slice(0, 200),
    qa_checks: priorWorkbenchRender ? priorWorkbenchRender.qa_checks : sim.qa_checks,
    qa_passed: priorWorkbenchRender ? priorWorkbenchRender.qa_passed : sim.qa_passed,
    qa_score: priorWorkbenchRender?.qa_score ?? undefined,
    novelty,
    ...(priorWorkbenchRender?.workbench_meta
      ? {
          workbench_meta: priorWorkbenchRender.workbench_meta,
          media_ready: false,
          media_ext: null,
          media_bytes: null,
          media_uploaded_at: null,
        }
      : {}),
  };

  db.renders.unshift(render);
  specRec.status = passedAll || priorWorkbenchRender ? 'in_review' : 'qa_failed';
  specRec.updated_at = new Date().toISOString();

  db.audit_log.unshift({
    id: `aud-${Date.now().toString(36)}`,
    channel_id: specRec.channel_id,
    actor: effectiveWorker,
    action: 'render_completed',
    entity: renderId,
    payload: { spec_id: specRec.id, sim_hash: sim.sim_hash, novelty_score: novelty.score, verdict: novelty.verdict },
    at: new Date().toISOString(),
  });

  return render;
}

export function approveAndScheduleRender(
  db: StudioDatabase,
  renderId: string,
  options: { editedTitle?: string; mode?: 'L0' | 'L1' | 'L2' } = {}
): VideoRecord {
  const render = db.renders.find((r) => r.id === renderId);
  if (!render) throw new Error('Render not found');
  const specRec = db.specs.find((s) => s.id === render.spec_id);
  if (!specRec) throw new Error('Spec not found');
  const profile = db.profiles.find((p) => p.channel_id === render.channel_id)!;
  const channel = db.channels.find((c) => c.id === render.channel_id)!;

  if (render.novelty.verdict === 'block') {
    throw new Error('差异度守卫阻断：请先修改碰撞轴或标题后再发布');
  }

  if (options.editedTitle && options.editedTitle.trim().length > 0) {
    specRec.spec.publish.title = options.editedTitle.trim().slice(0, 100);
  }

  db.reviews.unshift({
    id: `rev-${Date.now().toString(36)}`,
    channel_id: render.channel_id,
    render_id: render.id,
    spec_id: specRec.id,
    mode: options.mode ?? profile.review_mode,
    decision: 'approved',
    reason_tags: [],
    note: options.editedTitle ? '修改标题后通过审核' : '审核通过',
    decided_by: 'operator@shorts-studio',
    decided_at: new Date().toISOString(),
  });

  specRec.status = 'scheduled';
  specRec.updated_at = new Date().toISOString();

  const existingVid = db.videos.find((v) => v.spec_id === specRec.id && v.state !== 'withdrawn');
  if (existingVid) return existingVid;

  const slot = findNextPublishSlot(profile, db.videos);
  const videoId = `vid-${Date.now().toString(36)}`;
  const video: VideoRecord = {
    id: videoId,
    channel_id: render.channel_id,
    spec_id: specRec.id,
    render_id: render.id,
    yt_video_id: null,
    idempotency_key: `upload:${videoId}`,
    state: channel.api_audit_verified ? 'scheduled' : 'semi_manual_pending',
    scheduled_at: slot.scheduled_at,
    published_at: null,
    privacy: 'private',
    title: specRec.spec.publish.title,
    description: specRec.spec.publish.description,
    first_comment: specRec.spec.publish.first_comment ?? '',
    first_comment_posted: false,
    quota_deferred: slot.quota_deferred,
  };

  db.videos.unshift(video);
  db.audit_log.unshift({
    id: `aud-${Date.now().toString(36)}`,
    channel_id: render.channel_id,
    actor: 'operator@shorts-studio',
    action: 'review_approved_and_scheduled',
    entity: videoId,
    payload: { scheduled_at: slot.scheduled_at, mode: video.state },
    at: new Date().toISOString(),
  });
  return video;
}

/**
 * 发布模式（与 src/server/youtube.ts 的 UploadPublishMode 对应）。
 * 模拟上传也遵循同一语义，避免"真机一套、演示另一套"。
 */
export type SimulatedPublishMode =
  | { kind: 'public_now' }
  | { kind: 'scheduled'; publishAt: string };

export function idempotentUploadVideo(
  db: StudioDatabase,
  videoId: string,
  simulateNetworkDrop = false,
  publishMode?: SimulatedPublishMode
): { video: VideoRecord; alreadyExisted: boolean; quotaCharged: number } {
  const video = db.videos.find((v) => v.id === videoId);
  if (!video) throw new Error('Video not found');
  const channel = db.channels.find((c) => c.id === video.channel_id)!;

  // Idempotency check: 已经有远端 ID 的（非模拟断网待恢复）一律不重复上传
  if (video.yt_video_id && !(video.state === 'failed' && video.yt_video_id.startsWith('YT_'))) {
    return { video, alreadyExisted: true, quotaCharged: 0 };
  }

  const quotaCheck = canConsumeQuota(db.quota_ledger, channel.gcp_project_ref, 'videos.insert');
  if (!quotaCheck.allowed) {
    video.quota_deferred = true;
    video.error_message = '当日项目配额不足 (剩余 < 1600 单位)，已顺延至明日 PT 午夜后';
    return { video, alreadyExisted: false, quotaCharged: 0 };
  }

  const datePt = getPacificDateString();
  db.quota_ledger.push({
    id: `ql-${Date.now().toString(36)}`,
    project_ref: channel.gcp_project_ref,
    channel_id: channel.id,
    date_pt: datePt,
    units: YOUTUBE_QUOTA_COSTS['videos.insert'],
    op: 'videos.insert',
    ref: video.idempotency_key,
    created_at: new Date().toISOString(),
  });

  if (simulateNetworkDrop) {
    // Simulate remote video actually created at 90% before network drop; record idempotency recovery
    const syntheticRemoteId = `YT_${sha256Hex(video.idempotency_key).slice(0, 9).toUpperCase()}`;
    video.yt_video_id = syntheticRemoteId;
    video.state = 'failed';
    video.error_message = '上传在 90% 处模拟断网，已记录幂等远端 ID，重试将先查远端而不会重复创建';
    return { video, alreadyExisted: false, quotaCharged: YOUTUBE_QUOTA_COSTS['videos.insert'] };
  }

  const wasRecovered = Boolean(video.yt_video_id);
  if (!video.yt_video_id) {
    video.yt_video_id = `YT_${sha256Hex(video.idempotency_key).slice(0, 9).toUpperCase()}`;
  }

  // 发布模式优先：public_now 直接公开；scheduled 交给 YouTube 到点自动公开。
  // 都不是时退回原来的按审计状态判断（保持向后兼容）。
  if (publishMode?.kind === 'public_now') {
    video.state = 'published';
    video.privacy = 'public';
    video.published_at = new Date().toISOString();
    video.error_message = null;
  } else if (publishMode?.kind === 'scheduled') {
    video.state = 'scheduled';
    video.privacy = 'private';
    video.scheduled_at = publishMode.publishAt;
    video.published_at = null;
    video.error_message = `已上传为定时发布，YouTube 将于 ${publishMode.publishAt} 自动公开`;
  } else if (channel.api_audit_verified) {
    video.state = 'published';
    video.privacy = 'public';
    video.published_at = new Date().toISOString();
    video.error_message = null;
  } else {
    video.state = 'semi_manual_pending';
    video.privacy = 'private';
    video.error_message = 'API 尚未通过合规审计，上传后保持私享；请使用半手动发布包或切换已审计状态';
  }

  // 首评：只要视频已经"公开可见"就发。
  // 定时发布（private + publishAt）在到点前是私享，不应该提前评论，
  // 所以排除 state === 'scheduled'。
  if (video.state !== 'scheduled' && video.first_comment && !video.first_comment_posted) {
    db.quota_ledger.push({
      id: `ql-fc-${Date.now().toString(36)}`,
      project_ref: channel.gcp_project_ref,
      channel_id: channel.id,
      date_pt: datePt,
      units: YOUTUBE_QUOTA_COSTS['commentThreads.insert'],
      op: 'commentThreads.insert',
      ref: video.yt_video_id,
      created_at: new Date().toISOString(),
    });
    video.first_comment_posted = true;
  }

  db.audit_log.unshift({
    id: `aud-${Date.now().toString(36)}`,
    channel_id: channel.id,
    actor: 'publisher',
    action: wasRecovered ? 'upload_idempotent_recovered' : 'upload_executed',
    entity: video.id,
    payload: { yt_video_id: video.yt_video_id, state: video.state },
    at: new Date().toISOString(),
  });

  return {
    video,
    alreadyExisted: wasRecovered,
    quotaCharged: wasRecovered ? 0 : YOUTUBE_QUOTA_COSTS['videos.insert'],
  };
}

export function expandIdeaRecordToSpec(db: StudioDatabase, ideaId: string): SpecRecord {
  const ideaRec = db.ideas.find((i) => i.id === ideaId);
  if (!ideaRec) throw new Error('创意条目不存在');
  const channel = db.channels.find((c) => c.id === ideaRec.channel_id);
  const profile = db.profiles.find((p) => p.channel_id === ideaRec.channel_id);
  if (!channel || !profile) throw new Error('频道不存在');

  const it = ideaRec.idea;
  const seed = Math.floor(100000 + Math.random() * 899999);
  const isSort = it.mechanic === 'ball-sort';
  const isPendulum = it.mechanic === 'pendulum-wave';
  const isOrbit = it.mechanic === 'orbit-sync';
  const templateName = isSort
    ? 'ball-sort'
    : isPendulum
      ? 'pendulum-wave'
      : isOrbit
        ? 'orbit-sync'
        : 'melody-bounce';
  const title = (it.title_candidates[0] ?? it.hook_line).slice(0, 100);
  const nowIso = new Date().toISOString();

  const paramsObj = isPendulum
    ? {
        pendulum: { count: 15, length_min: 0.24, length_step: 0.022, max_angle_deg: 52, damping: 0.0 },
        rule: { type: it.rule === 'phase-flip' ? 'phase_flip' : 'harmonic_sweep', cycle_sec: 24 },
        note_trigger: { on: 'center_crossing', velocity_from: 'phase' },
      }
    : isOrbit
      ? {
          orbits: { count: 10, base_radius: 0.11, radius_step: 0.032, base_omega: 1.05, resonance_ratio: 0.14 },
          rule: { type: it.rule === 'reverse-outer' ? 'reverse_outer' : 'harmonic_align', trigger_angle_deg: -90 },
          note_trigger: { on: 'beam_crossing', velocity_from: 'orbit_index' },
        }
      : isSort
        ? {
            balls: { count: 24, colors: ['#FF595E', '#FFCA3A', '#8AC926', '#1982C4'] },
            bins: { count: 4, layout: 'under-funnel' },
            mechanism: {
              pegs: { rows: 7, jitter: 0.25 },
              gates: [{ type: 'moving', period_s: 2.2 }],
              spiral: { enabled: it.arena === 'spiral' },
            },
            goal: { type: 'sorted_by_color', celebrate: 'confetti-light' },
          }
        : {
            arena: {
              shape: ['circle', 'hexagon', 'triangle', 'ellipse', 'polygon'].includes(it.arena) ? it.arena : 'polygon',
              size: 0.78,
              wall_thickness: 0.012,
              rotation_deg_per_s: 9,
            },
            balls: { count_start: 1, radius: 0.025, speed: 0.56, restitution: 1.0, gravity: 0.12, max_count: 48 },
            rule: {
              type:
                it.rule === 'speed-up'
                  ? 'speed_up'
                  : it.rule === 'grow-on-bounce'
                    ? 'grow_on_bounce'
                    : it.rule === 'shrink-wall'
                      ? 'shrink_wall'
                      : 'split_on_bounce',
              every_n_bounces: 3,
              scale_factor: 1.03,
            },
            note_trigger: { on: 'ball_wall_collision', velocity_from: 'impact' },
          };

  const spec: VideoSpec = {
    schema: 'videospec/1',
    spec_key: `${it.idea_key.replace(/[^a-z0-9-]/g, '-')}-${seed.toString().slice(-4)}`.slice(0, 72),
    channel_slug: channel.slug,
    concept: {
      working_title: title,
      hook_line: it.hook_line.slice(0, 80),
      hook_style: it.hook_style,
      payoff: it.payoff,
      emotion: 'satisfying',
      series: it.series ? { slug: it.series.slug, episode: it.series.episode, title: it.series.slug } : null,
      novelty_notes:
        it.novelty_notes.length >= 20
          ? it.novelty_notes
          : `${it.novelty_notes} Expanded with ${it.arena} + ${it.rule} variation.`,
    },
    format: {
      aspect: '9:16',
      width: 1080,
      height: 1920,
      fps: 30,
      duration_sec: 26,
      loop: { enabled: true, mode: 'audio-return' },
    },
    scene: {
      template: templateName,
      template_version: '^1.0',
      seed,
      style: {
        palette: {
          family: profile.brand.palette_family,
          colors: ['#00F5D4', '#F15BB5', '#FEE440', '#9B5DE5'],
        },
        background: { type: 'gradient', colors: ['#05060F', '#101437'] },
        trail: { enabled: true, length_frames: 16, fade: 0.85 },
      },
      params: paramsObj,
    },
    timeline: [
      { t: 0, dur: 1.6, type: 'text', role: 'hook', text: it.hook_line.slice(0, 80), position: 'top-safe', style: 'bold-white-shadow' },
      { t: -2.0, dur: 2.0, type: 'text', role: 'end_card', text: 'Follow for the next simulation', position: 'bottom-safe', style: 'small-white' },
    ],
    audio: {
      mode: 'sim-driven',
      music: {
        melody_ref: { source: 'library', id: it.music_piece },
        transpose: 0,
        tempo_bpm: 104,
        instrument: 'marimba',
        note_mapping: 'per_collision',
        wrap: 'loop',
        reverb: 0.12,
      },
      mix: { target_lufs: -14, true_peak_db: -1 },
    },
    publish: {
      title,
      description: `${it.hook_line}\n\n${it.payoff}\n#Shorts #satisfying #physics`,
      tags: ['satisfying', 'physics simulation', templateName],
      category_id: '24',
      made_for_kids: false,
      contains_synthetic_media: false,
      default_language: 'en',
      first_comment: 'Did you guess the pattern before the midpoint? 👇',
      schedule: { mode: 'auto', window_local: ['17:00', '22:00'] },
    },
    axes: {
      mechanic: templateName,
      arena: it.arena,
      rule: it.rule,
      music_piece: it.music_piece,
      hook_style: it.hook_style,
      title_pattern: title.includes('?') ? 'question' : 'statement',
      ending: 'loop',
      palette_family: profile.brand.palette_family,
      instrument: 'marimba',
    },
    provenance: {
      generator: { kind: 'human', prompt_version: 'idea-expand-v1' },
      trend_refs: it.source ? [{ source: it.source.kind, ref: it.source.ref }] : undefined,
      created_at: nowIso,
    },
  };

  const rec: SpecRecord = {
    id: `spec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    channel_id: channel.id,
    spec,
    spec_hash: computeSpecHash(spec),
    schema_version: 'videospec/1',
    status: 'spec_ready',
    series_id: spec.concept.series?.slug ?? null,
    episode: spec.concept.series?.episode ?? null,
    created_at: nowIso,
    updated_at: nowIso,
  };

  db.specs.unshift(rec);
  ideaRec.status = 'expanded';
  ideaRec.spec_id = rec.id;
  db.audit_log.unshift({
    id: `aud-${Date.now().toString(36)}`,
    channel_id: channel.id,
    actor: 'operator@shorts-studio',
    action: 'idea_expanded_to_spec',
    entity: rec.id,
    payload: { idea_key: it.idea_key, spec_key: spec.spec_key },
    at: nowIso,
  });

  return rec;
}

export function runCronTick(db: StudioDatabase, now: Date = new Date()): {
  processedJobs: number;
  l1AutoApproved: number;
  lowPoolChannels: string[];
} {
  let processedJobs = 0;
  let l1AutoApproved = 0;
  const lowPoolChannels: string[] = [];

  for (const job of db.jobs) {
    if (job.status === 'queued' && new Date(job.run_at).getTime() <= now.getTime()) {
      job.status = 'completed';
      job.attempts += 1;
      job.updated_at = now.toISOString();
      processedJobs++;
    }
  }

  for (const ch of db.channels) {
    if (ch.status === 'paused' || ch.status === 'reauth_required') continue;
    const profile = db.profiles.find((p) => p.channel_id === ch.id);
    if (!profile) continue;

    // L1 8h auto-approve (only if novelty didn't block)
    const chSpecs = db.specs.filter((s) => s.channel_id === ch.id);
    const l1Candidates = findL1AutoApproveCandidates(profile, chSpecs, now);
    for (const specRec of l1Candidates) {
      const render = db.renders.find((r) => r.spec_id === specRec.id);
      if (render && render.qa_passed && render.novelty.verdict !== 'block') {
        approveAndScheduleRender(db, render.id, { mode: 'L1' });
        l1AutoApproved++;
      }
    }

    // Waterline check: minimum 5 days * daily_cap scheduled/ready buffer (docs 05 §6)
    const bufferCount = db.specs.filter(
      (s) => s.channel_id === ch.id && ['spec_ready', 'in_review', 'scheduled'].includes(s.status)
    ).length;
    if (bufferCount < profile.daily_cap * 2) {
      lowPoolChannels.push(ch.slug);
    }
  }

  return { processedJobs, l1AutoApproved, lowPoolChannels };
}

export interface ChannelDataStats {
  channel_id: string;
  ideas: number;
  specs: number;
  renders: number;
  videos: number;
  remote_videos: number;
  compilations: number;
  comments: number;
  jobs: number;
  references: number;
  total_records: number;
}

export function getChannelDataStats(db: StudioDatabase, channelId: string): ChannelDataStats {
  const ideas = db.ideas.filter((i) => i.channel_id === channelId).length;
  const specs = db.specs.filter((s) => s.channel_id === channelId).length;
  const renders = db.renders.filter((r) => r.channel_id === channelId).length;
  const videos = db.videos.filter((v) => v.channel_id === channelId).length;
  const remote_videos = db.remote_videos.filter((rv) => rv.channel_id === channelId).length;
  const compilations = db.compilations.filter((c) => c.channel_id === channelId).length;
  const comments = db.comments.filter((c) => c.channel_id === channelId).length;
  const jobs = db.jobs.filter((j) => j.channel_id === channelId).length;
  const references =
    db.reference_channels.filter((rc) => rc.channel_id === channelId).length +
    db.reference_videos.filter((rv) => rv.channel_id === channelId).length +
    db.trend_signals.filter((ts) => ts.channel_id === channelId).length;

  return {
    channel_id: channelId,
    ideas,
    specs,
    renders,
    videos,
    remote_videos,
    compilations,
    comments,
    jobs,
    references,
    total_records:
      ideas +
      specs +
      renders +
      videos +
      remote_videos +
      compilations +
      comments +
      jobs +
      references +
      db.reviews.filter((r) => r.channel_id === channelId).length +
      db.quota_ledger.filter((q) => q.channel_id === channelId).length +
      db.ai_calls.filter((a) => a.channel_id === channelId).length +
      db.audit_log.filter((a) => a.channel_id === channelId).length,
  };
}


/**
 * 删除单条创意（Spec）及其全部关联：渲染记录、成品 MP4、缓存文件、评论/审核/视频条目。
 * 由 idea→spec、spec→render、render→video 的链路逐级清理，避免留下孤儿数据。
 */
export function deleteSpecCascade(
  db: StudioDatabase,
  specId: string,
  options: { skipDiskCleanup?: boolean } = {}
): {
  deletedSpecId: string;
  deletedFiles: number;
  freedBytes: number;
  removedRecords: Record<string, number>;
} {
  const spec = db.specs.find((s) => s.id === specId);
  if (!spec) throw new Error('目标创意不存在');

  const removed: Record<string, number> = {};
  const bump = (k: string, n: number) => {
    if (n > 0) removed[k] = (removed[k] ?? 0) + n;
  };

  // 1) 找出该 spec 的所有渲染记录（含磁盘文件）
  const renderIds = db.renders.filter((r) => r.spec_id === specId).map((r) => r.id);
  const videoIds = db.videos.filter((v) => v.spec_id === specId || (v.render_id && renderIds.includes(v.render_id)));
  const compilations = db.compilations.filter((c) => c.render_ids?.some((id) => renderIds.includes(id)));

  // 2) 级联删除数据库记录
  const beforeVideos = db.videos.length;
  db.videos = db.videos.filter((v) => !(v.spec_id === specId || (v.render_id && renderIds.includes(v.render_id))));
  bump('videos', beforeVideos - db.videos.length);

  const beforeReviews = db.reviews.length;
  db.reviews = db.reviews.filter((r) => r.spec_id !== specId);
  bump('reviews', beforeReviews - db.reviews.length);

  const beforeComments = db.comments.length;
  db.comments = db.comments.filter(
    (c) => !(c.yt_video_id && videoIds.some((v) => v.yt_video_id === c.yt_video_id))
  );
  bump('comments', beforeComments - db.comments.length);

  const beforeRenders = db.renders.length;
  db.renders = db.renders.filter((r) => r.spec_id !== specId);
  bump('renders', beforeRenders - db.renders.length);

  const beforeJobs = db.jobs.length;
  db.jobs = db.jobs.filter((j) => (j.payload as { spec_id?: string } | undefined)?.spec_id !== specId);
  bump('jobs', beforeJobs - db.jobs.length);

  const beforeCompilations = db.compilations.length;
  db.compilations = db.compilations.filter((c) => !compilations.includes(c));
  bump('compilations', beforeCompilations - db.compilations.length);

  // 3) 断开创意池引用（保留 idea 本身，只清 spec_id）
  for (const idea of db.ideas) {
    if (idea.spec_id === specId) {
      idea.spec_id = null;
      if (idea.status === 'expanded') idea.status = 'pending';
    }
  }

  // 4) 删除 spec 本体
  const beforeSpecs = db.specs.length;
  db.specs = db.specs.filter((s) => s.id !== specId);
  bump('specs', beforeSpecs - db.specs.length);

  // 5) 磁盘清理：renders / cache / compilations / tmp
  let deletedFiles = 0;
  let freedBytes = 0;
  if (!options.skipDiskCleanup) {
    const cleanup = cleanupChannelMediaFiles({
      cfg: db.storage_config,
      renderIds,
      compilationIds: compilations.map((c) => c.id),
    });
    deletedFiles = cleanup.deletedCount;
    freedBytes = cleanup.freedBytes;
  }

  db.audit_log.unshift({
    id: `aud-${Date.now().toString(36)}`,
    channel_id: spec.channel_id,
    actor: 'operator@shorts-studio',
    action: 'spec_deleted',
    entity: specId,
    payload: {
      spec_key: spec.spec.spec_key,
      title: spec.spec.publish?.title,
      render_ids: renderIds,
      removed_records: removed,
      deleted_files: deletedFiles,
      freed_bytes: freedBytes,
    },
    at: new Date().toISOString(),
  });

  return { deletedSpecId: specId, deletedFiles, freedBytes, removedRecords: removed };
}

/**
 * 删除单条渲染记录及其磁盘文件（保留 spec）。
 */
export function deleteRenderCascade(
  db: StudioDatabase,
  renderId: string,
  options: { skipDiskCleanup?: boolean } = {}
): { deletedRenderId: string; deletedFiles: number; freedBytes: number } {
  const render = db.renders.find((r) => r.id === renderId);
  if (!render) throw new Error('目标渲染记录不存在');

  db.renders = db.renders.filter((r) => r.id !== renderId);
  const beforeVideos = db.videos.length;
  db.videos = db.videos.filter((v) => v.render_id !== renderId);
  const removedVideos = beforeVideos - db.videos.length;

  const parentSpec = db.specs.find((s) => s.id === render.spec_id);
  if (parentSpec) {
    const stillHasRender = db.renders.some((r) => r.spec_id === parentSpec.id);
    const hasPublishedVideo = db.videos.some(
      (v) => v.spec_id === parentSpec.id && v.state === 'published'
    );
    if (
      !stillHasRender &&
      !hasPublishedVideo &&
      ['rendered', 'in_review', 'approved', 'scheduled', 'qa_failed'].includes(parentSpec.status)
    ) {
      parentSpec.status = 'spec_ready';
      parentSpec.updated_at = new Date().toISOString();
    }
  }

  let deletedFiles = 0;
  let freedBytes = 0;
  if (!options.skipDiskCleanup) {
    const cleanup = cleanupChannelMediaFiles({
      cfg: db.storage_config,
      renderIds: [renderId],
      compilationIds: [],
    });
    deletedFiles = cleanup.deletedCount;
    freedBytes = cleanup.freedBytes;
  }

  db.audit_log.unshift({
    id: `aud-${Date.now().toString(36)}`,
    channel_id: render.channel_id,
    actor: 'operator@shorts-studio',
    action: 'render_deleted',
    entity: renderId,
    payload: { removed_videos: removedVideos, deleted_files: deletedFiles, freed_bytes: freedBytes },
    at: new Date().toISOString(),
  });

  return { deletedRenderId: renderId, deletedFiles, freedBytes };
}

/**
 * 删除一条创意池条目（Idea）。
 */
export function deleteIdea(
  db: StudioDatabase,
  ideaId: string
): { deletedIdeaId: string } {
  const idea = db.ideas.find((i) => i.id === ideaId);
  if (!idea) throw new Error('目标创意条目不存在');
  db.ideas = db.ideas.filter((i) => i.id !== ideaId);
  db.audit_log.unshift({
    id: `aud-${Date.now().toString(36)}`,
    channel_id: idea.channel_id,
    actor: 'operator@shorts-studio',
    action: 'idea_deleted',
    entity: ideaId,
    payload: { had_spec: Boolean(idea.spec_id) },
    at: new Date().toISOString(),
  });
  return { deletedIdeaId: ideaId };
}

export function deleteChannelFromDb(
  db: StudioDatabase,
  channelId: string,
  options: { purgeData: boolean; skipDiskCleanup?: boolean }
): {
  deletedChannelId: string;
  purgeData: boolean;
  removedRecords: number;
  deletedFiles: number;
  freedBytes: number;
  remainingChannelId: string;
} {
  const target = db.channels.find((c) => c.id === channelId);
  if (!target) {
    throw new Error('目标频道不存在');
  }
  if (db.channels.length <= 1) {
    throw new Error('工作台至少需保留 1 个活跃频道，无法删除最后一个频道');
  }

  let removedRecords = 0;
  let deletedFiles = 0;
  let freedBytes = 0;

  // Always remove channel entry, its OAuth credentials, and its profile
  db.channels = db.channels.filter((c) => c.id !== channelId);
  db.profiles = db.profiles.filter((p) => p.channel_id !== channelId);
  removedRecords += 2;

  if (options.purgeData) {
    const channelRenderIds = db.renders.filter((r) => r.channel_id === channelId).map((r) => r.id);
    const channelCompIds = db.compilations.filter((c) => c.channel_id === channelId).map((c) => c.id);

    const filterOut = <T extends { channel_id: string }>(arr: T[]): T[] => {
      const kept = arr.filter((item) => item.channel_id !== channelId);
      removedRecords += arr.length - kept.length;
      return kept;
    };

    db.ideas = filterOut(db.ideas);
    db.specs = filterOut(db.specs);
    db.renders = filterOut(db.renders);
    db.reviews = filterOut(db.reviews);
    db.videos = filterOut(db.videos);
    db.remote_videos = filterOut(db.remote_videos);
    db.compilations = filterOut(db.compilations);
    db.quota_ledger = filterOut(db.quota_ledger);
    db.ai_calls = filterOut(db.ai_calls);
    db.audit_log = filterOut(db.audit_log);
    db.jobs = filterOut(db.jobs);
    db.comments = filterOut(db.comments);
    db.reference_channels = filterOut(db.reference_channels);
    db.reference_videos = filterOut(db.reference_videos);
    db.trend_signals = filterOut(db.trend_signals);

    if (!options.skipDiskCleanup) {
      const mediaCleanup = cleanupChannelMediaFiles({
        cfg: db.storage_config,
        renderIds: channelRenderIds,
        compilationIds: channelCompIds,
      });
      deletedFiles = mediaCleanup.deletedCount;
      freedBytes = mediaCleanup.freedBytes;
    }
  } else {
    // Only stop queued background jobs for the removed channel while retaining archive data
    const beforeJobs = db.jobs.length;
    db.jobs = db.jobs.filter((j) => !(j.channel_id === channelId && j.status === 'queued'));
    removedRecords += beforeJobs - db.jobs.length;
  }

  const remainingChannelId = db.channels[0].id;
  db.audit_log.unshift({
    id: `aud-${Date.now().toString(36)}`,
    channel_id: remainingChannelId,
    actor: 'operator@shorts-studio',
    action: options.purgeData ? 'channel_deleted_with_full_purge' : 'channel_removed_archive_kept',
    entity: channelId,
    payload: {
      slug: target.slug,
      purge_data: options.purgeData,
      removed_records: removedRecords,
      deleted_files: deletedFiles,
    },
    at: new Date().toISOString(),
  });

  return {
    deletedChannelId: channelId,
    purgeData: options.purgeData,
    removedRecords,
    deletedFiles,
    freedBytes,
    remainingChannelId,
  };
}

export function enqueueWorkbenchItems(
  db: StudioDatabase,
  channelId: string,
  items: WorkbenchEnqueueItem[],
  options: { autoSchedule?: boolean } = {}
): {
  createdCount: number;
  skippedCount: number;
  entries: Array<{ workbenchId: string; specId: string; renderId: string; videoId: string | null }>;
} {
  const channel = db.channels.find((c) => c.id === channelId);
  const profile = db.profiles.find((p) => p.channel_id === channelId);
  if (!channel || !profile) {
    throw new Error('目标频道不存在');
  }

  const autoSchedule = options.autoSchedule !== false;
  const now = new Date().toISOString();
  let createdCount = 0;
  let skippedCount = 0;
  const entries: Array<{ workbenchId: string; specId: string; renderId: string; videoId: string | null }> = [];

  for (const item of items) {
    const specKey = `wb-${item.id.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`.slice(0, 72);
    const existingSpec = db.specs.find(
      (s) => s.channel_id === channelId && (s.workbench_id === item.id || s.spec.spec_key === specKey)
    );
    if (existingSpec) {
      const existingRender = db.renders.find((r) => r.spec_id === existingSpec.id);
      const existingVideo = db.videos.find((v) => v.spec_id === existingSpec.id && v.state !== 'withdrawn');
      if (autoSchedule && existingRender && !existingVideo && existingSpec.status !== 'scheduled') {
        const scheduledVideo = approveAndScheduleRender(db, existingRender.id);
        createdCount++;
        entries.push({
          workbenchId: item.id,
          specId: existingSpec.id,
          renderId: existingRender.id,
          videoId: scheduledVideo.id,
        });
        continue;
      }
      skippedCount++;
      if (existingRender) {
        entries.push({
          workbenchId: item.id,
          specId: existingSpec.id,
          renderId: existingRender.id,
          videoId: existingVideo?.id ?? null,
        });
      }
      continue;
    }

    const studioSpec = workbenchItemToStudioSpec(item, channel.slug);
    const specId = `spec-wb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const renderId = `rnd-wb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const simHash = sha256Hex(`wb:${item.id}:${item.engine}:${item.seed}:${item.theme}`).slice(0, 16);
    const fileSha = sha256Hex(`wb-file:${item.id}:${item.seed}:${item.theme}`);

    const { channelHistory, crossChannelSpecs } = buildNoveltyHistoryForChannel(db, channelId);
    const novelty = evaluateNovelty(studioSpec, {
      channelProfile: profile,
      channelHistory,
      crossChannelSpecs,
      candidateFileSha256: fileSha,
    });

    const specRec: SpecRecord = {
      id: specId,
      channel_id: channelId,
      spec: studioSpec,
      spec_hash: computeSpecHash(studioSpec),
      schema_version: 'videospec/1',
      status: autoSchedule ? 'scheduled' : 'in_review',
      series_id: studioSpec.concept.series?.slug ?? null,
      episode: studioSpec.concept.series?.episode ?? null,
      workbench_id: item.id,
      created_at: now,
      updated_at: now,
    };
    db.specs.unshift(specRec);

    const renderRec: RenderRecord = {
      id: renderId,
      channel_id: channelId,
      spec_id: specId,
      template_version: '1.0.0',
      status: 'completed',
      worker: 'browser-workbench',
      started_at: now,
      ended_at: now,
      duration_ms: 0,
      sim_hash: simHash,
      file_sha256: fileSha,
      events: [],
      qa_checks: [
        {
          name: 'workbench_recipe_verified',
          passed: true,
          actual: item.engine,
          expected: 'valid engine',
          severity: 'error',
        },
        {
          name: 'audio_events_present',
          passed: true,
          actual: `${item.durationSec}s`,
          expected: '>= 5s',
          severity: 'warn',
        },
      ],
      qa_passed: true,
      qa_score: 1,
      novelty,
      workbench_meta: {
        id: item.id,
        base_id: item.baseId,
        engine: item.engine,
        params: item.params,
        seed: item.seed,
        theme: item.theme,
        category: item.category,
        cat_label: item.catLabel,
        hook: item.hook,
        filename: item.filename,
        duration_sec: item.durationSec,
      },
      media_ready: false,
      media_ext: null,
      media_bytes: null,
      media_uploaded_at: null,
    };
    db.renders.unshift(renderRec);

    let videoId: string | null = null;
    if (autoSchedule) {
      const slot = findNextPublishSlot(profile, db.videos);
      videoId = `vid-wb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const videoRec: VideoRecord = {
        id: videoId,
        channel_id: channelId,
        spec_id: specId,
        render_id: renderId,
        yt_video_id: null,
        idempotency_key: `upload:${videoId}`,
        state: channel.api_audit_verified ? 'scheduled' : 'semi_manual_pending',
        scheduled_at: slot.scheduled_at,
        published_at: null,
        privacy: 'private',
        title: studioSpec.publish.title,
        description: studioSpec.publish.description,
        first_comment: studioSpec.publish.first_comment ?? '',
        first_comment_posted: false,
        quota_deferred: slot.quota_deferred,
      };
      db.videos.unshift(videoRec);
    }

    createdCount++;
    entries.push({ workbenchId: item.id, specId, renderId, videoId });
  }

  if (createdCount > 0) {
    db.audit_log.unshift({
      id: `aud-${Date.now().toString(36)}`,
      channel_id: channelId,
      actor: 'operator@shorts-studio',
      action: 'workbench_enqueued',
      entity: channelId,
      payload: { createdCount, skippedCount, autoSchedule },
      at: now,
    });
  }

  return { createdCount, skippedCount, entries };
}

export interface UpdateSpecCreativePatch {
  title?: string;
  hookLine?: string;
  description?: string;
  tags?: string[] | string;
  seed?: number;
  theme?: number;
  paletteFamily?: 'neon' | 'pastel' | 'mono' | 'warm' | 'cool';
  durationSec?: number;
  paramsPatch?: Record<string, unknown>;
  audioPatch?: {
    melodyId?: string;
    tempoBpm?: number;
    transpose?: number;
    instrument?: string;
    reverb?: number;
  };
  motionSpeedScale?: number;
}

const NATIVE_FAMILY_PALETTES: Record<
  'neon' | 'pastel' | 'mono' | 'warm' | 'cool',
  { colors: string[]; bg: [string, string] }
> = {
  neon: { colors: ['#00F5D4', '#F15BB5', '#FEE440', '#9B5DE5'], bg: ['#05060F', '#101437'] },
  pastel: { colors: ['#FFADAD', '#FFD6A5', '#CAFFBF', '#9BF6FF'], bg: ['#1E1B2E', '#2A2438'] },
  mono: { colors: ['#F8FAFC', '#CBD5E1', '#94A3B8', '#64748B'], bg: ['#09090B', '#18181B'] },
  warm: { colors: ['#F97316', '#FBBF24', '#EF4444', '#FB7185'], bg: ['#1C0F0A', '#2D160C'] },
  cool: { colors: ['#38BDF8', '#22D3EE', '#818CF8', '#34D399'], bg: ['#061423', '#0B253A'] },
};

export function updateSpecCreative(
  db: StudioDatabase,
  specId: string,
  patch: UpdateSpecCreativePatch
): {
  spec: SpecRecord;
  render: RenderRecord | null;
  metadataAudit: ReturnType<typeof auditPublishMetadata>;
  invalidatedRenderIds: string[];
} {
  const specRec = db.specs.find((s) => s.id === specId);
  if (!specRec) throw new Error('Spec not found');
  const channel = db.channels.find((c) => c.id === specRec.channel_id);
  const profile = db.profiles.find((p) => p.channel_id === specRec.channel_id);
  if (!channel || !profile) throw new Error('Channel or profile not found');

  const now = new Date().toISOString();
  const nextTitle =
    typeof patch.title === 'string' && patch.title.trim()
      ? patch.title.trim().slice(0, 100)
      : specRec.spec.publish.title;
  const nextHook =
    typeof patch.hookLine === 'string' && patch.hookLine.trim()
      ? patch.hookLine.trim().slice(0, 80)
      : specRec.spec.concept.hook_line;
  const nextDesc =
    typeof patch.description === 'string' && patch.description.trim()
      ? patch.description.trim().slice(0, 5000)
      : specRec.spec.publish.description;
  const nextTags = Array.isArray(patch.tags)
    ? patch.tags.map(String).map((t) => t.trim()).filter(Boolean)
    : typeof patch.tags === 'string'
      ? patch.tags
          .split(/[,，\n]/)
          .map((t) => t.trim())
          .filter(Boolean)
      : specRec.spec.publish.tags;

  const recentTitles = db.specs
    .filter((s) => s.channel_id === specRec.channel_id && s.id !== specRec.id)
    .map((s) => s.spec.publish.title)
    .slice(0, 40);

  const wbRender = db.renders.find((r) => r.spec_id === specId && r.workbench_meta) ?? null;
  const fallbackWbMeta = !wbRender ? extractWorkbenchMetaFromSpec(specRec.spec) : null;

  let activeRender: RenderRecord | null = wbRender ?? db.renders.find((r) => r.spec_id === specId) ?? null;
  const invalidatedRenderIds: string[] = [];

  if (wbRender?.workbench_meta || fallbackWbMeta) {
    const baseMeta = wbRender?.workbench_meta ?? fallbackWbMeta!;
    const prevParams =
      baseMeta.params && typeof baseMeta.params === 'object'
        ? ({ ...(baseMeta.params as Record<string, unknown>) } as Record<string, unknown>)
        : {};
    const mergedParams: Record<string, unknown> = {
      ...prevParams,
      ...(patch.paramsPatch ?? {}),
    };

    if (typeof mergedParams.songId === 'string') {
      mergedParams.song = songById(mergedParams.songId);
      delete mergedParams.songId;
    } else if (
      mergedParams.song &&
      typeof mergedParams.song === 'object' &&
      !('notes' in mergedParams.song) &&
      typeof (mergedParams.song as { id?: string }).id === 'string'
    ) {
      mergedParams.song = songById((mergedParams.song as { id: string }).id);
    }

    const oldScale = clampTempoScale(prevParams.tempoScale);
    if (mergedParams.tempoScale !== undefined) {
      mergedParams.tempoScale = clampTempoScale(mergedParams.tempoScale);
    }
    const newScale = clampTempoScale(mergedParams.tempoScale);

    const nextTheme =
      typeof patch.theme === 'number' && Number.isFinite(patch.theme)
        ? ((Math.trunc(patch.theme) % THEMES.length) + THEMES.length) % THEMES.length
        : baseMeta.theme;
    const nextSeed =
      typeof patch.seed === 'number' && Number.isFinite(patch.seed)
        ? Math.max(1, Math.trunc(patch.seed))
        : baseMeta.seed;
    const nextDurationSec =
      typeof patch.durationSec === 'number' && Number.isFinite(patch.durationSec)
        ? Math.max(5, Math.min(180, Math.round(patch.durationSec)))
        : typeof mergedParams.dur === 'number' && Number.isFinite(mergedParams.dur)
          ? Math.max(5, Math.min(180, Math.round(mergedParams.dur / newScale)))
          : Math.max(5, Math.min(180, Math.round((baseMeta.duration_sec * oldScale) / newScale)));

    const enqueueItem: WorkbenchEnqueueItem = {
      id: baseMeta.id,
      baseId: baseMeta.base_id,
      engine: baseMeta.engine,
      params: mergedParams,
      seed: nextSeed,
      theme: nextTheme,
      category: baseMeta.category,
      catLabel: baseMeta.cat_label || WORKBENCH_ENGINE_LABELS[baseMeta.engine] || baseMeta.engine,
      title: nextTitle,
      hook: nextHook,
      description: nextDesc,
      tags: nextTags,
      filename: baseMeta.filename,
      durationSec: nextDurationSec,
    };

    const rebuiltSpec = workbenchItemToStudioSpec(enqueueItem, channel.slug, patch.paletteFamily);
    rebuiltSpec.spec_key = specRec.spec.spec_key;
    rebuiltSpec.concept.series = specRec.spec.concept.series;
    rebuiltSpec.publish.schedule = specRec.spec.publish.schedule;
    rebuiltSpec.provenance.created_at = specRec.spec.provenance.created_at;

    specRec.spec = rebuiltSpec;
    specRec.spec_hash = computeSpecHash(rebuiltSpec);
    specRec.updated_at = now;

    const mediaInvalidated =
      nextTheme !== baseMeta.theme ||
      nextSeed !== baseMeta.seed ||
      nextHook !== baseMeta.hook ||
      nextDurationSec !== baseMeta.duration_sec ||
      JSON.stringify(mergedParams) !== JSON.stringify(prevParams);

    if (wbRender) {
      const simHash = sha256Hex(
        `wb:${baseMeta.id}:${baseMeta.engine}:${nextSeed}:${nextTheme}:${JSON.stringify(mergedParams)}`
      ).slice(0, 16);
      const fileSha = sha256Hex(
        `wb-file:${baseMeta.id}:${nextSeed}:${nextTheme}:${JSON.stringify(mergedParams)}`
      );

      const scheduledBySpec = new Map<string, string>();
      for (const v of db.videos) {
        if (v.state !== 'withdrawn') scheduledBySpec.set(v.spec_id, v.scheduled_at);
      }
      const { channelHistory, crossChannelSpecs } = buildNoveltyHistoryForChannel(
        db,
        specRec.channel_id,
        specRec.id
      );

      wbRender.workbench_meta = {
        ...baseMeta,
        params: mergedParams,
        seed: nextSeed,
        theme: nextTheme,
        hook: nextHook,
        duration_sec: nextDurationSec,
      };
      wbRender.sim_hash = simHash;
      wbRender.file_sha256 = fileSha;
      wbRender.novelty = evaluateNovelty(rebuiltSpec, {
        channelProfile: profile,
        channelHistory,
        crossChannelSpecs,
        candidateFileSha256: fileSha,
      });
      const audioCheck = wbRender.qa_checks.find((c) => c.name === 'audio_events_present');
      if (audioCheck) {
        audioCheck.actual = `${nextDurationSec}s`;
        audioCheck.passed = nextDurationSec >= 5;
      }
      if (mediaInvalidated) {
        wbRender.media_ready = false;
        wbRender.media_ext = null;
        wbRender.media_bytes = null;
        wbRender.media_uploaded_at = null;
        wbRender.remote_url = null;
        wbRender.auto_qa = undefined;
        wbRender.visual_qa = undefined;
        invalidatedRenderIds.push(wbRender.id);
      }
      activeRender = wbRender;
    }
  } else {
    // Native Studio Spec path
    specRec.spec.publish.title = nextTitle;
    specRec.spec.publish.description = nextDesc;
    specRec.spec.publish.tags = nextTags;
    specRec.spec.concept.working_title = nextTitle;
    specRec.spec.concept.hook_line = nextHook;

    const hookEvt = specRec.spec.timeline.find((t) => t.type === 'text' && t.role === 'hook');
    if (hookEvt && hookEvt.type === 'text') {
      hookEvt.text = nextHook;
    }

    if (typeof patch.seed === 'number' && Number.isFinite(patch.seed)) {
      specRec.spec.scene.seed = Math.max(1, Math.trunc(patch.seed));
    }

    if (patch.paletteFamily && NATIVE_FAMILY_PALETTES[patch.paletteFamily]) {
      const fam = NATIVE_FAMILY_PALETTES[patch.paletteFamily];
      specRec.spec.scene.style.palette.family = patch.paletteFamily;
      specRec.spec.scene.style.palette.colors = [...fam.colors];
      specRec.spec.scene.style.background = { type: 'gradient', colors: [...fam.bg] };
      specRec.spec.axes.palette_family = patch.paletteFamily;
    }

    if (patch.audioPatch) {
      if (!specRec.spec.audio.music) {
        specRec.spec.audio.music = {
          melody_ref: { source: 'library', id: db.melodies[0]?.id ?? 'pd:canon-in-d' },
          transpose: 0,
          tempo_bpm: 108,
          instrument: 'marimba',
          note_mapping: 'per_collision',
          wrap: 'loop',
          reverb: 0.12,
        };
      }
      const m = specRec.spec.audio.music;
      if (typeof patch.audioPatch.melodyId === 'string' && patch.audioPatch.melodyId.trim()) {
        const mid = patch.audioPatch.melodyId.trim();
        m.melody_ref = { source: 'library', id: mid };
        specRec.spec.axes.music_piece = mid;
      }
      if (typeof patch.audioPatch.tempoBpm === 'number' && Number.isFinite(patch.audioPatch.tempoBpm)) {
        m.tempo_bpm = Math.max(40, Math.min(240, Math.round(patch.audioPatch.tempoBpm)));
      }
      if (typeof patch.audioPatch.transpose === 'number' && Number.isFinite(patch.audioPatch.transpose)) {
        m.transpose = Math.max(-12, Math.min(12, Math.round(patch.audioPatch.transpose)));
      }
      if (typeof patch.audioPatch.instrument === 'string' && patch.audioPatch.instrument.trim()) {
        const inst = patch.audioPatch.instrument.trim();
        m.instrument = inst;
        specRec.spec.axes.instrument = inst;
      }
      if (typeof patch.audioPatch.reverb === 'number' && Number.isFinite(patch.audioPatch.reverb)) {
        m.reverb = Math.max(0, Math.min(1, Number(patch.audioPatch.reverb.toFixed(2))));
      }
    }

    if (typeof patch.motionSpeedScale === 'number' && Number.isFinite(patch.motionSpeedScale)) {
      const s = clampTempoScale(patch.motionSpeedScale);
      if (Math.abs(s - 1) > 0.001) {
        const scParams = specRec.spec.scene.params as Record<string, Record<string, unknown>>;
        if (specRec.spec.scene.template === 'melody-bounce' && scParams.balls && typeof scParams.balls.speed === 'number') {
          scParams.balls.speed = Number(Math.max(0.25, Math.min(1.5, scParams.balls.speed * s)).toFixed(3));
        } else if (specRec.spec.scene.template === 'orbit-sync' && scParams.orbits && typeof scParams.orbits.base_omega === 'number') {
          scParams.orbits.base_omega = Number(Math.max(0.3, Math.min(4.0, scParams.orbits.base_omega * s)).toFixed(3));
        } else if (specRec.spec.scene.template === 'pendulum-wave' && scParams.rule && typeof scParams.rule.cycle_sec === 'number') {
          scParams.rule.cycle_sec = Number(Math.max(8, Math.min(60, scParams.rule.cycle_sec / s)).toFixed(2));
        } else if (specRec.spec.scene.template === 'rings-escape' && scParams.rings && typeof scParams.rings.rotation_deg_per_s === 'number') {
          scParams.rings.rotation_deg_per_s = Number(
            Math.max(-120, Math.min(120, scParams.rings.rotation_deg_per_s * s)).toFixed(2)
          );
        }
      }
    }

    specRec.spec_hash = computeSpecHash(specRec.spec);
    specRec.updated_at = now;
    const prevRenderId = activeRender?.id ?? null;
    activeRender = executeRenderForSpec(db, specId, 'local-creative-tuner');
    if (prevRenderId && prevRenderId !== activeRender?.id) {
      invalidatedRenderIds.push(prevRenderId);
    }
    if (activeRender?.id) {
      invalidatedRenderIds.push(activeRender.id);
    }
  }

  const reopenedFrom =
    specRec.status === 'rejected' || specRec.status === 'qa_failed' ? specRec.status : null;
  if (reopenedFrom) {
    specRec.status = activeRender ? 'in_review' : 'spec_ready';
    specRec.updated_at = now;
  }

  for (const v of db.videos) {
    if (v.spec_id === specRec.id && v.state !== 'published') {
      v.title = specRec.spec.publish.title;
      v.description = specRec.spec.publish.description;
      if (activeRender?.id) {
        v.render_id = activeRender.id;
      }
    }
  }

  const metadataAudit = auditPublishMetadata({
    title: specRec.spec.publish.title,
    hookLine: specRec.spec.concept.hook_line,
    description: specRec.spec.publish.description,
    tags: specRec.spec.publish.tags,
    recentTitles,
    forbiddenTopics: profile.brand.forbidden_topics,
  });

  db.audit_log.unshift({
    id: `aud-${Date.now().toString(36)}`,
    channel_id: specRec.channel_id,
    actor: 'operator@shorts-studio',
    action: 'spec_creative_updated',
    entity: specRec.id,
    payload: {
      render_id: activeRender?.id ?? null,
      instrument: specRec.spec.audio.music?.instrument,
      music_piece: specRec.spec.axes.music_piece,
      tempo_bpm: specRec.spec.audio.music?.tempo_bpm,
      reopened_from: reopenedFrom,
    },
    at: now,
  });

  return { spec: specRec, render: activeRender, metadataAudit, invalidatedRenderIds };
}

export function reopenRejectedSpec(
  db: StudioDatabase,
  specId: string
): { spec: SpecRecord; render: RenderRecord | null } {
  const specRec = db.specs.find((s) => s.id === specId);
  if (!specRec) throw new Error('Spec not found');
  const prevStatus = specRec.status;
  const render =
    db.renders.find((r) => r.spec_id === specId && r.workbench_meta) ??
    db.renders.find((r) => r.spec_id === specId) ??
    null;

  if (prevStatus === 'rejected' || prevStatus === 'qa_failed' || prevStatus === 'spec_ready') {
    specRec.status = render ? 'in_review' : 'spec_ready';
    specRec.updated_at = new Date().toISOString();
    db.audit_log.unshift({
      id: `aud-${Date.now().toString(36)}`,
      channel_id: specRec.channel_id,
      actor: 'operator@shorts-studio',
      action: 'spec_reopened_for_review',
      entity: specRec.id,
      payload: {
        from_status: prevStatus,
        to_status: specRec.status,
        render_id: render?.id ?? null,
      },
      at: specRec.updated_at,
    });
  }
  return { spec: specRec, render };
}

export function setWorkbenchPublishedLink(
  db: StudioDatabase,
  params: {
    channelId: string;
    baseId: string;
    published: boolean;
    ytVideoId?: string | null;
    remoteTitle?: string | null;
    note?: string;
  }
): Record<string, WorkbenchPublishedLink> {
  if (!db.workbench_links) db.workbench_links = {};
  if (!db.workbench_links[params.channelId]) db.workbench_links[params.channelId] = {};
  const map = db.workbench_links[params.channelId];
  const cleanBase = params.baseId.split('~')[0].trim();
  if (!cleanBase) return map;

  if (params.published) {
    map[cleanBase] = {
      base_id: cleanBase,
      yt_video_id: params.ytVideoId ?? map[cleanBase]?.yt_video_id ?? null,
      remote_title: params.remoteTitle ?? map[cleanBase]?.remote_title ?? null,
      note: params.note ?? map[cleanBase]?.note,
      marked_at: new Date().toISOString(),
    };
  } else {
    delete map[cleanBase];
  }
  return map;
}

const SPEC_STATUS_RANK: Record<SpecRecord['status'], number> = {
  rejected: 1,
  qa_failed: 2,
  idea: 3,
  spec_ready: 4,
  queued: 5,
  rendering: 6,
  rendered: 7,
  in_review: 8,
  approved: 9,
  scheduled: 10,
  published: 11,
  measured: 12,
};

const VIDEO_STATE_RANK: Record<VideoRecord['state'], number> = {
  withdrawn: 1,
  failed: 2,
  scheduled: 3,
  semi_manual_pending: 4,
  uploading: 5,
  published: 6,
};

const PLACEHOLDER_YT_CHANNELS = new Set(['UC_PHYSICS_MUSIC_01', 'UC_ALGO_SOUNDS_02']);

export function mergeWorkspaceSnapshot(
  targetDb: StudioDatabase,
  incomingRaw: unknown,
  options: { dryRun?: boolean } = {}
): { summary: WorkspaceMergeSummary } {
  if (!incomingRaw || typeof incomingRaw !== 'object' || Array.isArray(incomingRaw)) {
    throw new Error('导入的快照必须是有效的 JSON 对象');
  }
  const inc = incomingRaw as Partial<StudioDatabase>;
  const hasSnapshotFields =
    Array.isArray(inc.channels) ||
    Array.isArray(inc.specs) ||
    Array.isArray(inc.videos) ||
    Array.isArray(inc.remote_videos) ||
    Array.isArray(inc.renders) ||
    (inc.workbench_links && typeof inc.workbench_links === 'object');
  if (!hasSnapshotFields) {
    throw new Error('导入 JSON 缺少 channels / specs / videos / remote_videos 字段，请从工作台「导出备份」获取文件');
  }

  const dryRun = Boolean(options.dryRun);
  const working = dryRun ? structuredClone(targetDb) : targetDb;

  const summary: WorkspaceMergeSummary = {
    dry_run: dryRun,
    addedChannels: 0,
    addedSpecs: 0,
    updatedSpecs: 0,
    addedRenders: 0,
    addedVideos: 0,
    updatedVideos: 0,
    addedRemoteVideos: 0,
    updatedRemoteVideos: 0,
    addedMelodies: 0,
    addedReviews: 0,
    addedIdeas: 0,
    addedComments: 0,
    addedReferences: 0,
    addedManualLinks: 0,
    preservedLocalOAuthChannels: [],
    newSpecsPreview: [],
    updatedSpecsPreview: [],
    updatedVideosPreview: [],
  };

  // 1. Channels & Profiles (strictly preserve local OAuth tokens & secrets)
  const channelIdMap = new Map<string, string>();
  const defaultTargetChannelId = working.channels[0]?.id ?? 'ch-physics-music';

  for (const incCh of inc.channels ?? []) {
    if (!incCh || typeof incCh.id !== 'string') continue;
    const match =
      working.channels.find((c) => c.id === incCh.id) ??
      working.channels.find((c) => c.slug === incCh.slug) ??
      (!PLACEHOLDER_YT_CHANNELS.has(incCh.yt_channel_id)
        ? working.channels.find((c) => c.yt_channel_id === incCh.yt_channel_id)
        : undefined);

    if (match) {
      channelIdMap.set(incCh.id, match.id);
      if (match.oauth_connected && match.oauth_refresh_token_enc) {
        summary.preservedLocalOAuthChannels.push(match.title);
      }
      if (incCh.api_audit_verified) {
        match.api_audit_verified = true;
      }
      if (incCh.last_synced_at && (!match.last_synced_at || incCh.last_synced_at > match.last_synced_at)) {
        match.last_synced_at = incCh.last_synced_at;
      }
      if (incCh.sync_schedule && !match.sync_schedule) {
        match.sync_schedule = normalizeSyncSchedule(incCh.sync_schedule);
      }
      if (
        incCh.yt_channel_id &&
        !PLACEHOLDER_YT_CHANNELS.has(incCh.yt_channel_id) &&
        PLACEHOLDER_YT_CHANNELS.has(match.yt_channel_id)
      ) {
        match.yt_channel_id = incCh.yt_channel_id;
        if (incCh.title) match.title = incCh.title;
      }
    } else {
      const safeChannel: Channel = {
        ...structuredClone(incCh),
        oauth_connected: false,
        oauth_connected_at: null,
        oauth_refresh_token_enc: null,
        token_scopes: [],
      };
      working.channels.push(safeChannel);
      channelIdMap.set(incCh.id, safeChannel.id);
      summary.addedChannels++;

      const incProfile = (inc.profiles ?? []).find((p) => p.channel_id === incCh.id);
      if (incProfile) {
        working.profiles.push(structuredClone(incProfile));
      }
    }
  }

  const mapChannelId = (cid: string | undefined): string =>
    (cid ? channelIdMap.get(cid) : undefined) ??
    (cid && working.channels.some((c) => c.id === cid) ? cid : defaultTargetChannelId);

  // 2. Melodies
  const existingMelodyIds = new Set(working.melodies.map((m) => m.id));
  for (const mel of inc.melodies ?? []) {
    if (!mel?.id || existingMelodyIds.has(mel.id)) continue;
    const cloned = structuredClone(mel);
    if (cloned.channel_id) cloned.channel_id = mapChannelId(cloned.channel_id);
    working.melodies.push(cloned);
    existingMelodyIds.add(cloned.id);
    summary.addedMelodies++;
  }

  // 3. Specs (dedup by id / spec_hash / spec_key / workbench_id)
  const specIdMap = new Map<string, string>();
  const usedSpecIds = new Set(working.specs.map((s) => s.id));
  for (const incSpec of inc.specs ?? []) {
    if (!incSpec?.id || !incSpec.spec) continue;
    const targetCid = mapChannelId(incSpec.channel_id);
    const wbBase = incSpec.workbench_id?.split('~')[0];
    const existing =
      working.specs.find((s) => s.id === incSpec.id && s.channel_id === targetCid) ??
      working.specs.find((s) => s.channel_id === targetCid && s.spec_hash === incSpec.spec_hash) ??
      working.specs.find((s) => s.channel_id === targetCid && s.spec.spec_key === incSpec.spec.spec_key) ??
      (wbBase
        ? working.specs.find(
            (s) =>
              s.channel_id === targetCid &&
              (s.workbench_id === incSpec.workbench_id || s.workbench_id?.split('~')[0] === wbBase)
          )
        : undefined);

    if (existing) {
      specIdMap.set(incSpec.id, existing.id);
      let changed = false;
      if (!existing.workbench_id && incSpec.workbench_id) {
        existing.workbench_id = incSpec.workbench_id;
        changed = true;
      }
      const incUpdatedAt = incSpec.updated_at ?? '';
      const curUpdatedAt = existing.updated_at ?? '';
      const specContentDiffers =
        incSpec.spec_hash !== existing.spec_hash ||
        JSON.stringify(incSpec.spec) !== JSON.stringify(existing.spec);
      if (incUpdatedAt > curUpdatedAt && specContentDiffers) {
        existing.spec = structuredClone(incSpec.spec);
        existing.spec_hash = incSpec.spec_hash;
        existing.series_id = incSpec.series_id;
        existing.episode = incSpec.episode;
        if (incSpec.workbench_id) {
          existing.workbench_id = incSpec.workbench_id;
        }
        existing.updated_at = incUpdatedAt;
        changed = true;

        for (const vid of working.videos) {
          if (vid.channel_id === targetCid && vid.spec_id === existing.id && vid.state !== 'published') {
            vid.title = incSpec.spec.publish.title;
            vid.description = incSpec.spec.publish.description;
            vid.first_comment = incSpec.spec.publish.first_comment ?? vid.first_comment;
          }
        }
      }
      const incRank = SPEC_STATUS_RANK[incSpec.status] ?? 0;
      const curRank = SPEC_STATUS_RANK[existing.status] ?? 0;
      if (incRank > curRank) {
        existing.status = incSpec.status;
        existing.updated_at = incUpdatedAt > existing.updated_at ? incUpdatedAt : existing.updated_at;
        changed = true;
      }
      if (changed) {
        summary.updatedSpecs++;
        if (summary.updatedSpecsPreview && summary.updatedSpecsPreview.length < 8) {
          summary.updatedSpecsPreview.push({
            id: existing.id,
            title: existing.spec.publish?.title ?? existing.spec.concept?.working_title ?? existing.id,
            status: existing.status,
          });
        }
      }
    } else {
      let nextId = incSpec.id;
      if (usedSpecIds.has(nextId)) {
        nextId = `${incSpec.id}-imp-${Math.random().toString(36).slice(2, 6)}`;
      }
      usedSpecIds.add(nextId);
      const cloned: SpecRecord = {
        ...structuredClone(incSpec),
        id: nextId,
        channel_id: targetCid,
      };
      working.specs.unshift(cloned);
      specIdMap.set(incSpec.id, nextId);
      summary.addedSpecs++;
      if (summary.newSpecsPreview.length < 8) {
        summary.newSpecsPreview.push({
          id: nextId,
          title: cloned.spec.publish?.title ?? cloned.spec.concept?.working_title ?? nextId,
          status: cloned.status,
        });
      }
    }
  }

  // 4. Renders
  const renderIdMap = new Map<string, string>();
  const usedRenderIds = new Set(working.renders.map((r) => r.id));
  for (const incRnd of inc.renders ?? []) {
    if (!incRnd?.id) continue;
    const targetCid = mapChannelId(incRnd.channel_id);
    const targetSpecId = specIdMap.get(incRnd.spec_id) ?? incRnd.spec_id;
    const existing =
      working.renders.find((r) => r.id === incRnd.id && r.channel_id === targetCid) ??
      working.renders.find(
        (r) =>
          r.channel_id === targetCid &&
          r.spec_id === targetSpecId &&
          (r.sim_hash === incRnd.sim_hash ||
            (r.workbench_meta?.base_id && r.workbench_meta.base_id === incRnd.workbench_meta?.base_id))
      );

    if (existing) {
      renderIdMap.set(incRnd.id, existing.id);
      const incEnded = incRnd.ended_at ?? '';
      const curEnded = existing.ended_at ?? '';
      const isNewerRender = Boolean(incEnded && curEnded && incEnded > curEnded);
      if (isNewerRender || (!existing.workbench_meta && incRnd.workbench_meta)) {
        if (incRnd.workbench_meta) {
          existing.workbench_meta = structuredClone(incRnd.workbench_meta);
        }
        if (isNewerRender) {
          const simChanged = existing.sim_hash !== incRnd.sim_hash || existing.file_sha256 !== incRnd.file_sha256;
          existing.sim_hash = incRnd.sim_hash;
          existing.file_sha256 = incRnd.file_sha256;
          existing.novelty = structuredClone(incRnd.novelty);
          existing.qa_checks = structuredClone(incRnd.qa_checks);
          existing.qa_passed = incRnd.qa_passed;
          existing.qa_score = incRnd.qa_score;
          existing.ended_at = incRnd.ended_at;
          if (simChanged) {
            existing.media_ready = false;
            existing.media_ext = null;
            existing.media_bytes = null;
            existing.media_uploaded_at = null;
          }
        }
      }
      if (!existing.visual_qa && incRnd.visual_qa) {
        existing.visual_qa = structuredClone(incRnd.visual_qa);
      }
      if (!existing.auto_qa && incRnd.auto_qa) {
        existing.auto_qa = structuredClone(incRnd.auto_qa);
      }
    } else {
      let nextId = incRnd.id;
      if (usedRenderIds.has(nextId)) {
        nextId = `${incRnd.id}-imp-${Math.random().toString(36).slice(2, 6)}`;
      }
      usedRenderIds.add(nextId);
      const cloned: RenderRecord = {
        ...structuredClone(incRnd),
        id: nextId,
        channel_id: targetCid,
        spec_id: targetSpecId,
        // Remote environment local media files aren't transferred in JSON snapshot
        media_ready: false,
        media_ext: null,
        media_bytes: null,
        media_uploaded_at: null,
      };
      working.renders.unshift(cloned);
      renderIdMap.set(incRnd.id, nextId);
      summary.addedRenders++;
    }
  }

  // 5. Videos (dedup by id / yt_video_id / idempotency_key / spec_id)
  const usedVideoIds = new Set(working.videos.map((v) => v.id));
  for (const incVid of inc.videos ?? []) {
    if (!incVid?.id) continue;
    const targetCid = mapChannelId(incVid.channel_id);
    const targetSpecId = specIdMap.get(incVid.spec_id) ?? incVid.spec_id;
    const targetRenderId = renderIdMap.get(incVid.render_id) ?? incVid.render_id;

    const existing =
      working.videos.find((v) => v.id === incVid.id && v.channel_id === targetCid) ??
      (incVid.yt_video_id
        ? working.videos.find((v) => v.channel_id === targetCid && v.yt_video_id === incVid.yt_video_id)
        : undefined) ??
      working.videos.find((v) => v.channel_id === targetCid && v.idempotency_key === incVid.idempotency_key) ??
      working.videos.find(
        (v) => v.channel_id === targetCid && v.spec_id === targetSpecId && v.state !== 'withdrawn'
      );

    if (existing) {
      let changed = false;
      const incRank = VIDEO_STATE_RANK[incVid.state] ?? 0;
      const curRank = VIDEO_STATE_RANK[existing.state] ?? 0;
      if (incRank > curRank) {
        existing.state = incVid.state;
        changed = true;
      }
      if (!existing.yt_video_id && incVid.yt_video_id) {
        existing.yt_video_id = incVid.yt_video_id;
        changed = true;
      }
      if (!existing.published_at && incVid.published_at) {
        existing.published_at = incVid.published_at;
        changed = true;
      }
      if (!existing.first_comment_posted && incVid.first_comment_posted) {
        existing.first_comment_posted = true;
        changed = true;
      }
      if (existing.state !== 'published') {
        if (incVid.title && incVid.title !== existing.title) {
          existing.title = incVid.title;
          changed = true;
        }
        if (incVid.description && incVid.description !== existing.description) {
          existing.description = incVid.description;
          changed = true;
        }
        if (incVid.first_comment && incVid.first_comment !== existing.first_comment) {
          existing.first_comment = incVid.first_comment;
          changed = true;
        }
      }
      if (changed) {
        summary.updatedVideos++;
        if (summary.updatedVideosPreview.length < 8) {
          summary.updatedVideosPreview.push({
            id: existing.id,
            title: existing.title,
            state: existing.state,
            yt_video_id: existing.yt_video_id,
          });
        }
      }
    } else {
      let nextId = incVid.id;
      if (usedVideoIds.has(nextId)) {
        nextId = `${incVid.id}-imp-${Math.random().toString(36).slice(2, 6)}`;
      }
      usedVideoIds.add(nextId);
      const cloned: VideoRecord = {
        ...structuredClone(incVid),
        id: nextId,
        channel_id: targetCid,
        spec_id: targetSpecId,
        render_id: targetRenderId,
      };
      working.videos.unshift(cloned);
      summary.addedVideos++;
      if (summary.updatedVideosPreview.length < 8) {
        summary.updatedVideosPreview.push({
          id: cloned.id,
          title: cloned.title,
          state: cloned.state,
          yt_video_id: cloned.yt_video_id,
        });
      }
    }
  }

  // 6. Remote Videos (dedup by channel_id + yt_video_id; preserve authentic non-estimated CSV metrics!)
  const touchedRemoteChannels = new Set<string>();
  for (const incRv of inc.remote_videos ?? []) {
    if (!incRv?.yt_video_id) continue;
    const targetCid = mapChannelId(incRv.channel_id);
    if (
      incRv.yt_video_id.startsWith('YT_') &&
      working.remote_videos.some((r) => r.channel_id === targetCid && !r.yt_video_id.startsWith('YT_'))
    ) {
      continue;
    }

    const existing = working.remote_videos.find(
      (r) => r.channel_id === targetCid && r.yt_video_id === incRv.yt_video_id
    );
    if (!existing) {
      working.remote_videos.push({ ...structuredClone(incRv), channel_id: targetCid });
      summary.addedRemoteVideos++;
      touchedRemoteChannels.add(targetCid);
    } else {
      let changed = false;
      if (existing.stayed_is_estimated && !incRv.stayed_is_estimated && incRv.stayed_to_watch_pct > 0) {
        existing.stayed_to_watch_pct = incRv.stayed_to_watch_pct;
        existing.stayed_is_estimated = false;
        existing.engaged_views = incRv.engaged_views || existing.engaged_views;
        changed = true;
      }
      if (incRv.views > existing.views) {
        existing.views = incRv.views;
        existing.likes = Math.max(existing.likes, incRv.likes);
        existing.comments = Math.max(existing.comments, incRv.comments);
        existing.shares = Math.max(existing.shares, incRv.shares);
        existing.watch_hours = Math.max(existing.watch_hours, incRv.watch_hours);
        changed = true;
      }
      if (!existing.retention_curve?.length && incRv.retention_curve?.length) {
        existing.retention_curve = structuredClone(incRv.retention_curve);
        changed = true;
      }
      if (changed) {
        summary.updatedRemoteVideos++;
        touchedRemoteChannels.add(targetCid);
      }
    }
  }
  if (touchedRemoteChannels.size > 0) {
    const pruned = pruneStaleMockRemoteVideos(working.remote_videos);
    const other = pruned.filter((v) => !touchedRemoteChannels.has(v.channel_id));
    const rescored: RemoteVideo[] = [];
    for (const cid of touchedRemoteChannels) {
      rescored.push(...scoreChannelVideos(pruned.filter((v) => v.channel_id === cid)));
    }
    working.remote_videos = [...other, ...rescored];
  }

  // 7. Reviews, Ideas, Comments, References, Compilations
  const existingReviewIds = new Set(working.reviews.map((r) => r.id));
  for (const rev of inc.reviews ?? []) {
    if (!rev?.id || existingReviewIds.has(rev.id)) continue;
    working.reviews.push({
      ...structuredClone(rev),
      channel_id: mapChannelId(rev.channel_id),
      spec_id: specIdMap.get(rev.spec_id) ?? rev.spec_id,
      render_id: renderIdMap.get(rev.render_id) ?? rev.render_id,
    });
    existingReviewIds.add(rev.id);
    summary.addedReviews++;
  }

  for (const idea of inc.ideas ?? []) {
    if (!idea?.id || !idea.idea?.idea_key) continue;
    const targetCid = mapChannelId(idea.channel_id);
    const dup = working.ideas.some(
      (i) => i.id === idea.id || (i.channel_id === targetCid && i.idea.idea_key === idea.idea.idea_key)
    );
    if (dup) continue;
    working.ideas.push({
      ...structuredClone(idea),
      channel_id: targetCid,
      spec_id: idea.spec_id ? (specIdMap.get(idea.spec_id) ?? idea.spec_id) : null,
    });
    summary.addedIdeas++;
  }

  for (const cmt of inc.comments ?? []) {
    if (!cmt?.yt_comment_id) continue;
    const targetCid = mapChannelId(cmt.channel_id);
    if (working.comments.some((c) => c.channel_id === targetCid && c.yt_comment_id === cmt.yt_comment_id)) {
      continue;
    }
    working.comments.push({ ...structuredClone(cmt), channel_id: targetCid });
    summary.addedComments++;
  }

  for (const rc of inc.reference_channels ?? []) {
    if (!rc?.id) continue;
    const targetCid = mapChannelId(rc.channel_id);
    const dup = working.reference_channels.some(
      (x) =>
        x.id === rc.id ||
        (x.channel_id === targetCid && rc.yt_channel_id && x.yt_channel_id === rc.yt_channel_id)
    );
    if (dup) continue;
    working.reference_channels.push({ ...structuredClone(rc), channel_id: targetCid });
    summary.addedReferences++;
  }

  for (const rv of inc.reference_videos ?? []) {
    if (!rv?.yt_video_id) continue;
    const targetCid = mapChannelId(rv.channel_id);
    if (working.reference_videos.some((x) => x.channel_id === targetCid && x.yt_video_id === rv.yt_video_id)) {
      continue;
    }
    working.reference_videos.push({ ...structuredClone(rv), channel_id: targetCid });
    summary.addedReferences++;
  }

  const compById = new Map(working.compilations.map((c) => [c.id, c]));
  for (const cmp of inc.compilations ?? []) {
    if (!cmp?.id) continue;
    const existingCmp = compById.get(cmp.id);
    if (existingCmp) {
      if (!existingCmp.yt_video_id && cmp.yt_video_id) {
        existingCmp.yt_video_id = cmp.yt_video_id;
      }
      if (!existingCmp.uploaded_at && cmp.uploaded_at) {
        existingCmp.uploaded_at = cmp.uploaded_at;
      }
      if (!existingCmp.scheduled_at && cmp.scheduled_at) {
        existingCmp.scheduled_at = cmp.scheduled_at;
      }
      if (!existingCmp.published_at && cmp.published_at) {
        existingCmp.published_at = cmp.published_at;
      }
      if (!existingCmp.tags?.length && cmp.tags?.length) {
        existingCmp.tags = [...cmp.tags];
      }
      if (!existingCmp.format_id && cmp.format_id) {
        existingCmp.format_id = cmp.format_id;
      }
      if (!existingCmp.has_thumbnail && cmp.has_thumbnail) {
        existingCmp.has_thumbnail = cmp.has_thumbnail;
      }
      if (!existingCmp.thumbnail_uploaded && cmp.thumbnail_uploaded) {
        existingCmp.thumbnail_uploaded = cmp.thumbnail_uploaded;
      }
      if (cmp.privacy && cmp.privacy === 'public' && existingCmp.privacy !== 'public') {
        existingCmp.privacy = 'public';
      }
      continue;
    }
    const inserted = { ...structuredClone(cmp), channel_id: mapChannelId(cmp.channel_id) };
    working.compilations.push(inserted);
    compById.set(cmp.id, inserted);
  }

  // 8. Workbench manual publish links
  if (inc.workbench_links && typeof inc.workbench_links === 'object') {
    if (!working.workbench_links) working.workbench_links = {};
    for (const [incCid, linkMap] of Object.entries(inc.workbench_links)) {
      if (!linkMap || typeof linkMap !== 'object') continue;
      const targetCid = mapChannelId(incCid);
      if (!working.workbench_links[targetCid]) working.workbench_links[targetCid] = {};
      const dst = working.workbench_links[targetCid];
      for (const [baseKey, link] of Object.entries(linkMap)) {
        if (!link || typeof link !== 'object') continue;
        const cleanBase = (link.base_id || baseKey).split('~')[0];
        const prev = dst[cleanBase];
        if (!prev) {
          dst[cleanBase] = { ...structuredClone(link), base_id: cleanBase };
          summary.addedManualLinks++;
        } else if (
          (!prev.yt_video_id && link.yt_video_id) ||
          (link.marked_at && prev.marked_at && link.marked_at > prev.marked_at)
        ) {
          dst[cleanBase] = {
            ...prev,
            yt_video_id: link.yt_video_id ?? prev.yt_video_id,
            remote_title: link.remote_title ?? prev.remote_title,
            note: link.note ?? prev.note,
            marked_at: link.marked_at ?? prev.marked_at,
          };
        }
      }
    }
  }

  if (!dryRun) {
    if (Array.isArray(inc.audit_log) && inc.audit_log.length > 0) {
      const existingAuditIds = new Set(working.audit_log.map((a) => a.id));
      for (const aud of inc.audit_log) {
        if (!aud?.id || existingAuditIds.has(aud.id)) continue;
        working.audit_log.push({
          ...structuredClone(aud),
          channel_id: mapChannelId(aud.channel_id),
        });
        existingAuditIds.add(aud.id);
      }
    }
    working.audit_log.unshift({
      id: `aud-${Date.now().toString(36)}`,
      channel_id: defaultTargetChannelId,
      actor: 'operator@shorts-studio',
      action: 'workspace_snapshot_merged',
      entity: 'snapshot',
      payload: {
        addedSpecs: summary.addedSpecs,
        updatedSpecs: summary.updatedSpecs,
        addedVideos: summary.addedVideos,
        updatedVideos: summary.updatedVideos,
        addedRemoteVideos: summary.addedRemoteVideos,
      },
      at: new Date().toISOString(),
    });
    working.audit_log.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }

  return { summary };
}



