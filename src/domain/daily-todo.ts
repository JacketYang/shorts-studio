import type {
  CommentRecord,
  CompilationRecord,
  RemoteVideo,
  RenderRecord,
  SpecRecord,
  VideoRecord,
} from './types.ts';
import { isOwnerAuthoredComment } from './reconcile-local.ts';
import { buildGateAActionPlan } from './strategy.ts';
import { normalizeTitleKey } from '../workbench/reconcile.ts';

export interface DailyTodoPublishItem {
  kind: 'scheduled_video' | 'failed_video' | 'recommended_review' | 'recommended_render';
  id: string;
  specId: string;
  renderId: string | null;
  title: string;
  scheduledAt: string | null;
  scheduledToday: boolean;
  overdue: boolean;
  mediaReady: boolean;
  privacy: 'public' | 'unlisted' | 'private';
  reasonZh: string;
  targetTab: 'calendar' | 'review' | 'studio';
  targetIntent?: string;
  ctaLabelZh: string;
  done: boolean;
}

export interface DailyTodoCommentItem {
  id: string;
  author: string;
  videoTitle: string;
  text: string;
  createdAt: string;
  priorityScore: number;
  isReplyToFirstComment: boolean;
  isQuestion: boolean;
  isSpamSuspect: boolean;
  localReply: string;
  defaultReply: string;
  hasAiDraft: boolean;
  intentTagZh: string;
}

export interface DailyTodoOpsItem {
  id: string;
  done: boolean;
  checkMode: 'auto' | 'manual';
  priority: 'P1' | 'P2' | 'P3';
  badgeZh: string;
  titleZh: string;
  detailZh: string;
  targetTab: 'studio' | 'review' | 'videos' | 'comments' | 'calendar' | 'workbench';
  targetIntent?: string;
  ctaLabelZh: string;
}

export interface DailyTodoPlan {
  dateUtc8: string;
  totalCount: number;
  completedCount: number;
  pendingCount: number;
  publishedToday: Array<{
    id: string;
    title: string;
    ytVideoId: string | null;
    publishedAt: string | null;
    kind?: 'video' | 'compilation';
    aspect?: '16:9' | '9:16';
    privacy?: 'public' | 'unlisted' | 'private';
    scheduledAt?: string | null;
  }>;
  publishItems: DailyTodoPublishItem[];
  commentItems: DailyTodoCommentItem[];
  totalInboxComments: number;
  opsItems: DailyTodoOpsItem[];
}

const UTC8_OFFSET_MS = 8 * 3600_000;

export function toUtc8DateKey(input: string | number | Date): string {
  const ms =
    typeof input === 'number'
      ? input
      : input instanceof Date
        ? input.getTime()
        : Date.parse(input);
  if (!Number.isFinite(ms)) return '';
  const shifted = new Date(ms + UTC8_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function buildDeterministicCommentReply(
  comment: Pick<CommentRecord, 'author' | 'text' | 'video_title'>
): { text: string; intentTagZh: string } {
  const raw = (comment.text || '').trim();
  const lower = raw.toLowerCase();
  const title = (comment.video_title || '').trim();

  const mentionedSong =
    /canon/i.test(title) ? 'Canon in D'
      : /elise/i.test(title) ? 'Fur Elise'
        : /ode to joy/i.test(title) ? 'Ode to Joy'
          : /turkish/i.test(title) ? 'Turkish March'
            : /nocturne/i.test(title) ? 'Chopin Nocturne'
              : /vivaldi|spring/i.test(title) ? 'Vivaldi Spring'
                : null;

  if (/\?|song|piece|music|melody|name of/i.test(lower)) {
    if (mentionedSong && /song|piece|music|melody|name/i.test(lower)) {
      return {
        text: `It's ${mentionedSong}, mapped note-for-note to the simulation timing! Which classical piece should we simulate next?`,
        intentTagZh: '询问曲目',
      };
    }
    if (/how|code|python|program|engine|made|software|app|simulate/i.test(lower)) {
      return {
        text: 'Built with a deterministic physics & Web Audio simulation engine so every hit triggers the exact note in real time. What setup should we test next?',
        intentTagZh: '询问制作',
      };
    }
    return {
      text: 'Glad you spotted that! Every parameter is driven deterministically frame-by-frame—drop a suggestion if you want a sequel with more elements or a faster tempo!',
      intentTagZh: '互动提问',
    };
  }

  if (/\b\d+:\d{2}\b|second|ending|end\b|align|sync|moment|when they/i.test(lower)) {
    return {
      text: 'That alignment moment is my favorite part too—watching everything snap back into phase never gets old. Should we try 2x speed or double the count next?',
      intentTagZh: '高光时刻',
    };
  }

  if (/more|part 2|sequel|next|try|do\s+\d+|faster|bigger/i.test(lower)) {
    return {
      text: 'On the list for a follow-up! Keep an eye on the next upload—do you prefer faster pacing or longer builds?',
      intentTagZh: '催更/点题',
    };
  }

  if (/satisfying|relax|calm|sleep|love|amazing|cool|insane|wow|awesome|great|goosebumps/i.test(lower)) {
    return {
      text: 'Thank you for watching! If you enjoy the clean audio-visual sync, let me know which pattern or instrument feels most satisfying to you.',
      intentTagZh: '正向夸赞',
    };
  }

  return {
    text: 'Thanks for watching and commenting! Which twist or speed should we run in the next simulation?',
    intentTagZh: '常规互动',
  };
}

export function buildDailyTodoPlan(params: {
  oauthConnected: boolean;
  channelTitle?: string;
  channelHandle?: string;
  lastSyncedAt?: string | null;
  autoSyncEnabled?: boolean;
  remoteVideos: RemoteVideo[];
  specs: SpecRecord[];
  renders: RenderRecord[];
  videos: VideoRecord[];
  compilations: CompilationRecord[];
  comments: CommentRecord[];
  quota: { remaining_units: number; daily_limit: number };
  nowMs?: number;
}): DailyTodoPlan {
  const nowMs = params.nowMs ?? Date.now();
  const dateUtc8 = toUtc8DateKey(nowMs);

  const renderBySpec = new Map<string, RenderRecord>();
  for (const r of params.renders) {
    const prev = renderBySpec.get(r.spec_id);
    if (!prev || (!prev.media_ready && r.media_ready)) {
      renderBySpec.set(r.spec_id, r);
    }
  }

  const publicRemoteByYtId = new Map<string, RemoteVideo>();
  const publicRemoteByTitleKey = new Map<string, RemoteVideo>();
  for (const rv of params.remoteVideos) {
    if (rv.is_legacy || rv.yt_video_id.startsWith('YT_')) continue;
    if (rv.privacy !== 'public' && rv.privacy !== 'unlisted') continue;
    publicRemoteByYtId.set(rv.yt_video_id, rv);
    const k = normalizeTitleKey(rv.title);
    if (k && !publicRemoteByTitleKey.has(k)) {
      publicRemoteByTitleKey.set(k, rv);
    }
  }

  const findMatchedPublicRemote = (ytId: string | null | undefined, title: string): RemoteVideo | undefined => {
    if (ytId && !ytId.startsWith('YT_') && publicRemoteByYtId.has(ytId)) {
      return publicRemoteByYtId.get(ytId);
    }
    const k = normalizeTitleKey(title);
    return k ? publicRemoteByTitleKey.get(k) : undefined;
  };

  const publishedTodayMap = new Map<
    string,
    {
      id: string;
      title: string;
      ytVideoId: string | null;
      publishedAt: string | null;
      kind?: 'video' | 'compilation';
      aspect?: '16:9' | '9:16';
      privacy?: 'public' | 'unlisted' | 'private';
      scheduledAt?: string | null;
    }
  >();
  const seenPublishedYtIds = new Set<string>();
  for (const v of params.videos) {
    if (v.state === 'withdrawn') continue;
    const matchedRemote = findMatchedPublicRemote(v.yt_video_id, v.title);
    const effectivePublished = v.state === 'published' || Boolean(matchedRemote);
    if (!effectivePublished) continue;
    const pubAt = v.published_at ?? matchedRemote?.published_at ?? v.scheduled_at;
    if (toUtc8DateKey(pubAt) === dateUtc8) {
      const ytId = matchedRemote?.yt_video_id ?? v.yt_video_id;
      if (ytId && !ytId.startsWith('YT_')) seenPublishedYtIds.add(ytId);
      publishedTodayMap.set(v.id, {
        id: v.id,
        title: v.title,
        ytVideoId: ytId,
        publishedAt: pubAt,
        kind: 'video',
        aspect: '9:16',
        privacy: matchedRemote?.privacy ?? v.privacy,
        scheduledAt: v.scheduled_at,
      });
    }
  }
  const compUploadedTodayList: Array<{
    comp: CompilationRecord;
    ytVideoId: string | null;
    privacy: 'public' | 'unlisted' | 'private';
    effectiveAt: string;
  }> = [];
  for (const cmp of params.compilations) {
    const matchedRemote = findMatchedPublicRemote(cmp.yt_video_id, cmp.title);
    const hasRealYt = Boolean(
      (cmp.yt_video_id && !cmp.yt_video_id.startsWith('YT_')) || matchedRemote
    );
    if (!hasRealYt) continue;
    const ytId = matchedRemote?.yt_video_id ?? cmp.yt_video_id ?? null;
    const effectivePrivacy = matchedRemote?.privacy ?? cmp.privacy ?? 'private';
    const effectiveAt =
      cmp.published_at ??
      matchedRemote?.published_at ??
      cmp.uploaded_at ??
      cmp.created_at;
    if (toUtc8DateKey(effectiveAt) === dateUtc8) {
      compUploadedTodayList.push({
        comp: cmp,
        ytVideoId: ytId,
        privacy: effectivePrivacy,
        effectiveAt,
      });
      if (!ytId || !seenPublishedYtIds.has(ytId)) {
        if (ytId) seenPublishedYtIds.add(ytId);
        publishedTodayMap.set(`cmp:${cmp.id}`, {
          id: cmp.id,
          title: cmp.title,
          ytVideoId: ytId,
          publishedAt: effectiveAt,
          kind: 'compilation',
          aspect: cmp.aspect ?? '16:9',
          privacy: effectivePrivacy,
          scheduledAt: cmp.scheduled_at ?? null,
        });
      }
    }
  }
  const publishedToday = Array.from(publishedTodayMap.values());

  // 1. Concrete Videos Scheduled/Pending Today (skip any already confirmed published on synced remote_videos)
  const publishQueueVideos = params.videos
    .filter((v) => {
      if (v.state !== 'scheduled' && v.state !== 'semi_manual_pending' && v.state !== 'failed') {
        return false;
      }
      return !findMatchedPublicRemote(v.yt_video_id, v.title);
    })
    .sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));

  const publishItems: DailyTodoPublishItem[] = [];
  for (const v of publishQueueVideos.slice(0, 4)) {
    const schedDay = toUtc8DateKey(v.scheduled_at);
    const scheduledToday = schedDay === dateUtc8;
    const overdue = Boolean(schedDay && schedDay < dateUtc8) || (Date.parse(v.scheduled_at) <= nowMs);
    const rnd = renderBySpec.get(v.spec_id) ?? params.renders.find((r) => r.id === v.render_id);
    const mediaReady = Boolean(rnd?.media_ready || !rnd?.workbench_meta);
    publishItems.push({
      kind: v.state === 'failed' ? 'failed_video' : 'scheduled_video',
      id: v.id,
      specId: v.spec_id,
      renderId: rnd?.id ?? v.render_id ?? null,
      title: v.title,
      scheduledAt: v.scheduled_at,
      scheduledToday,
      overdue,
      mediaReady,
      privacy: v.privacy,
      reasonZh:
        v.state === 'failed'
          ? '上次上传中断（支持幂等续传，不会重复发）'
          : !mediaReady
            ? '已排期但 MP4 成片未渲染，需先渲染才能上传'
            : v.state === 'semi_manual_pending'
              ? '已生成半手动发布包，可下载/手动上传或直传私享'
              : overdue
                ? '已到排期时间窗口，可直接执行上传发布'
                : '今日计划排期视频，就绪后可按窗口发布',
      targetTab: !mediaReady ? 'studio' : 'calendar',
      targetIntent: !mediaReady ? (rnd ? `render:${rnd.id}` : `spec:${v.spec_id}`) : undefined,
      ctaLabelZh: !mediaReady ? '先渲染 1080p MP4' : v.state === 'failed' ? '断点续传发布' : '前往排期上传',
      done: false,
    });
  }

  // Fallback recommendation if 0 videos queued AND 0 published today
  if (publishItems.length === 0 && publishedToday.length === 0) {
    const inReviewSpecs = params.specs.filter(
      (s) =>
        (s.status === 'in_review' || s.status === 'rendered') &&
        !findMatchedPublicRemote(null, s.spec.publish.title)
    );
    const scoredReview = inReviewSpecs
      .map((s) => {
        const r = renderBySpec.get(s.id);
        const engine = r?.workbench_meta?.engine ?? s.spec.axes.mechanic ?? '';
        const isDrag = engine === 'sorting' || engine === 'plinko' || engine === 'ball-sort';
        const isSweet = s.spec.format.duration_sec >= 20 && s.spec.format.duration_sec <= 32;
        const score =
          (r?.media_ready ? 40 : 0) +
          (isDrag ? -30 : 20) +
          (engine === 'pendwave' || engine === 'rain' || engine === 'hop' || engine === 'canon' ? 25 : 0) +
          (isSweet ? 15 : 0);
        return { s, r, score };
      })
      .sort((a, b) => b.score - a.score);

    if (scoredReview.length > 0) {
      const top = scoredReview[0];
      const mediaReady = Boolean(top.r?.media_ready || !top.r?.workbench_meta);
      publishItems.push({
        kind: 'recommended_review',
        id: top.s.id,
        specId: top.s.id,
        renderId: top.r?.id ?? null,
        title: top.s.spec.publish.title,
        scheduledAt: null,
        scheduledToday: true,
        overdue: false,
        mediaReady,
        privacy: 'public',
        reasonZh: mediaReady
          ? '今日暂无已排期视频，此条已出片在审且命中高留存窗口，建议今天审核通过并排期发布'
          : '今日暂无已排期视频，建议先为这条待审规格渲染 1080p 成片后发布',
        targetTab: mediaReady ? 'review' : 'studio',
        targetIntent: mediaReady ? `spec:${top.s.id}` : top.r ? `render:${top.r.id}` : `spec:${top.s.id}`,
        ctaLabelZh: mediaReady ? '去审核并排期' : '去渲染成片',
        done: false,
      });
    } else {
      const readySpecs = params.specs.filter(
        (s) => s.status === 'spec_ready' && !findMatchedPublicRemote(null, s.spec.publish.title)
      );
      if (readySpecs.length > 0) {
        const topReady = readySpecs[0];
        publishItems.push({
          kind: 'recommended_render',
          id: topReady.id,
          specId: topReady.id,
          renderId: null,
          title: topReady.spec.publish.title,
          scheduledAt: null,
          scheduledToday: true,
          overdue: false,
          mediaReady: false,
          privacy: 'public',
          reasonZh: '当前排期与审核队列均为空，建议先渲染此条创作规格作为今日发布储备',
          targetTab: 'studio',
          targetIntent: `spec:${topReady.id}`,
          ctaLabelZh: '立即渲染这条',
          done: false,
        });
      }
    }
  }

  // 2. Concrete Viewer Comments to Reply Today (Zero-AI deterministic fallback; skips owner's own first-comments)
  const postedFirstSet = new Set<string>();
  for (const v of params.videos) {
    if (v.first_comment?.trim()) {
      postedFirstSet.add(v.first_comment.replace(/\s+/g, ' ').trim().toLowerCase());
    }
  }
  for (const sp of params.specs) {
    if (sp.spec.publish.first_comment?.trim()) {
      postedFirstSet.add(sp.spec.publish.first_comment.replace(/\s+/g, ' ').trim().toLowerCase());
    }
  }

  const inboxComments = params.comments
    .filter((c) => {
      if (c.status !== 'inbox') return false;
      return !isOwnerAuthoredComment({
        author: c.author,
        text: c.text,
        isReplyToFirstComment: c.is_reply_to_first_comment,
        channelTitle: params.channelTitle,
        channelHandle: params.channelHandle,
        postedFirstComments: postedFirstSet,
      });
    })
    .sort((a, b) => b.priority_score - a.priority_score || Date.parse(b.created_at) - Date.parse(a.created_at));

  const commentItems: DailyTodoCommentItem[] = inboxComments.slice(0, 4).map((c) => {
    const isSpamSuspect = c.ai_suggested_action === 'hide';
    const det = buildDeterministicCommentReply(c);
    const aiDraftClean = (c.ai_draft ?? '').trim();
    return {
      id: c.id,
      author: c.author,
      videoTitle: c.video_title || 'Channel Video',
      text: c.text,
      createdAt: c.created_at,
      priorityScore: c.priority_score,
      isReplyToFirstComment: c.is_reply_to_first_comment,
      isQuestion: c.is_question,
      isSpamSuspect,
      localReply: isSpamSuspect ? '' : det.text,
      defaultReply: isSpamSuspect ? '' : aiDraftClean || det.text,
      hasAiDraft: !isSpamSuspect && Boolean(aiDraftClean),
      intentTagZh: isSpamSuspect ? '疑似垃圾' : det.intentTagZh,
    };
  });

  // 3. Operational Checkpoints (Gate A, 16:9 Compilation, Sync Freshness, First Comments)
  const gatePlan = buildGateAActionPlan({
    remoteVideos: params.remoteVideos,
    specs: params.specs,
    renders: params.renders,
    videos: params.videos,
    compilations: params.compilations,
    comments: params.comments,
    nowMs,
  });

  const opsItems: DailyTodoOpsItem[] = [];

  // 3a. Stale sync check (> 10h or never synced)
  const lastSyncMs = params.lastSyncedAt ? Date.parse(params.lastSyncedAt) : NaN;
  const syncAgeHours = Number.isFinite(lastSyncMs) ? (nowMs - lastSyncMs) / 3600_000 : Infinity;
  const syncedToday = Boolean(params.lastSyncedAt && toUtc8DateKey(params.lastSyncedAt) === dateUtc8);
  opsItems.push({
    id: 'sync_channel_metrics',
    done: params.oauthConnected ? syncedToday && syncAgeHours <= 12 : false,
    checkMode: 'auto',
    priority: 'P1',
    badgeZh: syncedToday ? '今日已同步' : '待同步数据',
    titleZh: params.autoSyncEnabled
      ? '频道视频与 Analytics 数据同步检查'
      : '拉取最新频道数据（并建议开启每日 3 次自动同步）',
    detailZh: !params.oauthConnected
      ? '当前尚未连接 YouTube OAuth，仅显示本地缓存数据；前往设置授权后即可自动拉取。'
      : syncedToday
        ? `最近同步距今 ${Math.max(0, Math.round(syncAgeHours))} 小时；数据已用于更新留存权重与今日待办。`
        : '今日尚未同步远端播放/留存数据与观众评论，建议拉取一次以刷新今日优先级。',
    targetTab: 'videos',
    ctaLabelZh: syncedToday ? '查看最新视频数据' : '去同步视频数据',
  });

  // 3b. Unpublished 16:9 Compilation, today's uploaded 16:9 Compilation, or missing 16:9 Compilation
  const unpublishedComp = params.compilations.find(
    (c) => !c.yt_video_id && !findMatchedPublicRemote(null, c.title)
  );
  const uploadedComps = params.compilations.filter((c) =>
    Boolean(c.yt_video_id || findMatchedPublicRemote(null, c.title))
  );
  const latestCompToday = compUploadedTodayList[0];
  if (unpublishedComp) {
    opsItems.push({
      id: 'upload_16x9_compilation',
      done: false,
      checkMode: 'auto',
      priority: 'P1',
      badgeZh: '16:9 合集待上传',
      titleZh: `把已生成的 16:9 横版合集「${unpublishedComp.title}」上传到频道`,
      detailZh: `已有 ${Math.round(unpublishedComp.duration_sec)}s 横版合集尚未发布 YT；上传后将其挂到高播 Shorts 的 Related Video 可同时推进长片数与公开观看时长。`,
      targetTab: 'studio',
      targetIntent: 'native_16x9_comp',
      ctaLabelZh: '去发布 16:9 合集',
    });
  } else if (latestCompToday) {
    const isPublic = latestCompToday.privacy === 'public';
    const isScheduled =
      !isPublic &&
      Boolean(
        latestCompToday.comp.scheduled_at &&
          Date.parse(latestCompToday.comp.scheduled_at) > nowMs
      );
    opsItems.push({
      id: 'upload_16x9_compilation',
      done: true,
      checkMode: 'auto',
      priority: 'P2',
      badgeZh: isPublic
        ? `今日已发 · 长片 ${uploadedComps.length}/3`
        : isScheduled
          ? `今日已定时 · 长片 ${uploadedComps.length}/3`
          : `今日已传(私享) · 长片 ${uploadedComps.length}/3`,
      titleZh: isPublic
        ? `16:9 横版合集「${latestCompToday.comp.title}」已同步发布`
        : isScheduled
          ? `16:9 横版合集「${latestCompToday.comp.title}」已上传并定时公开`
          : `16:9 横版合集「${latestCompToday.comp.title}」已上传 YT（待设公开）`,
      detailZh: isPublic
        ? `已同步至排期与配额（YT ID: ${latestCompToday.ytVideoId ?? '—'}）；建议在高播 Shorts 的 Related Video 中挂载该合集引流。`
        : `已同步至排期与配额并防重锁定（YT ID: ${latestCompToday.ytVideoId ?? '—'}）；公开后可在排期与配额点「校验公开」。`,
      targetTab: 'calendar',
      ctaLabelZh: '查看排期与配额',
    });
  } else if (uploadedComps.length < 3) {
    opsItems.push({
      id: 'build_16x9_compilation',
      done: false,
      checkMode: 'auto',
      priority: 'P2',
      badgeZh: `长片 ${uploadedComps.length}/3`,
      titleZh: '合成并发布下一条 16:9 原生横版长视频合集',
      detailZh: `当前已发布合集 ${uploadedComps.length} 条（Gate A 目标 ≥ 3 条、均时长 ≥ 2.5 分钟），优先串接钟摆波/落球高留存片段。`,
      targetTab: 'studio',
      targetIntent: 'native_16x9_comp',
      ctaLabelZh: '去合成 16:9 合集',
    });
  }

  // 3c. Unposted first comments
  if (gatePlan.unpostedFirstComments > 0) {
    opsItems.push({
      id: 'post_first_comments',
      done: false,
      checkMode: 'auto',
      priority: 'P2',
      badgeZh: `${gatePlan.unpostedFirstComments} 条首评未置顶`,
      titleZh: '为已发 Shorts 补发置顶互动首评（拉升评论与订阅转化）',
      detailZh: '置顶投票/提问首评能直接提升留存与订阅转化；在排期与配额或 YouTube Studio 检查对应已发视频并补发首评。',
      targetTab: 'calendar',
      ctaLabelZh: '查看已发视频首评',
    });
  }

  // 3d. Flagship unrendered shorts reminder
  if (gatePlan.unrenderedFlagships.length > 0) {
    const first = gatePlan.unrenderedFlagships[0];
    opsItems.push({
      id: 'render_flagship_reserve',
      done: false,
      checkMode: 'auto',
      priority: 'P2',
      badgeZh: `${gatePlan.unrenderedFlagships.length} 条高潜待出片`,
      titleZh: `备齐高留存 22–30s 接档成片（优先：${first.title.slice(0, 26)}…）`,
      detailZh: '提前渲染高留存物理/旋律 MP4，确保明日排期不断档、无需回填低留存排序类实验。',
      targetTab: 'studio',
      targetIntent: first.renderId ? `render:${first.renderId}` : `spec:${first.specId}`,
      ctaLabelZh: '去制作与渲染',
    });
  }

  // 3e. Advisory manual check: pin compilation on top Short
  opsItems.push({
    id: 'manual_related_video_check',
    done: false,
    checkMode: 'manual',
    priority: 'P3',
    badgeZh: '每日引流习惯',
    titleZh: '检查昨日最热 Shorts 是否已在 YouTube Studio 挂载 Related Video',
    detailZh: 'YouTube Data API 不开放 Shorts Related Video 写入，发片后需在 YouTube Studio 后台手动把高播 Short 指向你的 16:9 横版合集。',
    targetTab: 'videos',
    ctaLabelZh: '查看高播 Shorts 列表',
  });

  const videoSlotsTotal = publishedToday.length + publishItems.filter((p) => !p.done).length;
  const videoSlotsDone = publishedToday.length;
  const opsDone = opsItems.filter((o) => o.done).length;
  const totalCount = videoSlotsTotal + commentItems.length + opsItems.length;
  const completedCount = videoSlotsDone + opsDone;

  return {
    dateUtc8,
    totalCount,
    completedCount,
    pendingCount: Math.max(0, totalCount - completedCount),
    publishedToday,
    publishItems,
    commentItems,
    totalInboxComments: inboxComments.length,
    opsItems,
  };
}
