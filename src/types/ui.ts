import type { TrustEvaluationResult, WeeklyScoreboardSummary } from '../domain/bandit';
import type { QuotaSummary } from '../domain/quota';
import type {
  AICallEntry,
  AiProviderConfig,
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
  TrendSignalRecord,
  VideoRecord,
  WorkbenchPublishedLink,
} from '../domain/types';

export interface TemplateSummary {
  key: string;
  version: string;
  name: string;
  description: string;
  status: 'active' | 'beta';
  events: string[];
  allowedAxes: {
    arena: string[];
    rule: string[];
    ending: Array<'loop' | 'reveal' | 'cut'>;
  };
  jsonSchema: Record<string, unknown>;
}

export interface SafeChannelView
  extends Pick<
    Channel,
    'id' | 'slug' | 'yt_channel_id' | 'title' | 'status' | 'api_audit_verified' | 'gcp_project_ref' | 'created_at'
  > {
  oauth_connected: boolean;
  oauth_connected_at: string | null;
  token_scopes: string[];
  last_synced_at: string | null;
  sync_schedule: NonNullable<Channel['sync_schedule']>;
}

export interface SecretItem {
  key: string;
  env_name: string;
  label: string;
  hint: string;
  configured: boolean;
  source: 'db' | 'env' | null;
  tail: string | null;
}

export interface RuntimeBuildInfo {
  rev: string;
  short_sha: string | null;
  full_sha: string | null;
  branch: string | null;
  commit_message: string | null;
  commit_at: string | null;
  built_at: string | null;
  deployed_at: string | null;
  started_at: string;
  app_version: string;
  env: string;
  source: 'env' | 'git' | 'bundle' | 'fingerprint';
}

export interface StudioState {
  channel: SafeChannelView;
  profile: ChannelProfile;
  channels: SafeChannelView[];
  templates: TemplateSummary[];
  /** 凭据脱敏摘要（绝不包含明文） */
  secrets?: SecretItem[];
  melodies: MelodyEntry[];
  specs: SpecRecord[];
  renders: RenderRecord[];
  reviews: ReviewRecord[];
  videos: VideoRecord[];
  remote_videos: RemoteVideo[];
  ideas: IdeaRecord[];
  comments: CommentRecord[];
  reference_channels: ReferenceChannelRecord[];
  reference_videos: ReferenceVideoRecord[];
  trend_signals: TrendSignalRecord[];
  scoreboard: WeeklyScoreboardSummary;
  trust_evaluation: TrustEvaluationResult;
  oauth_config: {
    oauth_configured: boolean;
    api_key_configured: boolean;
    redirect_uri: string;
    app_url: string;
  };
  ai_config: AiProviderConfig;
  default_ai_config: AiProviderConfig;
  storage_config: StorageConfig;
  default_storage_config: StorageConfig;
  db_config: DbAdapterConfig;
  env_status: ServerEnvStatus;
  compilations: CompilationRecord[];
  quota: QuotaSummary;
  quota_ledger: QuotaLedgerEntry[];
  ai_calls: AICallEntry[];
  audit_log: AuditLogEntry[];
  jobs: JobItem[];
  workbench_links?: Record<string, WorkbenchPublishedLink>;
  _build?: RuntimeBuildInfo;
}

