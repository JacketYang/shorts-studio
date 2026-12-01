import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptSecret, decryptSecret } from './crypto.ts';
import { createSeedDatabase } from './store.ts';
import {
  buildSanitizedSnapshot,
  decryptVaultEnvelope,
  encryptVaultFromDb,
  isEncryptedVaultPayload,
  mergeEncryptedVault,
  VAULT_SCHEMA_VERSION,
} from './vault.ts';

test('buildSanitizedSnapshot strictly omits secrets and encrypted OAuth tokens', () => {
  const db = structuredClone(createSeedDatabase());
  db.secrets = { gemini_api_key: 'test-gemini-key', youtube_api_key: 'test-yt-key' };
  db.channels[0].oauth_connected = true;
  db.channels[0].oauth_refresh_token_enc = encryptSecret('1//fake-refresh-token-abc');

  const snap = buildSanitizedSnapshot(db);
  assert.equal('secrets' in snap, false);
  for (const ch of snap.channels) {
    assert.equal(ch.oauth_refresh_token_enc, undefined);
  }
});

test('encryptVaultFromDb enforces minimum passphrase length', () => {
  const db = createSeedDatabase();
  assert.throws(() => encryptVaultFromDb(db, 'short'), /至少需要 8 个字符/);
});

test('encryptVaultFromDb and mergeEncryptedVault preserve and restore secrets + OAuth across fresh DB', () => {
  const sourceDb = structuredClone(createSeedDatabase());
  sourceDb.secrets = {
    gemini_api_key: 'AIza-source-gemini',
    google_client_id: 'client-id-123.apps.googleusercontent.com',
    google_client_secret: 'client-secret-xyz',
  };
  sourceDb.channels[0].oauth_connected = true;
  sourceDb.channels[0].oauth_connected_at = '2026-11-30T10:00:00.000Z';
  sourceDb.channels[0].token_scopes = ['https://www.googleapis.com/auth/youtube.upload'];
  sourceDb.channels[0].oauth_refresh_token_enc = encryptSecret('1//source-refresh-token-999');
  sourceDb.workbench_links = {
    'ch-physics-music': {
      'rec-01': {
        base_id: 'rec-01',
        yt_video_id: 'vid999',
        remote_title: 'Synced Video',
        marked_at: '2026-11-30T12:00:00.000Z',
      },
    },
  };

  const passphrase = 'MyStrongVaultPassword!2026';
  const { envelope, warnings } = encryptVaultFromDb(sourceDb, passphrase);
  assert.equal(warnings.length, 0);
  assert.equal(envelope.schema_version, VAULT_SCHEMA_VERSION);
  assert.equal(isEncryptedVaultPayload(envelope), true);
  assert.equal(envelope.meta.secrets_count, 3);
  assert.equal(envelope.meta.oauth_channels, 1);

  // Ensure plaintext secrets do not leak in serialized envelope
  const rawJson = JSON.stringify(envelope);
  assert.equal(rawJson.includes('AIza-source-gemini'), false);
  assert.equal(rawJson.includes('1//source-refresh-token-999'), false);

  // Wrong passphrase fails cleanly
  assert.throws(() => decryptVaultEnvelope(envelope, 'WrongPassword123'), /口令错误/);

  // Tampered auth tag fails cleanly
  const tampered = { ...envelope, auth_tag: 'AAAAAAAAAAAAAAAAAAAAAA' };
  assert.throws(() => decryptVaultEnvelope(tampered, passphrase), /口令错误|损坏/);

  // Restore into a fresh seed DB (simulating sandbox overnight reset)
  const freshDb = structuredClone(createSeedDatabase());
  freshDb.secrets = { custom_ai_api_key: 'keep-existing-custom-key' };

  // Dry run must NOT mutate freshDb secrets or OAuth
  const dryResult = mergeEncryptedVault(freshDb, envelope, passphrase, { dryRun: true });
  assert.equal(dryResult.summary.vault_encrypted, true);
  assert.equal(dryResult.summary.vault_secrets_count, 3);
  assert.equal(dryResult.summary.vault_oauth_channels?.length, 1);
  assert.equal(dryResult.summary.addedManualLinks, 1);
  assert.equal(freshDb.channels[0].oauth_connected ?? false, false);
  assert.equal(freshDb.secrets?.gemini_api_key, undefined);

  // Real restore applies secrets, re-encrypts OAuth token, and merges workspace data
  const applyResult = mergeEncryptedVault(freshDb, envelope, passphrase, {
    dryRun: false,
    restoreCredentials: true,
  });
  assert.equal(applyResult.summary.credentials_restored, true);
  assert.equal(freshDb.secrets?.gemini_api_key, 'AIza-source-gemini');
  assert.equal(freshDb.secrets?.google_client_id, 'client-id-123.apps.googleusercontent.com');
  assert.equal(freshDb.secrets?.custom_ai_api_key, 'keep-existing-custom-key');
  assert.equal(freshDb.channels[0].oauth_connected, true);
  assert.ok(freshDb.channels[0].oauth_refresh_token_enc);
  assert.equal(decryptSecret(freshDb.channels[0].oauth_refresh_token_enc!), '1//source-refresh-token-999');
  assert.equal(freshDb.workbench_links?.['ch-physics-music']?.['rec-01']?.yt_video_id, 'vid999');
});
