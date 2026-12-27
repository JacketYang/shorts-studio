import {
  createSeedDatabase,
  DEFAULT_AI_CONFIG,
  deleteChannelFromDb,
  deleteRenderCascade,
  enqueueWorkbenchItems,
  executeRenderForSpec,
  expandIdeaRecordToSpec,
  getChannelDataStats,
  getChannelScopedState,
  getServerEnvStatus,
  idempotentUploadVideo,
  mergeWorkspaceSnapshot,
  normalizeAiConfig,
  pruneStaleMockRemoteVideos,
  buildNoveltyHistoryForChannel,
  recomputePendingRenderNovelty,
  reopenRejectedSpec,
  runCronTick,
  setWorkbenchPublishedLink,
  updateSpecCreative,
} from './store.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveMediaDirectories } from './storage.ts';

test('channel-scoped state enforces strict multi-channel isolation', () => {
  const db = createSeedDatabase();
  const stateA = getChannelScopedState(db, 'ch-physics-music');
  const stateB = getChannelScopedState(db, 'ch-algo-sounds');

  assert.equal(stateA.channel.id, 'ch-physics-music');
  assert.equal(stateB.channel.id, 'ch-algo-sounds');

  assert.ok(stateA.specs.every((s) => s.channel_id === 'ch-physics-music'));
  assert.ok(stateB.specs.every((s) => s.channel_id === 'ch-algo-sounds'));
  assert.ok(stateA.remote_videos.every((v) => v.channel_id === 'ch-physics-music'));
  assert.ok(stateB.remote_videos.every((v) => v.channel_id === 'ch-algo-sounds'));

  const idsA = new Set(stateA.specs.map((s) => s.id));
  for (const s of stateB.specs) {
    assert.equal(idsA.has(s.id), false);
  }
});

test('getChannelScopedState never leaks oauth_refresh_token_enc', () => {
  const db = structuredClone(createSeedDatabase());
  db.channels[0].oauth_connected = true;
  db.channels[0].oauth_refresh_token_enc = 'v1:secret_iv:secret_tag:secret_cipher';

  const state = getChannelScopedState(db, db.channels[0].id);
  assert.equal(state.channel.oauth_connected, true);
  assert.equal('oauth_refresh_token_enc' in state.channel, false);
  for (const ch of state.channels) {
    assert.equal('oauth_refresh_token_enc' in ch, false);
  }
});

test('expandIdeaRecordToSpec converts pending idea into spec_ready SpecRecord', () => {
  const db = structuredClone(createSeedDatabase());
  const ch = db.channels[0];
  const syntheticIdeaId = 'idea-hermetic-test';
  db.ideas.unshift({
    id: syntheticIdeaId,
    channel_id: ch.id,
    batch_id: 'batch-test',
    status: 'pending',
    spec_id: null,
    created_at: new Date().toISOString(),
    idea: {
      idea_key: 'hermetic-pentagon-test',
      channel_slug: ch.slug,
      mechanic: 'melody-bounce',
      arena: 'polygon',
      rule: 'speed-up',
      music_piece: 'pd:canon-in-d',
      hook_style: 'mystery',
      hook_line: 'Can you guess this melody before 3x speed?',
      title_candidates: ['Can You Guess This Melody Before 3x Speed?'],
      payoff: 'Clean resolution on beat 32',
      series: null,
      novelty_notes: 'Hermetic test fixture',
    },
  });

  const spec = expandIdeaRecordToSpec(db, syntheticIdeaId);
  const updatedIdea = db.ideas.find((i) => i.id === syntheticIdeaId)!;
  assert.equal(spec.status, 'spec_ready');
  assert.equal(spec.channel_id, ch.id);
  assert.equal(updatedIdea.status, 'expanded');
  assert.equal(updatedIdea.spec_id, spec.id);
});

test('runCronTick processes queued jobs past run_at', () => {
  const db = structuredClone(createSeedDatabase());
  const pastIso = new Date(Date.now() - 60_000).toISOString();
  db.jobs.unshift({
    id: 'job-test-cron',
    channel_id: db.channels[0].id,
    type: 'sync_videos',
    status: 'queued',
    attempts: 0,
    max_attempts: 3,
    idempotency_key: 'test-cron-key',
    run_at: pastIso,
    payload: {},
    created_at: pastIso,
    updated_at: pastIso,
  });

  const summary = runCronTick(db, new Date());
  assert.ok(summary.processedJobs >= 1);
  const job = db.jobs.find((j) => j.id === 'job-test-cron');
  assert.equal(job?.status, 'completed');
});

test('idempotentUploadVideo recovers from 90% network drop without duplicate YouTube IDs', () => {
  const db = structuredClone(createSeedDatabase());
  const ch = db.channels.find((c) => c.id === 'ch-physics-music')!;
  ch.api_audit_verified = true;

  const vid = db.videos[0];
  vid.yt_video_id = null;
  vid.state = 'scheduled';

  const dropRes = idempotentUploadVideo(db, vid.id, true);
  assert.equal(dropRes.video.state, 'failed');
  assert.ok(dropRes.video.yt_video_id);
  const firstYtId = dropRes.video.yt_video_id;

  const retryRes = idempotentUploadVideo(db, vid.id, false);
  assert.equal(retryRes.alreadyExisted, true);
  assert.equal(retryRes.quotaCharged, 0);
  assert.equal(retryRes.video.yt_video_id, firstYtId);
  assert.equal(retryRes.video.state, 'published');
});

test('normalizeAiConfig defaults thinking_level to max and supports anthropic + openai-compatible', () => {
  const def = normalizeAiConfig(undefined);
  assert.equal(def.provider, 'gemini');
  assert.equal(def.thinking_level, 'max');
  assert.equal(def.model, DEFAULT_AI_CONFIG.model);
  assert.ok(def.prompts.specgen_system.length > 20);

  const custom = normalizeAiConfig({
    provider: 'openai-compatible',
    base_url: ' https://api.deepseek.com/v1 ',
    model: 'deepseek-chat',
    thinking_level: 'low',
    prompts: {
      specgen_system: 'Custom SpecGen prompt',
      next_episode: '',
      comment_reply: 'Custom comment prompt',
    },
  });
  assert.equal(custom.provider, 'openai-compatible');
  assert.equal(custom.base_url, 'https://api.deepseek.com/v1');
  assert.equal(custom.model, 'deepseek-chat');
  assert.equal(custom.thinking_level, 'low');
  assert.equal(custom.prompts.specgen_system, 'Custom SpecGen prompt');
  assert.equal(custom.prompts.next_episode, DEFAULT_AI_CONFIG.prompts.next_episode);
  assert.equal(custom.prompts.comment_reply, 'Custom comment prompt');
  assert.equal(custom.prompts.metadata_rewrite, DEFAULT_AI_CONFIG.prompts.metadata_rewrite);

  const claude = normalizeAiConfig({
    provider: 'anthropic',
    base_url: 'https://api.anthropic.com',
    model: 'claude-3-7-sonnet-20250219',
  });
  assert.equal(claude.provider, 'anthropic');
  assert.equal(claude.thinking_level, 'max');
});

test('getServerEnvStatus exposes platform & storage statuses without non-platform token_enc_key', () => {
  const envStatus = getServerEnvStatus();
  assert.equal('token_enc_key' in envStatus, false);
  assert.equal(typeof envStatus.anthropic_key, 'boolean');
  assert.equal(typeof envStatus.s3_credentials, 'boolean');
  assert.equal(typeof envStatus.webdav_credentials, 'boolean');
  assert.equal(typeof envStatus.database_url, 'boolean');
});

test('deleteChannelFromDb supports archive retention vs complete wipe of all records and physical media files', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shorts-ch-del-'));
  try {
    // Case 1: purgeData = false removes channel + profile only, keeps archive
    const dbKeep = structuredClone(createSeedDatabase());
    const targetId = dbKeep.channels[1].id;
    const statsBefore = getChannelDataStats(dbKeep, targetId);
    assert.ok(statsBefore.specs >= 1);

    const keepRes = deleteChannelFromDb(dbKeep, targetId, { purgeData: false, skipDiskCleanup: true });
    assert.equal(keepRes.deletedChannelId, targetId);
    assert.equal(dbKeep.channels.some((c) => c.id === targetId), false);
    assert.equal(dbKeep.specs.some((s) => s.channel_id === targetId), true);

    // Case 2: purgeData = true wipes every table + physical media files cleanly
    const dbPurge = structuredClone(createSeedDatabase());
    dbPurge.storage_config.local_dir = tempRoot;
    const dirs = resolveMediaDirectories(dbPurge.storage_config);

    const syntheticRenderId = 'rnd-purge-test-1';
    const nowIso = new Date().toISOString();
    dbPurge.renders.unshift({
      id: syntheticRenderId,
      channel_id: targetId,
      spec_id: 'spec-purge-test-1',
      template_version: '1.0.0',
      status: 'completed',
      worker: 'local-test',
      started_at: nowIso,
      ended_at: nowIso,
      duration_ms: 2000,
      sim_hash: 'hash-test',
      file_sha256: 'sha-test',
      events: [],
      qa_checks: [],
      qa_passed: true,
      novelty: {
        score: 0.9,
        verdict: 'pass',
        violations: [],
        similarity: { visual_phash_distance: 24, melody_similarity: 0.1, text_jaccard: 0.1 },
        suggested_changes: [],
      },
      remote_url: null,
    });
    const otherRender = dbPurge.renders.find((r) => r.channel_id !== targetId);

    const targetMp4 = path.join(dirs.rendersDir, `${syntheticRenderId}.mp4`);
    const targetCache = path.join(dirs.cacheDir, `${syntheticRenderId}.json`);
    fs.writeFileSync(targetMp4, Buffer.alloc(1024, 9));
    fs.writeFileSync(targetCache, '{"tmp":1}', 'utf8');

    const otherMp4 = otherRender ? path.join(dirs.rendersDir, `${otherRender.id}.mp4`) : null;
    if (otherMp4) fs.writeFileSync(otherMp4, Buffer.alloc(512, 7));

    const purgeRes = deleteChannelFromDb(dbPurge, targetId, { purgeData: true });
    assert.equal(purgeRes.deletedFiles, 2);
    assert.equal(fs.existsSync(targetMp4), false);
    assert.equal(fs.existsSync(targetCache), false);
    if (otherMp4) assert.equal(fs.existsSync(otherMp4), true);

    assert.equal(dbPurge.channels.some((c) => c.id === targetId), false);
    assert.equal(dbPurge.profiles.some((p) => p.channel_id === targetId), false);
    assert.equal(dbPurge.ideas.some((i) => i.channel_id === targetId), false);
    assert.equal(dbPurge.specs.some((s) => s.channel_id === targetId), false);
    assert.equal(dbPurge.renders.some((r) => r.channel_id === targetId), false);
    assert.equal(dbPurge.videos.some((v) => v.channel_id === targetId), false);
    assert.equal(dbPurge.remote_videos.some((v) => v.channel_id === targetId), false);
    assert.equal(dbPurge.comments.some((c) => c.channel_id === targetId), false);
    assert.equal(dbPurge.jobs.some((j) => j.channel_id === targetId), false);

    // Deleting the last remaining channel must throw cleanly
    assert.throws(() => deleteChannelFromDb(dbPurge, dbPurge.channels[0].id, { purgeData: true }));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('enqueueWorkbenchItems supports in_review pipeline entry, promotion to scheduled, and preserves workbench_meta on retry', () => {
  const db = structuredClone(createSeedDatabase());
  const ch = db.channels[0];
  const sampleItem = {
    id: 'lorenz-test-01',
    baseId: 'lorenz-test-01',
    engine: 'lorenz',
    params: { sigma: 10, rho: 28, beta: 2.667 },
    seed: 123456,
    theme: 2,
    category: 'math',
    catLabel: '📐 数学图形',
    title: 'Lorenz Attractor Butterfly Effect',
    hook: 'Chaos that never repeats',
    description: 'Math visualization',
    tags: ['math', 'chaos'],
    filename: 'lorenz-test-01',
    durationSec: 22,
  };

  const reviewEnq = enqueueWorkbenchItems(db, ch.id, [sampleItem], { autoSchedule: false });
  assert.equal(reviewEnq.createdCount, 1);
  assert.equal(reviewEnq.entries[0].videoId, null);

  const specRec = db.specs.find((s) => s.id === reviewEnq.entries[0].specId)!;
  assert.equal(specRec.status, 'in_review');

  const retriedRender = executeRenderForSpec(db, specRec.id);
  assert.equal(retriedRender.worker, 'browser-workbench');
  assert.equal(retriedRender.workbench_meta?.engine, 'lorenz');
  assert.equal(retriedRender.media_ready, false);

  const promoteEnq = enqueueWorkbenchItems(db, ch.id, [sampleItem], { autoSchedule: true });
  assert.equal(promoteEnq.createdCount, 1);
  assert.ok(promoteEnq.entries[0].videoId);
  assert.equal(specRec.status, 'scheduled');

  // Adding a second identical-engine/theme/title item on the same channel triggers real novelty checks instead of a hardcoded 95
  const cloneItem = {
    ...sampleItem,
    id: 'lorenz-test-02',
    baseId: 'lorenz-test-02',
    filename: 'lorenz-test-02',
  };
  const dupEnq = enqueueWorkbenchItems(db, ch.id, [cloneItem], { autoSchedule: false });
  assert.equal(dupEnq.createdCount, 1);
  const dupRender = db.renders.find((r) => r.id === dupEnq.entries[0].renderId)!;
  assert.ok(dupRender.novelty.score < 95, `Expected real lowered novelty score for duplicate item, got ${dupRender.novelty.score}`);
  assert.ok(dupRender.novelty.violations.length > 0 || dupRender.novelty.verdict !== 'pass');
});

test('updateSpecCreative updates Workbench params, tempoScale, voice, invalidates stale media_ready, and updates Native Studio specs', () => {
  const db = structuredClone(createSeedDatabase());
  const ch = db.channels[0];

  // 1) Workbench spec path
  const wbRes = enqueueWorkbenchItems(
    db,
    ch.id,
    [
      {
        id: 'hop-tune-01',
        baseId: 'hop-tune-01',
        engine: 'hop',
        params: { song: 'canon', voice: 'marimba', tempoScale: 1, echo: true },
        seed: 55555,
        theme: 0,
        category: 'music',
        catLabel: '🎵 旋律弹跳',
        title: 'Canon Hop Original',
        hook: 'Wait for the drop',
        description: 'Canon hop test',
        tags: ['music', 'canon'],
        filename: 'hop-tune-01',
        durationSec: 26,
      },
    ],
    { autoSchedule: false }
  );
  const wbSpecId = wbRes.entries[0].specId;
  const wbRender = db.renders.find((r) => r.id === wbRes.entries[0].renderId)!;
  wbRender.media_ready = true;
  const prevHash = wbRender.file_sha256;

  const updatedWb = updateSpecCreative(db, wbSpecId, {
    title: 'Turkish March 1.5x Hop',
    hookLine: '1.5x Speed Celesta',
    theme: 2,
    seed: 77777,
    paramsPatch: { tempoScale: 1.5, songId: 'turkish', voice: 'celesta', echo: false },
  });

  const wbParams = updatedWb.render?.workbench_meta?.params as Record<string, unknown>;
  assert.equal(updatedWb.spec.spec.publish.title, 'Turkish March 1.5x Hop');
  assert.equal(updatedWb.spec.spec.concept.hook_line, '1.5x Speed Celesta');
  assert.equal(updatedWb.spec.spec.audio.music?.tempo_bpm, 162);
  assert.equal(updatedWb.spec.spec.axes.instrument, 'celesta');
  assert.equal(updatedWb.render?.workbench_meta?.theme, 2);
  assert.equal(updatedWb.render?.workbench_meta?.seed, 77777);
  assert.equal(wbParams?.tempoScale, 1.5);
  assert.equal(wbParams?.voice, 'celesta');
  assert.equal(wbParams?.echo, false);
  assert.equal(updatedWb.render?.media_ready, false);
  assert.notEqual(updatedWb.render?.file_sha256, prevHash);

  // 2) Native Studio spec path
  const nativeSpec = db.specs.find((s) => !db.renders.some((r) => r.spec_id === s.id && r.workbench_meta));
  assert.ok(nativeSpec, 'Expected at least one native spec in default database');
  const nextMelody = db.melodies[1]?.id ?? db.melodies[0]?.id ?? 'pd:canon-in-d';
  const prevRendersCount = db.renders.filter((r) => r.spec_id === nativeSpec.id).length;

  const updatedNative = updateSpecCreative(db, nativeSpec.id, {
    title: 'Native Kalimba 148 BPM Edition',
    audioPatch: {
      tempoBpm: 148,
      instrument: 'kalimba',
      melodyId: nextMelody,
      transpose: 2,
      reverb: 0,
    },
    motionSpeedScale: 1.25,
    paletteFamily: 'warm',
  });

  assert.equal(updatedNative.spec.spec.publish.title, 'Native Kalimba 148 BPM Edition');
  assert.equal(updatedNative.spec.spec.audio.music?.tempo_bpm, 148);
  assert.equal(updatedNative.spec.spec.audio.music?.instrument, 'kalimba');
  assert.equal(updatedNative.spec.spec.audio.music?.transpose, 2);
  assert.equal(updatedNative.spec.spec.audio.music?.reverb, 0);
  assert.equal(updatedNative.spec.spec.axes.instrument, 'kalimba');
  assert.equal(updatedNative.spec.spec.axes.palette_family, 'warm');
  assert.ok(db.renders.filter((r) => r.spec_id === nativeSpec.id).length >= prevRendersCount + 1);
});

test('pruneStaleMockRemoteVideos strips YT_* seed rows only on channels with real videos', () => {
  const db = structuredClone(createSeedDatabase());
  const mockA = { ...db.remote_videos[0], channel_id: 'ch-physics-music', yt_video_id: 'YT_MOCK_01' };
  const realA = { ...db.remote_videos[0], channel_id: 'ch-physics-music', yt_video_id: 'RealAbc12345' };
  const mockB = { ...db.remote_videos[0], channel_id: 'ch-algo-sounds', yt_video_id: 'YT_MOCK_02' };

  const pruned = pruneStaleMockRemoteVideos([mockA, realA, mockB]);
  assert.equal(pruned.some((v) => v.yt_video_id === 'YT_MOCK_01'), false);
  assert.equal(pruned.some((v) => v.yt_video_id === 'RealAbc12345'), true);
  assert.equal(pruned.some((v) => v.yt_video_id === 'YT_MOCK_02'), true);
});

test('setWorkbenchPublishedLink persists and deletes manual baseId publish marks', () => {
  const db = structuredClone(createSeedDatabase());
  const cid = db.channels[0].id;
  setWorkbenchPublishedLink(db, {
    channelId: cid,
    baseId: 'rain-elise~v2',
    published: true,
    ytVideoId: 'YtElise999',
    remoteTitle: 'Für Elise Rain',
  });
  assert.equal(db.workbench_links?.[cid]?.['rain-elise']?.yt_video_id, 'YtElise999');

  setWorkbenchPublishedLink(db, {
    channelId: cid,
    baseId: 'rain-elise',
    published: false,
  });
  assert.equal(db.workbench_links?.[cid]?.['rain-elise'], undefined);
});

test('mergeWorkspaceSnapshot supports dryRun preview, deduplicates specs/videos/remotes, and protects local OAuth & secrets', () => {
  const targetDb = structuredClone(createSeedDatabase());
  const chTarget = targetDb.channels[0];
  chTarget.oauth_connected = true;
  chTarget.oauth_refresh_token_enc = 'v1:local-encrypted-token-keep-me';
  targetDb.secrets = { youtube_api_key: 'local-yt-key-preserve' };

  // Seed one scheduled spec + video on target that is published in incoming snapshot
  const enq = enqueueWorkbenchItems(
    targetDb,
    chTarget.id,
    [
      {
        id: 'pendwave-mk2-16-28',
        baseId: 'pendwave-mk2-16-28',
        engine: 'pendwave',
        params: { n: 16, T: 28, K: 18 },
        seed: 4242,
        theme: 4,
        category: 'phys',
        catLabel: '谐波钟摆',
        title: '16 Pendulums. One Secret Moment at 28.0s',
        hook: '16 pendulums · sync @ 28s',
        description: 'desc',
        tags: ['pendulum'],
        filename: 'pendwave-mk2-16-28',
        durationSec: 28,
      },
    ],
    { autoSchedule: true }
  );
  const existingSpec = targetDb.specs.find((s) => s.id === enq.entries[0].specId)!;
  const existingVid = targetDb.videos.find((v) => v.id === enq.entries[0].videoId)!;
  assert.equal(existingSpec.status, 'scheduled');

  // Create an incoming snapshot from another environment
  const incomingDb = structuredClone(createSeedDatabase());
  const chIncoming = incomingDb.channels[0];
  // Pretend incoming had different OAuth/secret values that MUST NOT overwrite target
  chIncoming.oauth_connected = false;
  chIncoming.oauth_refresh_token_enc = 'v1:incoming-bad-token';
  incomingDb.secrets = { youtube_api_key: 'incoming-overwrite-attempt' };

  // Same workbench spec with promoted status + published video
  const promotedSpec = structuredClone(existingSpec);
  promotedSpec.id = 'spec-from-prod-env';
  promotedSpec.status = 'published';
  promotedSpec.updated_at = '2026-11-30T00:00:00Z';

  const promotedVideo = structuredClone(existingVid);
  promotedVideo.id = 'vid-from-prod-env';
  promotedVideo.spec_id = promotedSpec.id;
  promotedVideo.state = 'published';
  promotedVideo.yt_video_id = 'ProdPublished01';
  promotedVideo.published_at = '2026-11-29T18:00:00Z';

  // Brand-new spec in incoming
  const brandNewEnq = enqueueWorkbenchItems(
    incomingDb,
    chIncoming.id,
    [
      {
        id: 'dpend-60-tips',
        baseId: 'dpend-60-tips',
        engine: 'dpend',
        params: { n: 60, mode: 'tips', dur: 24 },
        seed: 9191,
        theme: 2,
        category: 'phys',
        catLabel: '双摆混沌',
        title: '60 Double Pendulums Butterfly Effect',
        hook: 'Spot when sync shatters',
        description: 'chaos',
        tags: ['chaos'],
        filename: 'dpend-60-tips',
        durationSec: 24,
      },
    ],
    { autoSchedule: false }
  );
  const brandNewSpec = incomingDb.specs.find((s) => s.id === brandNewEnq.entries[0].specId)!;

  // Authentic CSV retention row + new remote video + manual link
  targetDb.remote_videos = [
    {
      id: 'rv-local-est',
      channel_id: chTarget.id,
      yt_video_id: 'RealVidCsv1',
      title: 'Existing Real Video',
      published_at: '2026-11-20T00:00:00Z',
      privacy: 'public',
      duration_sec: 22,
      is_legacy: false,
      series_tag: 'default',
      views: 1000,
      engaged_views: 500,
      avg_view_pct: 80,
      avg_view_sec: 18,
      stayed_to_watch_pct: 42,
      stayed_is_estimated: true,
      likes: 20,
      comments: 1,
      shares: 1,
      subs_gained: 2,
      subs_lost: 0,
      watch_hours: 4,
      last_synced: '2026-11-25T00:00:00Z',
    },
  ];
  incomingDb.remote_videos = [
    {
      ...targetDb.remote_videos[0],
      id: 'rv-inc-csv',
      views: 2400,
      stayed_to_watch_pct: 55.4,
      stayed_is_estimated: false,
      engaged_views: 1330,
    },
    {
      ...targetDb.remote_videos[0],
      id: 'rv-inc-new',
      yt_video_id: 'RealVidBrandNew2',
      title: 'Brand New Remote Video',
      views: 850,
    },
  ];
  incomingDb.specs = [promotedSpec, brandNewSpec];
  incomingDb.videos = [promotedVideo];
  incomingDb.workbench_links = {
    [chIncoming.id]: {
      'orbits-10-20': {
        base_id: 'orbits-10-20',
        yt_video_id: 'OrbTen20',
        marked_at: '2026-11-29T10:00:00Z',
      },
    },
  };

  // 1) Dry run must NOT mutate targetDb
  const specCountBefore = targetDb.specs.length;
  const dryRes = mergeWorkspaceSnapshot(targetDb, incomingDb, { dryRun: true });
  assert.equal(dryRes.summary.dry_run, true);
  assert.equal(dryRes.summary.addedSpecs, 1);
  assert.equal(dryRes.summary.updatedSpecs, 1);
  assert.equal(dryRes.summary.updatedVideos, 1);
  assert.equal(dryRes.summary.addedRemoteVideos, 1);
  assert.equal(dryRes.summary.updatedRemoteVideos, 1);
  assert.equal(dryRes.summary.addedManualLinks, 1);
  assert.equal(targetDb.specs.length, specCountBefore);
  assert.equal(existingSpec.status, 'scheduled');

  // 2) Apply merge
  const applyRes = mergeWorkspaceSnapshot(targetDb, incomingDb, { dryRun: false });
  assert.equal(applyRes.summary.dry_run, false);
  assert.equal(existingSpec.status, 'published');
  assert.equal(existingVid.state, 'published');
  assert.equal(existingVid.yt_video_id, 'ProdPublished01');
  assert.ok(targetDb.specs.some((s) => s.workbench_id === 'dpend-60-tips'));
  assert.equal(targetDb.workbench_links?.[chTarget.id]?.['orbits-10-20']?.yt_video_id, 'OrbTen20');

  const upgradedRemote = targetDb.remote_videos.find((r) => r.yt_video_id === 'RealVidCsv1')!;
  assert.equal(upgradedRemote.stayed_is_estimated, false);
  assert.equal(upgradedRemote.stayed_to_watch_pct, 55.4);
  assert.equal(upgradedRemote.views, 2400);
  assert.ok(targetDb.remote_videos.some((r) => r.yt_video_id === 'RealVidBrandNew2'));

  // Local secrets & OAuth strictly protected
  assert.equal(chTarget.oauth_connected, true);
  assert.equal(chTarget.oauth_refresh_token_enc, 'v1:local-encrypted-token-keep-me');
  assert.equal(targetDb.secrets?.youtube_api_key, 'local-yt-key-preserve');

  // 3) Re-importing the exact same snapshot is idempotent (0 new/updated duplicates)
  const repeatRes = mergeWorkspaceSnapshot(targetDb, incomingDb, { dryRun: true });
  assert.equal(repeatRes.summary.addedSpecs, 0);
  assert.equal(repeatRes.summary.updatedSpecs, 0);
  assert.equal(repeatRes.summary.addedVideos, 0);
  assert.equal(repeatRes.summary.updatedVideos, 0);
  assert.equal(repeatRes.summary.addedRemoteVideos, 0);
  assert.equal(repeatRes.summary.updatedRemoteVideos, 0);
  assert.equal(repeatRes.summary.addedManualLinks, 0);
});

test('deleteRenderCascade reverts parent spec status to spec_ready when no renders or published videos remain', () => {
  const db = structuredClone(createSeedDatabase());
  const ch = db.channels[0];
  const enq = enqueueWorkbenchItems(
    db,
    ch.id,
    [
      {
        id: 'orb-cascade-01',
        baseId: 'orb-cascade-01',
        engine: 'orbits',
        params: { count: 12 },
        seed: 7171,
        theme: 1,
        category: 'phys',
        catLabel: '引力轨道',
        title: '12 Orbits Phase Cascade Test',
        hook: 'Orbits align',
        description: 'test',
        tags: ['orbits'],
        filename: 'orb-cascade-01',
        durationSec: 25,
      },
    ],
    { autoSchedule: true }
  );
  const specId = enq.entries[0].specId;
  const renderId = enq.entries[0].renderId;
  const spec = db.specs.find((s) => s.id === specId)!;
  assert.equal(spec.status, 'scheduled');

  deleteRenderCascade(db, renderId, { skipDiskCleanup: true });
  assert.equal(spec.status, 'spec_ready');
  assert.equal(db.renders.some((r) => r.id === renderId), false);
  assert.equal(db.videos.some((v) => v.render_id === renderId), false);
});

test('mergeWorkspaceSnapshot propagates newer spec creative updates, render workbench_meta, compilation yt_video_id, and stays idempotent', () => {
  const targetDb = structuredClone(createSeedDatabase());
  const ch = targetDb.channels[0];
  const enq = enqueueWorkbenchItems(
    targetDb,
    ch.id,
    [
      {
        id: 'hop-sync-01',
        baseId: 'hop-sync-01',
        engine: 'hop',
        params: { song: 'canon', voice: 'marimba', tempoScale: 1 },
        seed: 1001,
        theme: 0,
        category: 'music',
        catLabel: '🎵 旋律弹跳',
        title: 'Original Canon Title',
        hook: 'Original hook',
        description: 'Original desc',
        tags: ['music'],
        filename: 'hop-sync-01',
        durationSec: 26,
      },
    ],
    { autoSchedule: true }
  );
  const targetSpec = targetDb.specs.find((s) => s.id === enq.entries[0].specId)!;
  const targetRender = targetDb.renders.find((r) => r.id === enq.entries[0].renderId)!;
  const targetVid = targetDb.videos.find((v) => v.id === enq.entries[0].videoId)!;
  targetRender.media_ready = true;
  targetSpec.updated_at = '2026-11-28T00:00:00.000Z';
  targetRender.ended_at = '2026-11-28T00:05:00.000Z';

  targetDb.compilations = [
    {
      id: 'comp-sync-1',
      channel_id: ch.id,
      title: 'Physics Compilation Vol 1',
      aspect: '16:9',
      render_ids: [targetRender.id],
      duration_sec: 180,
      chapters: [],
      description_text: 'desc',
      yt_video_id: null,
      published_at: null,
      created_at: '2026-11-28T00:00:00.000Z',
    },
  ];

  // Clone into incoming and apply newer edits
  const incomingDb = structuredClone(targetDb);
  const incSpec = incomingDb.specs.find((s) => s.id === targetSpec.id)!;
  incSpec.spec.publish.title = 'Updated Canon 1.5x Title';
  incSpec.spec.publish.first_comment = 'Updated pinned question!';
  incSpec.spec_hash = 'hash-updated-canon-v2';
  incSpec.updated_at = '2026-12-01T10:00:00.000Z';

  const incRender = incomingDb.renders.find((r) => r.id === targetRender.id)!;
  incRender.sim_hash = 'sim-updated-v2';
  incRender.file_sha256 = 'sha-updated-v2';
  incRender.ended_at = '2026-12-01T10:05:00.000Z';
  if (incRender.workbench_meta) {
    incRender.workbench_meta.params = { song: 'canon', voice: 'celesta', tempoScale: 1.5 };
  }

  const incVid = incomingDb.videos.find((v) => v.id === targetVid.id)!;
  incVid.title = 'Updated Canon 1.5x Title';
  incVid.first_comment = 'Updated pinned question!';

  incomingDb.compilations[0].yt_video_id = 'CompYtPub123';
  incomingDb.compilations[0].published_at = '2026-12-01T11:00:00.000Z';

  const res = mergeWorkspaceSnapshot(targetDb, incomingDb, { dryRun: false });
  assert.ok(res.summary.updatedSpecs >= 1);
  assert.ok(res.summary.updatedSpecsPreview?.some((s) => s.id === targetSpec.id && s.title === 'Updated Canon 1.5x Title'));
  assert.equal(targetSpec.spec.publish.title, 'Updated Canon 1.5x Title');
  assert.equal(targetSpec.spec_hash, 'hash-updated-canon-v2');
  assert.equal(targetVid.title, 'Updated Canon 1.5x Title');
  assert.equal(targetVid.first_comment, 'Updated pinned question!');
  assert.equal((targetRender.workbench_meta?.params as Record<string, unknown>)?.voice, 'celesta');
  assert.equal(targetRender.media_ready, false);
  assert.equal(targetDb.compilations[0].yt_video_id, 'CompYtPub123');

  // Re-importing the exact same snapshot is idempotent
  const repeat = mergeWorkspaceSnapshot(targetDb, incomingDb, { dryRun: true });
  assert.equal(repeat.summary.updatedSpecs, 0);
  assert.equal(repeat.summary.updatedVideos, 0);
  assert.equal(repeat.summary.addedSpecs, 0);
});

test('reopenRejectedSpec and updateSpecCreative restore rejected specs and sync dur param to duration_sec', () => {
  const db = structuredClone(createSeedDatabase());
  const ch = db.channels[0];
  const enq = enqueueWorkbenchItems(
    db,
    ch.id,
    [
      {
        id: 'rps-2bb0-test',
        baseId: 'rps-arena-60',
        engine: 'rps',
        params: { perFaction: 20, dur: 28, scale: 1, voice: 'marimba' },
        seed: 1898079907,
        theme: 0,
        category: 'battle',
        catLabel: '⚔️ 三方阵营混战',
        title: '60 RPS Agents Battle for Total Dominance',
        hook: '20 each',
        description: 'test desc',
        tags: ['rps'],
        filename: 'rps-2bb0-test',
        durationSec: 28,
      },
    ],
    { autoSchedule: false },
  );

  const specId = enq.entries[0].specId;
  const specRec = db.specs.find((s) => s.id === specId)!;
  specRec.status = 'rejected';

  // Explicit reopen works cleanly even before creative edits
  const reopenedOnly = reopenRejectedSpec(db, specId);
  assert.equal(reopenedOnly.spec.status, 'in_review');

  // Re-reject, then save creative edits with updated dur=18 -> should reopen to in_review & update duration_sec
  specRec.status = 'rejected';
  const updated = updateSpecCreative(db, specId, {
    paramsPatch: { dur: 18, perFaction: 24 },
  });
  assert.equal(updated.spec.status, 'in_review');
  assert.equal(updated.spec.spec.format.duration_sec, 18);
  assert.equal(updated.render?.workbench_meta?.duration_sec, 18);
  assert.equal(
    (updated.render?.workbench_meta?.params as Record<string, unknown>)?.dur,
    18,
  );
  assert.equal(
    (updated.render?.workbench_meta?.params as Record<string, unknown>)?.perFaction,
    24,
  );
});

test('getChannelScopedState returns newest audit_log entries first even when >30 historical Nov 14 logs exist', () => {
  const db = structuredClone(createSeedDatabase());
  const chId = db.channels[0].id;
  for (let i = 0; i < 40; i++) {
    db.audit_log.push({
      id: `aud-old-${i}`,
      channel_id: chId,
      actor: 'seed',
      action: 'render_completed',
      entity: `rnd-old-${i}`,
      payload: {},
      at: `2026-11-14T0${Math.floor(i / 10)}:${String(i % 10).padStart(2, '0')}:00.000Z`,
    });
  }
  db.audit_log.unshift({
    id: 'aud-today-latest',
    channel_id: chId,
    actor: 'operator@shorts-studio',
    action: 'channel_manual_synced',
    entity: `channel:${chId}`,
    payload: { syncedCount: 53 },
    at: '2026-12-05T09:30:00.000Z',
  });

  const state = getChannelScopedState(db, chId);
  assert.equal(state.audit_log[0]?.id, 'aud-today-latest');
  assert.equal(state.audit_log[0]?.at, '2026-12-05T09:30:00.000Z');
});

test('buildNoveltyHistoryForChannel ignores rejected/draft specs and recomputePendingRenderNovelty heals stale 69-point warns', () => {
  const db = structuredClone(createSeedDatabase());
  const ch = db.channels[0];
  const now = new Date().toISOString();

  // Add a rejected spec and an unscheduled spec_ready draft on the same day
  const rejSpec = structuredClone(db.specs[0]);
  rejSpec.id = 'spec-rejected-1';
  rejSpec.status = 'rejected';
  rejSpec.created_at = now;
  rejSpec.spec = structuredClone(rejSpec.spec);
  rejSpec.spec.publish.title = 'Rejected Pendulum Video One';
  rejSpec.spec.axes.music_piece = 'pd:ode-to-joy';
  db.specs.unshift(rejSpec);

  const draftSpec = structuredClone(db.specs[0]);
  draftSpec.id = 'spec-draft-1';
  draftSpec.status = 'spec_ready';
  draftSpec.created_at = now;
  draftSpec.spec = structuredClone(draftSpec.spec);
  draftSpec.spec.publish.title = 'Unscheduled Draft Video Two';
  draftSpec.spec.axes.music_piece = 'pd:fur-elise';
  db.specs.unshift(draftSpec);

  const { channelHistory } = buildNoveltyHistoryForChannel(db, ch.id);
  assert.ok(!channelHistory.some((h) => h.spec_id === 'spec-rejected-1'));
  assert.ok(!channelHistory.some((h) => h.spec_id === 'spec-draft-1'));

  // Simulate a stale in_review render stuck at 69 warn from the old buggy history
  const targetRender = db.renders.find((r) => r.channel_id === ch.id);
  assert.ok(targetRender);
  const targetSpec = db.specs.find((s) => s.id === targetRender.spec_id)!;
  targetSpec.status = 'in_review';
  targetRender.novelty = {
    score: 69,
    verdict: 'warn',
    violations: [{ rule: 'R6_CHANNEL_DAILY_CAP', severity: 'warn', message: 'stale cap warning' }],
    similarity: { visual_phash_distance: 40, melody_similarity: 0, text_jaccard: 0.2 },
    suggested_changes: [],
  };

  const fixedCount = recomputePendingRenderNovelty(db, ch.id);
  assert.ok(fixedCount >= 1);
  assert.ok(targetRender.novelty.score > 69, `Expected healed score > 69, got ${targetRender.novelty.score}`);
  assert.ok(!targetRender.novelty.violations.some((v) => v.rule === 'R6_CHANNEL_DAILY_CAP'));
});




