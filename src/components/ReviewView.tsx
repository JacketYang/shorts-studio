import React, { useEffect, useMemo, useState } from 'react';
import { Check, CheckCircle2, ChevronLeft, ChevronRight, Copy, Save, ShieldAlert, Shuffle, Wand2, X } from 'lucide-react';
import {
  auditPublishMetadata,
  diversifyMetadataLocal,
  sanitizeMetadataCandidate,
} from '../domain/metadata-guard';
import { copyText } from '../workbench/engine/download';
import type { RejectionReasonTag } from '../domain/types';
import { postAiWithPolling, readJsonResponse } from '../lib/api-fetch';
import {
  getReviewQueueSpecs,
  hookStyleLabel,
  mechanicLabel,
  shortCode,
} from '../lib/studio-display';
import type { StudioState } from '../types/ui';
import { SimulationPlayer } from './SimulationPlayer';

interface ReviewViewProps {
  state: StudioState;
  initialIntent?: string;
  onIntentConsumed?: () => void;
  onRefresh: () => Promise<void>;
  onNavigate: (tab: string, intent?: string) => void;
}

const REASON_TAGS: Array<{ id: RejectionReasonTag; label: string }> = [
  { id: 'hook_weak', label: '钩子太弱' },
  { id: 'too_similar', label: '内容重复度高' },
  { id: 'audio_bad', label: '音画或响度不佳' },
  { id: 'visual_bad', label: '画面遮挡/节奏差' },
  { id: 'title_bad', label: '标题缺乏悬念' },
  { id: 'risky', label: '政策或版权风险' },
];

export const ReviewView: React.FC<ReviewViewProps> = ({
  state,
  initialIntent,
  onIntentConsumed,
  onRefresh,
  onNavigate,
}) => {
  const reviewQueue = useMemo(
    () => getReviewQueueSpecs(state.specs, state.renders),
    [state.specs, state.renders]
  );
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (reviewQueue.length === 0) {
      if (activeIndex !== 0) setActiveIndex(0);
      return;
    }
    if (activeIndex >= reviewQueue.length) {
      setActiveIndex(0);
    }
  }, [reviewQueue.length, activeIndex]);

  useEffect(() => {
    if (!initialIntent || reviewQueue.length === 0) return;
    let targetSpecId = initialIntent;
    if (initialIntent.startsWith('spec:')) {
      targetSpecId = initialIntent.slice(5);
    } else if (initialIntent.startsWith('render:')) {
      const rnd = state.renders.find((r) => r.id === initialIntent.slice(7));
      if (rnd) targetSpecId = rnd.spec_id;
    }
    const idx = reviewQueue.findIndex((s) => s.id === targetSpecId);
    if (idx >= 0) {
      setActiveIndex(idx);
    }
    onIntentConsumed?.();
  }, [initialIntent, onIntentConsumed, reviewQueue, state.renders]);

  const safeIndex = Math.min(activeIndex, Math.max(0, reviewQueue.length - 1));
  const currentSpec = reviewQueue[safeIndex] ?? null;
  const currentRender = currentSpec
    ? state.renders.find((r) => r.spec_id === currentSpec.id) ?? null
    : null;

  const [editedTitle, setEditedTitle] = useState('');
  const [editedHook, setEditedHook] = useState('');
  const [editedDesc, setEditedDesc] = useState('');
  const [editedTags, setEditedTags] = useState('');
  const [diversifyCounter, setDiversifyCounter] = useState(0);
  const [selectedTags, setSelectedTags] = useState<RejectionReasonTag[]>([]);
  const [note, setNote] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [metaNotice, setMetaNotice] = useState<string | null>(null);
  const [copiedFirstComment, setCopiedFirstComment] = useState(false);
  const [manualChecks, setManualChecks] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (currentSpec) {
      setEditedTitle(currentSpec.spec.publish.title);
      setEditedHook(currentSpec.spec.concept.hook_line);
      setEditedDesc(currentSpec.spec.publish.description);
      setEditedTags(currentSpec.spec.publish.tags.join(', '));
      setDiversifyCounter(0);
      setSelectedTags([]);
      setNote('');
      setErrorMsg(null);
      setMetaNotice(null);
      setCopiedFirstComment(false);
      setManualChecks({});
    }
  }, [currentSpec?.id]);

  const recentChannelTitles = useMemo(
    () =>
      [
        ...state.specs.filter((s) => s.id !== currentSpec?.id).map((s) => s.spec.publish.title),
        ...state.remote_videos.filter((v) => !v.is_legacy).map((v) => v.title),
      ].filter(Boolean),
    [state.specs, state.remote_videos, currentSpec?.id]
  );

  const parsedTagList = useMemo(
    () =>
      editedTags
        .split(/[,，\n]/)
        .map((t) => t.trim())
        .filter(Boolean),
    [editedTags]
  );

  const metadataAudit = useMemo(
    () =>
      auditPublishMetadata({
        title: editedTitle,
        hookLine: editedHook,
        description: editedDesc,
        tags: parsedTagList,
        recentTitles: recentChannelTitles,
        forbiddenTopics: state.profile.brand.forbidden_topics,
      }),
    [editedTitle, editedHook, editedDesc, parsedTagList, recentChannelTitles, state.profile.brand.forbidden_topics]
  );

  const persistEditedMetadata = async (silent = false) => {
    if (!currentSpec) return;
    const res = await fetch(`/api/specs/${currentSpec.id}/metadata`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: editedTitle,
        hookLine: editedHook,
        description: editedDesc,
        tags: parsedTagList,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error ?? '保存文案失败');
    }
    if (!silent) {
      setMetaNotice(`已保存标题、描述与标签（合规体检 ${data.audit?.score ?? 100}/100）`);
      await onRefresh();
    }
  };

  const handleLocalDiversify = () => {
    if (!currentSpec) return;
    const nextVar = diversifyCounter + 1;
    setDiversifyCounter(nextVar);
    const res = diversifyMetadataLocal({
      id: currentSpec.spec.spec_key,
      engine: currentRender?.workbench_meta?.engine ?? currentSpec.spec.axes.mechanic,
      category: currentRender?.workbench_meta?.category ?? currentSpec.spec.axes.arena,
      baseTitle: currentSpec.spec.publish.title,
      hookLine: currentSpec.spec.concept.hook_line,
      description: currentSpec.spec.publish.description,
      tags: currentSpec.spec.publish.tags,
      params: currentRender?.workbench_meta?.params ?? currentSpec.spec.scene.params,
      seed: currentSpec.spec.scene.seed,
      variant: nextVar,
      recentTitles: recentChannelTitles,
      forbiddenTopics: state.profile.brand.forbidden_topics,
    });
    setEditedTitle(res.title);
    setEditedHook(res.hookLine);
    setEditedDesc(res.description);
    setEditedTags(res.tags.join(', '));
    setMetaNotice(`已用无 AI 防重引擎生成第 ${nextVar} 版（体检 ${res.audit.score}/100），点「保存文案改动」或直接放行生效。`);
  };

  const handleSanitize = () => {
    const clean = sanitizeMetadataCandidate({
      title: editedTitle,
      hookLine: editedHook,
      description: editedDesc,
      tags: parsedTagList,
      forbiddenTopics: state.profile.brand.forbidden_topics,
    });
    setEditedTitle(clean.title);
    setEditedHook(clean.hookLine);
    setEditedDesc(clean.description);
    setEditedTags(clean.tags.join(', '));
    setMetaNotice('已自动清理标题 #标签、过量表情与多余 #tag。');
  };

  const handleAiRewrite = async () => {
    if (!currentSpec) return;
    setBusy(true);
    setErrorMsg(null);
    setMetaNotice(null);
    try {
      const parsed = await postAiWithPolling<{
        items?: Array<{ title: string; hookLine: string; description: string; tags?: string[] }>;
        model?: string;
        cost_usd?: number;
      }>(
        '/api/ai/rewrite-metadata',
        {
          channelId: state.channel.id,
          applyToSpecs: true,
          items: [
            {
              id: currentSpec.id,
              engine: currentRender?.workbench_meta?.engine ?? currentSpec.spec.axes.mechanic,
              category: currentRender?.workbench_meta?.category ?? currentSpec.spec.axes.arena,
              title: editedTitle,
              hookLine: editedHook,
              description: editedDesc,
              tags: parsedTagList,
              params: currentRender?.workbench_meta?.params ?? currentSpec.spec.scene.params,
            },
          ],
        },
        { fallbackError: 'AI 润色失败' }
      );
      if (!parsed.ok) {
        setErrorMsg(parsed.data.error ?? 'AI 润色失败');
        return;
      }
      const item = parsed.data.items?.[0];
      if (item) {
        setEditedTitle(item.title);
        setEditedHook(item.hookLine);
        setEditedDesc(item.description);
        setEditedTags((item.tags ?? []).join(', '));
        setMetaNotice(
          `AI 降本润色完成并已保存（模型 ${parsed.data.model ?? 'AI'} · 费用 $${Number(
            parsed.data.cost_usd ?? 0
          ).toFixed(5)}）`
        );
        await onRefresh();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI 润色失败');
    } finally {
      setBusy(false);
    }
  };

  const melodyResolved =
    currentSpec?.spec.audio.music?.melody_ref.source === 'library'
      ? state.melodies.find((m) => m.id === (currentSpec.spec.audio.music!.melody_ref as { source: 'library'; id: string }).id)
      : undefined;

  const toggleTag = (tag: RejectionReasonTag) => {
    setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const handleGenerateMissingRender = async () => {
    if (!currentSpec) return;
    setBusy(true);
    setErrorMsg(null);
    setMetaNotice(null);
    try {
      const res = await fetch(`/api/specs/${currentSpec.id}/render`, { method: 'POST' });
      const parsed = await readJsonResponse(res, '生成渲染记录失败');
      if (!parsed.ok) {
        setErrorMsg(parsed.data.error ?? '生成渲染记录失败');
      } else {
        setMetaNotice('已补齐确定性渲染与 QA 评估记录。');
        await onRefresh();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成渲染记录请求失败');
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    if (!currentSpec) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await persistEditedMetadata(true);
      const res = await fetch('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          renderId: currentRender?.id,
          specId: currentSpec.id,
          decision: 'approved',
          editedTitle,
        }),
      });
      const parsed = await readJsonResponse(res, '审核提交失败');
      if (!parsed.ok) {
        setErrorMsg(parsed.data.error ?? '审核提交失败');
      } else {
        await onRefresh();
        onNavigate('calendar');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '审核提交失败');
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!currentSpec) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          renderId: currentRender?.id,
          specId: currentSpec.id,
          decision: 'rejected',
          reasonTags: selectedTags,
          note,
        }),
      });
      const parsed = await readJsonResponse(res, '驳回失败');
      if (!parsed.ok) {
        setErrorMsg(parsed.data.error ?? '驳回失败');
      } else {
        await onRefresh();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '驳回请求失败');
    } finally {
      setBusy(false);
    }
  };

  if (!currentSpec) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-12 text-center">
        <h2 className="text-base font-semibold text-slate-900">审核队列已清空</h2>
        <p className="mt-2 text-sm text-slate-500">当前频道暂无待审核视频，可前往创意库或视频工坊生成新的规格。</p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('workbench')}
            className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            前往视频工坊
          </button>
          <button
            type="button"
            onClick={() => onNavigate('library')}
            className="rounded-md border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
          >
            前往创意库
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span>
            待审队列：<span className="font-mono font-semibold text-slate-900">{reviewQueue.length}</span> 条 · 审核模式{' '}
            <span className="font-mono font-semibold text-slate-900">
              {state.profile.review_mode === 'L0'
                ? 'L0 全手动'
                : state.profile.review_mode === 'L1'
                  ? 'L1 半自动'
                  : 'L2 全自动'}
            </span>
          </span>
          <span
            title={`Spec ID: ${currentSpec.id} · Key: ${currentSpec.spec.spec_key}`}
            className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700"
          >
            {shortCode('规格', currentSpec.id)}
          </span>
          {currentRender ? (
            <span
              title={currentRender.id}
              className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-600"
            >
              {shortCode('渲染', currentRender.id)}
            </span>
          ) : (
            <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-800">
              待补齐渲染记录
            </span>
          )}
          <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600">
            {mechanicLabel(currentSpec.spec.axes.mechanic)}
          </span>
          {currentSpec.workbench_id && (
            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-slate-500">
              {currentSpec.workbench_id}
            </span>
          )}
          <button
            type="button"
            onClick={() =>
              onNavigate('studio', currentRender ? `render:${currentRender.id}` : `spec:${currentSpec.id}`)
            }
            className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            改参数/重渲 ↗
          </button>
        </div>
        {reviewQueue.length > 0 && (() => {
          const WINDOW_SIZE = 5;
          const half = Math.floor(WINDOW_SIZE / 2);
          let winStart = Math.max(0, safeIndex - half);
          const winEnd = Math.min(reviewQueue.length, winStart + WINDOW_SIZE);
          winStart = Math.max(0, winEnd - WINDOW_SIZE);
          const windowItems = reviewQueue.slice(winStart, winEnd);
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              {reviewQueue.length > 1 && (
                <button
                  type="button"
                  disabled={safeIndex <= 0}
                  onClick={() => setActiveIndex(Math.max(0, safeIndex - 1))}
                  aria-label="上一条待审核"
                  className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  上一条
                </button>
              )}
              {winStart > 0 && (
                <span className="px-1 font-mono text-xs text-slate-400">…</span>
              )}
              {windowItems.map((item, offset) => {
                const idx = winStart + offset;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={item.spec.publish.title}
                    onClick={() => setActiveIndex(idx)}
                    className={`rounded px-2.5 py-1 text-xs font-mono transition-colors whitespace-nowrap shrink-0 ${
                      idx === safeIndex
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    #{idx + 1} · {shortCode('规格', item.id)}
                  </button>
                );
              })}
              {winEnd < reviewQueue.length && (
                <span className="px-1 font-mono text-xs text-slate-400">…</span>
              )}
              {reviewQueue.length > 1 && (
                <button
                  type="button"
                  disabled={safeIndex >= reviewQueue.length - 1}
                  onClick={() => setActiveIndex(Math.min(reviewQueue.length - 1, safeIndex + 1))}
                  aria-label="下一条待审核"
                  className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  下一条
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              )}
              <span className="ml-1 font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                第 {safeIndex + 1}/{reviewQueue.length} 条
              </span>
            </div>
          );
        })()}
      </div>

      {!currentRender && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          <div className="space-y-0.5">
            <div className="font-semibold">
              该待审核规格暂缺渲染记录（{shortCode('规格', currentSpec.id)} · <span className="font-mono">{currentSpec.id}</span>）
            </div>
            <div className="text-amber-800">
              可能原因：原渲染记录已被清理，或从外部快照同步时未附带渲染产物。你可以先预览/修改文案，或一键补齐渲染记录；直接点「通过并排期」也会自动补齐渲染。
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGenerateMissingRender()}
            className="rounded-md bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-slate-800 disabled:opacity-50 shrink-0"
          >
            立即补齐渲染记录
          </button>
        </div>
      )}

      {currentRender?.workbench_meta && !currentRender.media_ready && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs text-sky-950">
          <span>
            此工坊规格已入审校队列，但尚未上传 1080p MP4 成片到生产线存储。你可先在下方播放器点击渲染并上传，或跳转「制作与渲染」工作台定位处理。
          </span>
          <button
            type="button"
            onClick={() => onNavigate('studio', `render:${currentRender.id}`)}
            className="rounded-md border border-sky-300 bg-white px-3 py-1 font-semibold text-sky-900 hover:bg-sky-100 shrink-0"
          >
            在制作与渲染定位此条 ({shortCode('渲染', currentRender.id)})
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5">
          <SimulationPlayer
            spec={currentSpec.spec}
            melody={melodyResolved}
            renderId={currentRender?.id ?? null}
            renderCompleted={currentRender?.status === 'completed'}
            workbenchMeta={currentRender?.workbench_meta ?? null}
            mediaReady={Boolean(currentRender?.media_ready)}
            storageHint={
              state.storage_config.driver === 'local'
                ? `${state.storage_config.local_dir}/renders`
                : `${state.storage_config.driver} 远端存储`
            }
            onMediaUploaded={onRefresh}
          />
        </div>

        <div className="space-y-5 rounded-lg border border-slate-200 bg-white p-6 lg:col-span-7">
          {/* T14：自动 QA 得分偏低时提示"建议重做"，但不阻止人工放行 */}
          {typeof currentRender?.qa_score === 'number' && currentRender.qa_score < 0.8 && (
            <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <div className="flex items-center gap-1.5 font-semibold">
                <ShieldAlert className="h-3.5 w-3.5" />
                建议重做（自动 QA 得分 {(currentRender.qa_score * 10).toFixed(0)}/10）
              </div>
              <div className="mt-1 text-amber-800">
                以下检查未通过：
                {(currentRender.auto_qa?.checks ?? [])
                  .filter((c) => !c.passed)
                  .map((c) => c.name)
                  .join('、') || '（详见渲染记录）'}
                。仍可人工放行。
              </div>
            </div>
          )}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                {metadataAudit.passed && metadataAudit.issues.length === 0 ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    发布文案体检：{metadataAudit.score}/100（合规无撞车）
                  </span>
                ) : (
                  <span className={`inline-flex items-center gap-1 font-semibold ${metadataAudit.passed ? 'text-amber-700' : 'text-rose-700'}`}>
                    <ShieldAlert className="h-3.5 w-3.5" />
                    文案体检 {metadataAudit.score}/100（{metadataAudit.issues.length} 项提醒）
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleLocalDiversify}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-100"
                >
                  <Shuffle className="h-3 w-3" />
                  无 AI 防重重拟
                </button>
                {metadataAudit.issues.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSanitize}
                    className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                  >
                    合规清理
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleAiRewrite()}
                  className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <Wand2 className="h-3 w-3" />
                  AI 降本润色
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void persistEditedMetadata(false)}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  <Save className="h-3 w-3" />
                  保存文案
                </button>
              </div>
            </div>

            {metadataAudit.issues.length > 0 && (
              <div className="rounded border border-amber-200 bg-amber-50/70 px-3 py-1.5 text-[11px] space-y-0.5">
                {metadataAudit.issues.map((iss, idx) => (
                  <div key={idx} className={iss.level === 'error' ? 'text-rose-700' : 'text-amber-800'}>
                    • {iss.message}
                  </div>
                ))}
              </div>
            )}

            {metaNotice && (
              <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-medium text-emerald-800">
                {metaNotice}
              </div>
            )}

            <div>
              <label htmlFor="review-title-input" className="block text-xs font-medium text-slate-600">
                发布标题 (≤ 100 字符 · 建议 ≤ 65 字符且不含 #标签)
              </label>
              <input
                id="review-title-input"
                type="text"
                maxLength={100}
                value={editedTitle}
                onChange={(e) => setEditedTitle(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm font-medium text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
              <div>
                <label htmlFor="review-hook-input" className="block font-medium text-slate-600">
                  前 1.5s 画面钩子 ({hookStyleLabel(currentSpec.spec.axes.hook_style)})
                </label>
                <input
                  id="review-hook-input"
                  type="text"
                  maxLength={80}
                  value={editedHook}
                  onChange={(e) => setEditedHook(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="review-tags-input" className="block font-medium text-slate-600">
                  搜索标签 Tags (逗号分隔 · {parsedTagList.join(',').length}/500 字符)
                </label>
                <input
                  id="review-tags-input"
                  type="text"
                  value={editedTags}
                  onChange={(e) => setEditedTags(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="review-desc-input" className="block text-xs font-medium text-slate-600">
                视频描述 Description（底部建议保留 3-4 个 #hashtag）
              </label>
              <textarea
                id="review-desc-input"
                rows={4}
                value={editedDesc}
                onChange={(e) => setEditedDesc(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-xs leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-3 border-y border-slate-100 py-3 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="text-slate-500">差异度评分 / 判定</div>
                <div className="mt-1 font-mono font-semibold text-slate-900 tabular-nums">
                  {currentRender
                    ? `${currentRender.novelty.score}/100 (${
                        currentRender.novelty.verdict === 'pass'
                          ? '通过'
                          : currentRender.novelty.verdict === 'warn'
                            ? '告警'
                            : '阻断'
                      })`
                    : '待补齐渲染后计算'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">实质差异说明 (novelty_notes)</div>
                <div className="mt-1 text-slate-800">{currentSpec.spec.concept.novelty_notes}</div>
              </div>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-800">提问式首评 (发布后 5 分钟内复制置顶)</span>
                <button
                  type="button"
                  disabled={!currentSpec.spec.publish.first_comment}
                  onClick={() => {
                    const txt = currentSpec.spec.publish.first_comment || '';
                    if (!txt) return;
                    void copyText(txt).then((ok) => {
                      if (ok) {
                        setCopiedFirstComment(true);
                        setTimeout(() => setCopiedFirstComment(false), 1600);
                      }
                    });
                  }}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  {copiedFirstComment ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                  {copiedFirstComment ? '已复制首评' : '复制首评'}
                </button>
              </div>
              <div className="mt-1.5 select-all font-mono text-xs leading-relaxed text-slate-800">
                {currentSpec.spec.publish.first_comment || '无（建议补充提问式评论刺激互动）'}
              </div>
            </div>
          </div>

          <div
            data-testid="review-publish-checklist"
            className="rounded-md border border-slate-200 bg-slate-50/70 p-3 text-xs text-slate-700 space-y-2"
          >
            <div className="font-semibold text-slate-900">发布前 4 项人工检查清单</div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {[
                { key: 'kids', label: '1. Not Made for Kids（非儿童内容，保留评论区）' },
                { key: 'related', label: '2. Related Video 挂载对应 16:9 横版合集长视频' },
                { key: 'pin', label: '3. 发布后 5 分钟内在 Studio 手动置顶 first_comment' },
                { key: 'disclosure', label: '4. 确认时长 22–30s 且描述含 Simulated with custom code' },
              ].map((chk) => (
                <label key={chk.key} className="flex cursor-pointer items-start gap-2 rounded bg-white px-2.5 py-1.5 border border-slate-200/80">
                  <input
                    type="checkbox"
                    checked={Boolean(manualChecks[chk.key])}
                    onChange={(e) =>
                      setManualChecks((prev) => ({ ...prev, [chk.key]: e.target.checked }))
                    }
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-slate-900"
                  />
                  <span className="leading-snug">{chk.label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Rejection reason tags */}
          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-600">若需驳回，请选择原因标签（用于回流优化提示词）：</div>
            <div className="flex flex-wrap gap-2">
              {REASON_TAGS.map((tag) => {
                const active = selectedTags.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={() => toggleTag(tag.id)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'border-rose-700 bg-rose-700 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {tag.label}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="补充审核备注（可选）"
              className="mt-2 w-full rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-800"
            />
          </div>

          {errorMsg && <div className="text-xs font-medium text-rose-700">{errorMsg}</div>}

          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleReject}
              className="inline-flex items-center gap-1.5 rounded-md border border-rose-200 bg-white px-4 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50 whitespace-nowrap shrink-0"
            >
              <X className="h-3.5 w-3.5" />
              驳回并回流
            </button>
            <button
              type="button"
              disabled={busy || currentRender?.novelty.verdict === 'block'}
              onClick={handleApprove}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Check className="h-3.5 w-3.5" />
              {currentRender ? '通过并排期发布' : '补渲染并通过排期'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
