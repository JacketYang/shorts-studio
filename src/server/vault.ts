import crypto from 'node:crypto';
import type { WorkspaceMergeSummary } from '../domain/types.ts';
import { decryptSecret, encryptSecret } from './crypto.ts';
import { applySecretPatch, SECRET_ENV_MAP, type AppSecrets, type SecretKey } from './secrets.ts';
import { mergeWorkspaceSnapshot, type StudioDatabase } from './store.ts';

export const VAULT_SCHEMA_VERSION = 'shorts-studio-vault/1' as const;
const VAULT_INNER_VERSION = 'shorts-studio-vault-inner/1' as const;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const;
const MIN_PASSPHRASE_LENGTH = 8;

const PLACEHOLDER_YT_CHANNELS = new Set(['UC_PHYSICS_MUSIC_01', 'UC_ALGO_SOUNDS_02']);

export interface VaultChannelOAuthEntry {
  channel_id: string;
  slug: string;
  yt_channel_id: string;
  title: string;
  refresh_token: string;
  oauth_connected_at: string | null;
  token_scopes: string[];
}

export interface EncryptedVaultEnvelope {
  schema_version: typeof VAULT_SCHEMA_VERSION;
  kdf: 'scrypt';
  cipher: 'aes-256-gcm';
  exported_at: string;
  meta: {
    channels: number;
    specs: number;
    secrets_count: number;
    oauth_channels: number;
  };
  salt: string;
  iv: string;
  auth_tag: string;
  ciphertext: string;
}

interface VaultInnerPayload {
  schema_version: typeof VAULT_INNER_VERSION;
  exported_at: string;
  snapshot: ReturnType<typeof buildSanitizedSnapshot>;
  secrets: Partial<AppSecrets>;
  channel_oauth: VaultChannelOAuthEntry[];
}

export function buildSanitizedSnapshot(db: StudioDatabase) {
  const { secrets: _omitSecrets, ...rest } = db;
  return {
    schema_version: 'shorts-studio-snapshot/1' as const,
    exported_at: new Date().toISOString(),
    ...rest,
    channels: db.channels.map((c) => ({ ...c, oauth_refresh_token_enc: undefined })),
  };
}

export function isEncryptedVaultPayload(raw: unknown): raw is EncryptedVaultEnvelope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return obj.schema_version === VAULT_SCHEMA_VERSION;
}

export function validateVaultPassphrase(passphrase: unknown): string {
  if (typeof passphrase !== 'string') {
    throw new Error('请填写备份口令（至少 8 位字符）');
  }
  const trimmed = passphrase.trim();
  if (trimmed.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`备份口令至少需要 ${MIN_PASSPHRASE_LENGTH} 个字符，以确保凭据与 OAuth 令牌加密强度`);
  }
  return trimmed;
}

function extractUsableSecrets(rawSecrets: Partial<AppSecrets> | undefined): Partial<AppSecrets> {
  const result: Partial<AppSecrets> = {};
  if (!rawSecrets) return result;
  for (const key of Object.keys(SECRET_ENV_MAP) as SecretKey[]) {
    const val = rawSecrets[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      result[key] = val.trim();
    }
  }
  return result;
}

export function encryptVaultFromDb(
  db: StudioDatabase,
  passphraseInput: string
): { envelope: EncryptedVaultEnvelope; warnings: string[] } {
  const passphrase = validateVaultPassphrase(passphraseInput);
  const exportedAt = new Date().toISOString();
  const warnings: string[] = [];

  const secrets = extractUsableSecrets(db.secrets);
  const channelOAuth: VaultChannelOAuthEntry[] = [];

  for (const ch of db.channels) {
    if (!ch.oauth_connected || !ch.oauth_refresh_token_enc) continue;
    try {
      const refreshToken = decryptSecret(ch.oauth_refresh_token_enc);
      if (refreshToken.trim()) {
        channelOAuth.push({
          channel_id: ch.id,
          slug: ch.slug,
          yt_channel_id: ch.yt_channel_id,
          title: ch.title,
          refresh_token: refreshToken,
          oauth_connected_at: ch.oauth_connected_at ?? null,
          token_scopes: Array.isArray(ch.token_scopes) ? [...ch.token_scopes] : [],
        });
      }
    } catch {
      warnings.push(`频道「${ch.title}」的本地 OAuth Token 无法用当前 TOKEN_ENC_KEY 解密，已跳过`);
    }
  }

  const inner: VaultInnerPayload = {
    schema_version: VAULT_INNER_VERSION,
    exported_at: exportedAt,
    snapshot: buildSanitizedSnapshot(db),
    secrets,
    channel_oauth: channelOAuth,
  };

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32, SCRYPT_OPTIONS);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(inner), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    envelope: {
      schema_version: VAULT_SCHEMA_VERSION,
      kdf: 'scrypt',
      cipher: 'aes-256-gcm',
      exported_at: exportedAt,
      meta: {
        channels: db.channels.length,
        specs: db.specs.length,
        secrets_count: Object.keys(secrets).length,
        oauth_channels: channelOAuth.length,
      },
      salt: salt.toString('base64url'),
      iv: iv.toString('base64url'),
      auth_tag: authTag.toString('base64url'),
      ciphertext: encrypted.toString('base64url'),
    },
    warnings,
  };
}

export function decryptVaultEnvelope(envelopeRaw: unknown, passphraseInput: string): VaultInnerPayload {
  if (!isEncryptedVaultPayload(envelopeRaw)) {
    throw new Error('不是有效的 Shorts Studio 加密备份文件');
  }
  const passphrase = validateVaultPassphrase(passphraseInput);
  if (envelopeRaw.kdf !== 'scrypt' || envelopeRaw.cipher !== 'aes-256-gcm') {
    throw new Error('不支持的加密算法版本');
  }
  if (
    typeof envelopeRaw.salt !== 'string' ||
    typeof envelopeRaw.iv !== 'string' ||
    typeof envelopeRaw.auth_tag !== 'string' ||
    typeof envelopeRaw.ciphertext !== 'string'
  ) {
    throw new Error('加密备份文件字段缺失或已损坏');
  }

  try {
    const salt = Buffer.from(envelopeRaw.salt, 'base64url');
    const iv = Buffer.from(envelopeRaw.iv, 'base64url');
    const authTag = Buffer.from(envelopeRaw.auth_tag, 'base64url');
    const ciphertext = Buffer.from(envelopeRaw.ciphertext, 'base64url');
    const key = crypto.scryptSync(passphrase, salt, 32, SCRYPT_OPTIONS);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString('utf8')) as Partial<VaultInnerPayload>;
    if (!parsed || parsed.schema_version !== VAULT_INNER_VERSION || !parsed.snapshot) {
      throw new Error('Vault inner schema invalid');
    }
    return parsed as VaultInnerPayload;
  } catch {
    throw new Error('备份口令错误或加密文件已损坏，无法解密');
  }
}

export function mergeEncryptedVault(
  targetDb: StudioDatabase,
  envelopeRaw: unknown,
  passphraseInput: string,
  options: { dryRun?: boolean; restoreCredentials?: boolean } = {}
): { summary: WorkspaceMergeSummary } {
  const inner = decryptVaultEnvelope(envelopeRaw, passphraseInput);
  const dryRun = Boolean(options.dryRun);
  const restoreCredentials = options.restoreCredentials !== false;

  const { summary } = mergeWorkspaceSnapshot(targetDb, inner.snapshot, { dryRun });

  const incomingSecrets = extractUsableSecrets(inner.secrets);
  const incomingSecretCount = Object.keys(incomingSecrets).length;
  const incomingOAuthList = Array.isArray(inner.channel_oauth) ? inner.channel_oauth : [];

  if (!dryRun && restoreCredentials) {
    if (incomingSecretCount > 0) {
      targetDb.secrets = applySecretPatch(targetDb.secrets ?? {}, incomingSecrets);
    }

    for (const oauthEntry of incomingOAuthList) {
      if (!oauthEntry?.refresh_token) continue;
      const targetChannel =
        targetDb.channels.find((c) => c.id === oauthEntry.channel_id) ??
        targetDb.channels.find((c) => c.slug === oauthEntry.slug) ??
        (!PLACEHOLDER_YT_CHANNELS.has(oauthEntry.yt_channel_id)
          ? targetDb.channels.find((c) => c.yt_channel_id === oauthEntry.yt_channel_id)
          : undefined);

      if (targetChannel) {
        targetChannel.oauth_connected = true;
        targetChannel.oauth_connected_at = oauthEntry.oauth_connected_at ?? new Date().toISOString();
        targetChannel.token_scopes = Array.isArray(oauthEntry.token_scopes) ? [...oauthEntry.token_scopes] : [];
        targetChannel.oauth_refresh_token_enc = encryptSecret(oauthEntry.refresh_token);
      }
    }

    // Restore AI provider / non-local storage config when target is still unconfigured defaults
    const incSnap = inner.snapshot;
    if (incSnap?.ai_config) {
      const targetIsDefaultAi =
        targetDb.ai_config.provider === 'gemini' &&
        !targetDb.ai_config.base_url &&
        Object.values(targetDb.ai_config.providers ?? {}).every((slot) => !slot?.base_url);
      if (targetIsDefaultAi) {
        targetDb.ai_config = structuredClone(incSnap.ai_config);
      }
    }
    if (incSnap?.storage_config && targetDb.storage_config.driver === 'local' && incSnap.storage_config.driver !== 'local') {
      targetDb.storage_config = structuredClone(incSnap.storage_config);
    }

    targetDb.audit_log.unshift({
      id: `aud-${Date.now().toString(36)}`,
      channel_id: targetDb.channels[0]?.id ?? 'ch-physics-music',
      actor: 'operator@shorts-studio',
      action: 'workspace_vault_restored',
      entity: 'vault',
      payload: {
        secrets_restored: incomingSecretCount,
        oauth_channels_restored: incomingOAuthList.map((o) => o.slug || o.channel_id),
      },
      at: new Date().toISOString(),
    });
  }

  summary.vault_encrypted = true;
  summary.vault_secrets_count = incomingSecretCount;
  summary.vault_oauth_channels = incomingOAuthList.map((o) => o.title || o.slug || o.channel_id);
  summary.credentials_restored = !dryRun && restoreCredentials;

  return { summary };
}
