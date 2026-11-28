import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Wifi,
} from 'lucide-react';
import type {
  AiProviderConfig,
  AiProviderSlotConfig,
  AiProviderType,
  ThinkingLevel,
} from '../../domain/types';
import { postAiWithPolling, readJsonResponse } from '../../lib/api-fetch';
import { aiProviderLabel } from '../../lib/studio-display';

export interface SecretItem {
  key: string;
  env_name: string;
  label: string;
  hint: string;
  configured: boolean;
  source: 'db' | 'env' | null;
  tail: string | null;
}

interface AiSettingsCardProps {
  aiConfig: AiProviderConfig;
  defaultAiConfig: AiProviderConfig;
  secrets?: SecretItem[];
  busy: boolean;
  setBusy: (v: boolean) => void;
  onRefresh: () => Promise<void>;
}

interface ProviderMeta {
  keyName: string;
  keyLabel: string;
  shortName: string;
  baseUrlPlaceholder: string;
  modelPlaceholder: string;
  note: string;
}

const PROVIDER_ORDER: AiProviderType[] = ['gemini', 'openai-compatible', 'anthropic'];

const PROVIDER_META: Record<AiProviderType, ProviderMeta> = {
  gemini: {
    keyName: 'gemini_api_key',
    keyLabel: 'Gemini API Key',
    shortName: 'Gemini 原生',
    baseUrlPlaceholder: '官方端点，无需填写',
    modelPlaceholder: 'gemini-4-hydrogen',
    note: 'Gemini 原生协议使用官方端点，仅读取 Gemini API Key。',
  },
  'openai-compatible': {
    keyName: 'custom_ai_api_key',
    keyLabel: 'OpenAI 兼容 Key',
    shortName: 'OpenAI 兼容',
    baseUrlPlaceholder: 'https://api.openai.com/v1 或 DeepSeek / OneAPI 地址',
    modelPlaceholder: 'gpt-4o-mini / deepseek-chat',
    note: '仅读取 OpenAI 兼容 Key，适用于 DeepSeek、OpenRouter、OneAPI 等服务。',
  },
  anthropic: {
    keyName: 'anthropic_api_key',
    keyLabel: 'Anthropic Key',
    shortName: 'Claude 原生',
    baseUrlPlaceholder: 'https://api.anthropic.com 或中转代理地址',
    modelPlaceholder: 'claude-3-7-sonnet-20250219',
    note: '仅读取 Anthropic Key，走 /v1/messages 协议。',
  },
};

const PRESET_MODELS: Record<AiProviderType, string[]> = {
  gemini: ['gemini-4-hydrogen', 'gemini-2.5-pro', 'gemini-2.5-flash'],
  'openai-compatible': ['gpt-4o-mini', 'gpt-4.1', 'o3-mini', 'deepseek-chat', 'deepseek-reasoner'],
  anthropic: ['claude-3-7-sonnet-20250219', 'claude-sonnet-4-20250514', 'claude-3-5-haiku-20241022'],
};

const DEFAULT_PROVIDER_SLOTS: Record<AiProviderType, AiProviderSlotConfig> = {
  gemini: { base_url: '', model: 'gemini-4-hydrogen', thinking_level: 'max' },
  'openai-compatible': {
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    thinking_level: 'high',
  },
  anthropic: {
    base_url: 'https://api.anthropic.com',
    model: 'claude-3-7-sonnet-20250219',
    thinking_level: 'high',
  },
};

function buildInitialSlots(aiConfig: AiProviderConfig): Record<AiProviderType, AiProviderSlotConfig> {
  const fromCfg = aiConfig.providers ?? {};
  const slots: Record<AiProviderType, AiProviderSlotConfig> = {
    gemini: { ...DEFAULT_PROVIDER_SLOTS.gemini, ...(fromCfg.gemini ?? {}) },
    'openai-compatible': {
      ...DEFAULT_PROVIDER_SLOTS['openai-compatible'],
      ...(fromCfg['openai-compatible'] ?? {}),
    },
    anthropic: { ...DEFAULT_PROVIDER_SLOTS.anthropic, ...(fromCfg.anthropic ?? {}) },
  };
  slots[aiConfig.provider] = {
    base_url: aiConfig.provider === 'gemini' ? '' : aiConfig.base_url ?? slots[aiConfig.provider].base_url,
    model: aiConfig.model || slots[aiConfig.provider].model,
    thinking_level: aiConfig.thinking_level ?? slots[aiConfig.provider].thinking_level ?? 'max',
  };
  return slots;
}

export const AiSettingsCard: React.FC<AiSettingsCardProps> = ({
  aiConfig,
  defaultAiConfig,
  secrets = [],
  busy,
  setBusy,
  onRefresh,
}) => {
  const [providerSlots, setProviderSlots] = useState<Record<AiProviderType, AiProviderSlotConfig>>(() =>
    buildInitialSlots(aiConfig)
  );
  const [aiProvider, setAiProvider] = useState<AiProviderType>(aiConfig.provider);
  const [aiBaseUrl, setAiBaseUrl] = useState(
    aiConfig.provider === 'gemini' ? '' : aiConfig.base_url
  );
  const [aiModel, setAiModel] = useState(aiConfig.model);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>(aiConfig.thinking_level ?? 'max');
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [promptSpecgen, setPromptSpecgen] = useState(aiConfig.prompts.specgen_system);
  const [promptNextEp, setPromptNextEp] = useState(aiConfig.prompts.next_episode);
  const [promptComment, setPromptComment] = useState(aiConfig.prompts.comment_reply);
  const [promptMetadataRewrite, setPromptMetadataRewrite] = useState(
    aiConfig.prompts.metadata_rewrite ?? defaultAiConfig.prompts.metadata_rewrite
  );
  const [aiSaveMsg, setAiSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [aiTesting, setAiTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [aiKeyDraft, setAiKeyDraft] = useState('');
  const [savingAiKey, setSavingAiKey] = useState(false);
  const [clearingAiKey, setClearingAiKey] = useState(false);
  const [aiKeyMsg, setAiKeyMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const selectedMeta = PROVIDER_META[aiProvider];
  const selectedKeyName = selectedMeta.keyName;
  const selectedKeyItem = secrets.find((s) => s.key === selectedKeyName);

  const liveProvider = aiConfig.provider;
  const liveMeta = PROVIDER_META[liveProvider];
  const liveKeyItem = secrets.find((s) => s.key === liveMeta.keyName);

  useEffect(() => {
    const nextSlots = buildInitialSlots(aiConfig);
    setProviderSlots(nextSlots);
    setAiProvider(aiConfig.provider);
    setAiBaseUrl(nextSlots[aiConfig.provider].base_url);
    setAiModel(nextSlots[aiConfig.provider].model);
    setThinkingLevel(nextSlots[aiConfig.provider].thinking_level);
    setPromptSpecgen(aiConfig.prompts.specgen_system);
    setPromptNextEp(aiConfig.prompts.next_episode);
    setPromptComment(aiConfig.prompts.comment_reply);
    setPromptMetadataRewrite(
      aiConfig.prompts.metadata_rewrite ?? defaultAiConfig.prompts.metadata_rewrite
    );
  }, [aiConfig, defaultAiConfig]);

  const updateCurrentSlot = (patch: Partial<AiProviderSlotConfig>) => {
    setProviderSlots((prev) => ({
      ...prev,
      [aiProvider]: {
        ...prev[aiProvider],
        ...patch,
      },
    }));
  };

  const handleSelectProvider = (next: AiProviderType) => {
    // 先保留当前编辑器里还没点全局保存的改动
    const updatedSlots: Record<AiProviderType, AiProviderSlotConfig> = {
      ...providerSlots,
      [aiProvider]: {
        base_url: aiProvider === 'gemini' ? '' : aiBaseUrl,
        model: aiModel,
        thinking_level: thinkingLevel,
      },
    };
    setProviderSlots(updatedSlots);
    setAiProvider(next);
    setFetchedModels([]);
    setAiKeyDraft('');
    setAiKeyMsg(null);
    setAiSaveMsg(null);
    const targetSlot = updatedSlots[next];
    setAiBaseUrl(next === 'gemini' ? '' : targetSlot.base_url);
    setAiModel(targetSlot.model);
    setThinkingLevel(targetSlot.thinking_level);
  };

  const modelChoices = Array.from(
    new Set(
      [...(fetchedModels.length > 0 ? fetchedModels : PRESET_MODELS[aiProvider]), aiModel].filter(
        Boolean
      )
    )
  );

  const handleSaveAiKey = async () => {
    const v = aiKeyDraft.trim();
    if (!v) return;
    setSavingAiKey(true);
    setAiKeyMsg(null);
    try {
      const res = await fetch('/api/secrets', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secrets: { [selectedKeyName]: v } }),
      });
      const parsed = await readJsonResponse(res, '保存失败');
      if (!parsed.ok) {
        setAiKeyMsg({ ok: false, text: parsed.data.error ?? '保存失败' });
      } else {
        setAiKeyDraft('');
        const isCurrentlyLive = aiProvider === liveProvider;
        setAiKeyMsg({
          ok: true,
          text: isCurrentlyLive
            ? `${selectedMeta.keyLabel} 已保存（当前全站正使用该协议，立即可用）`
            : `${selectedMeta.keyLabel} 已保存。注意：当前全站生效的是「${liveMeta.shortName}」，如需改用 ${selectedMeta.shortName} 请点右下角「保存并设为全站生效 AI」。`,
        });
        await onRefresh();
      }
    } catch (err) {
      setAiKeyMsg({ ok: false, text: err instanceof Error ? err.message : '网络错误' });
    } finally {
      setSavingAiKey(false);
    }
  };

  const handleClearAiKey = async () => {
    setClearingAiKey(true);
    setAiKeyMsg(null);
    try {
      const res = await fetch(`/api/secrets/${encodeURIComponent(selectedKeyName)}`, {
        method: 'DELETE',
      });
      const parsed = await readJsonResponse(res, '清除密钥失败');
      if (!parsed.ok) {
        setAiKeyMsg({ ok: false, text: parsed.data.error ?? '清除密钥失败' });
      } else {
        setAiKeyDraft('');
        setAiKeyMsg({ ok: true, text: `已清除数据库中保存的 ${selectedMeta.keyLabel}` });
        await onRefresh();
      }
    } catch (err) {
      setAiKeyMsg({ ok: false, text: err instanceof Error ? err.message : '网络错误' });
    } finally {
      setClearingAiKey(false);
    }
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setAiSaveMsg(null);
    try {
      const qs = new URLSearchParams({ provider: aiProvider, base_url: aiBaseUrl });
      const res = await fetch(`/api/ai/models?${qs.toString()}`);
      const parsed = await readJsonResponse<{ models?: string[]; endpoint?: string }>(
        res,
        '获取模型列表失败'
      );
      if (!parsed.ok) {
        setAiSaveMsg({ ok: false, text: parsed.data.error ?? '获取模型列表失败' });
        return;
      }
      const list = Array.isArray(parsed.data.models) ? parsed.data.models : [];
      setFetchedModels(list);
      if (list.length > 0 && !list.includes(aiModel)) {
        setAiModel(list[0]);
        updateCurrentSlot({ model: list[0] });
      }
      setAiSaveMsg({
        ok: true,
        text: `已从 ${parsed.data.endpoint ?? ''} 拉取 ${list.length} 个可用模型`,
      });
    } catch (err) {
      setAiSaveMsg({
        ok: false,
        text: err instanceof Error ? `拉取模型失败：${err.message}` : '拉取模型请求失败',
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTestAiConnection = async () => {
    setAiTesting(true);
    setAiSaveMsg(null);
    try {
      const parsed = await postAiWithPolling<{
        provider?: AiProviderType;
        model?: string;
        applied_thinking?: string;
        thinking_level?: string;
        latency_ms?: number;
      }>(
        '/api/ai/test',
        {
          provider: aiProvider,
          base_url: aiBaseUrl,
          model: aiModel,
          thinking_level: thinkingLevel,
        },
        {
          fallbackError: '连通性测试失败',
          onProgress: (p) => {
            const sec = Math.floor(p.elapsed_ms / 1000);
            setAiSaveMsg({
              ok: true,
              text: `正在后台测试 ${aiProviderLabel((p.provider as AiProviderType) ?? aiProvider)} · ${
                p.model || aiModel
              }（思考档位 ${p.thinking_level ?? thinkingLevel}）… 已耗时 ${sec}s`,
            });
          },
        }
      );
      if (!parsed.ok) {
        setAiSaveMsg({ ok: false, text: `连通性测试失败：${parsed.data.error ?? '请求错误'}` });
      } else {
        setAiSaveMsg({
          ok: true,
          text: `连通正常！协议 ${aiProviderLabel(parsed.data.provider ?? aiProvider)} · 模型 ${
            parsed.data.model ?? aiModel
          } · 思考档位 ${parsed.data.applied_thinking ?? parsed.data.thinking_level ?? thinkingLevel} · 耗时 ${
            parsed.data.latency_ms ?? 0
          }ms`,
        });
      }
    } catch (err) {
      setAiSaveMsg({
        ok: false,
        text: err instanceof Error ? `连通性测试异常：${err.message}` : '连通性测试请求失败',
      });
    } finally {
      setAiTesting(false);
    }
  };

  const handleSaveAiConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setAiSaveMsg(null);
    setBusy(true);
    const nextSlots: Record<AiProviderType, AiProviderSlotConfig> = {
      ...providerSlots,
      [aiProvider]: {
        base_url: aiProvider === 'gemini' ? '' : aiBaseUrl.trim(),
        model: aiModel.trim(),
        thinking_level: thinkingLevel,
      },
    };
    try {
      const res = await fetch('/api/ai-config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: aiProvider,
          base_url: aiProvider === 'gemini' ? '' : aiBaseUrl.trim(),
          model: aiModel.trim(),
          thinking_level: thinkingLevel,
          providers: nextSlots,
          prompts: {
            specgen_system: promptSpecgen,
            next_episode: promptNextEp,
            comment_reply: promptComment,
            metadata_rewrite: promptMetadataRewrite,
          },
        }),
      });
      const parsed = await readJsonResponse<{ ai_config?: { provider?: AiProviderType; model?: string } }>(
        res,
        '保存 AI 配置失败'
      );
      if (!parsed.ok) {
        setAiSaveMsg({ ok: false, text: parsed.data.error ?? '保存 AI 配置失败' });
      } else {
        const savedProvider = parsed.data.ai_config?.provider ?? aiProvider;
        const savedModel = parsed.data.ai_config?.model ?? aiModel;
        setAiSaveMsg({
          ok: true,
          text: `已设为全站生效 AI：${aiProviderLabel(savedProvider)} · ${savedModel}（仅使用对应 Key，不会混用其它厂商 Key）`,
        });
        await onRefresh();
      }
    } catch (err) {
      setAiSaveMsg({
        ok: false,
        text: err instanceof Error ? `保存失败：${err.message}` : '保存 AI 配置请求失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleResetAiPrompts = () => {
    setPromptSpecgen(defaultAiConfig.prompts.specgen_system);
    setPromptNextEp(defaultAiConfig.prompts.next_episode);
    setPromptComment(defaultAiConfig.prompts.comment_reply);
    setPromptMetadataRewrite(defaultAiConfig.prompts.metadata_rewrite);
    setAiSaveMsg({ ok: true, text: '已恢复默认提示词模板，点击「保存并设为全站生效 AI」后立即生效。' });
  };

  const isPreviewDifferentFromLive =
    aiProvider !== liveProvider ||
    aiModel !== aiConfig.model ||
    (aiProvider !== 'gemini' && aiBaseUrl !== aiConfig.base_url);

  return (
    <form onSubmit={handleSaveAiConfig} className="rounded-lg border border-slate-200 bg-white p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Bot className="h-4 w-4 text-slate-500" />
            AI 引擎配置（单引擎严格隔离 · 不会跨厂商混用 Key）
          </div>
          <p className="mt-1 text-xs text-slate-500">
            全站只允许<strong>一个</strong>当前生效 AI；即使你同时存了 Gemini 和 OpenAI 的 Key，也只使用下方“当前全站生效”的那一个。
          </p>
        </div>
        <button
          type="button"
          onClick={handleResetAiPrompts}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          恢复默认提示词
        </button>
      </div>

      {/* ===== 当前全站生效 AI 状态总览 ===== */}
      <div className="rounded-lg border border-slate-200 bg-slate-900 px-4 py-3 text-white space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded bg-emerald-500/20 px-2 py-0.5 font-semibold text-emerald-300 ring-1 ring-emerald-400/30">
              当前全站生效 AI
            </span>
            <span className="font-semibold text-sm text-white">{aiProviderLabel(liveProvider)}</span>
            <span className="text-slate-400">·</span>
            <span className="font-mono text-xs text-slate-100">{aiConfig.model}</span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-300">思考档位 {aiConfig.thinking_level}</span>
          </div>
          <div className="text-xs">
            {liveKeyItem?.configured ? (
              <span className="inline-flex items-center gap-1 font-medium text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                已绑定 {liveMeta.keyLabel} (··{liveKeyItem.tail})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-medium text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5" />
                未配置 {liveMeta.keyLabel}（调用 AI 功能将提示缺 Key）
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-800 text-[11px]">
          <span className="text-slate-400">各协议独立密钥状态（点选快速切换编辑）：</span>
          {PROVIDER_ORDER.map((p) => {
            const meta = PROVIDER_META[p];
            const sec = secrets.find((s) => s.key === meta.keyName);
            const isLive = p === liveProvider;
            const isSelected = p === aiProvider;
            return (
              <button
                key={p}
                type="button"
                onClick={() => handleSelectProvider(p)}
                className={`inline-flex items-center gap-1.5 rounded px-2 py-1 font-medium transition-colors ${
                  isSelected
                    ? 'bg-white text-slate-900'
                    : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-1.5 w-1.5 rounded-full ${
                    sec?.configured ? 'bg-emerald-400' : 'bg-slate-500'
                  }`}
                />
                <span>{meta.shortName}</span>
                <span className="font-mono text-[10px] opacity-80">
                  {sec?.configured ? `··${sec.tail}` : '未填Key'}
                </span>
                {isLive && (
                  <span
                    className={`rounded px-1 py-px text-[10px] font-semibold ${
                      isSelected ? 'bg-emerald-100 text-emerald-800' : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    生效中
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ===== 协议 · 密钥 · 端点 · 模型 · 思考强度（一体化） ===== */}
      <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 text-xs">
        {isPreviewDifferentFromLive && (
          <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
            你正在编辑 <strong>{selectedMeta.shortName}</strong>（{aiModel}），尚未设为全站生效；确认可用后请点击右下角「保存并设为全站生效 AI」。
          </div>
        )}

        {/* 第 1 行：协议 + 密钥 + 保存 / 清除 */}
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="w-[230px] shrink-0">
            <label htmlFor="ai-provider-select" className="block font-medium text-slate-800">
              正在配置的协议
            </label>
            <select
              id="ai-provider-select"
              value={aiProvider}
              onChange={(e) => handleSelectProvider(e.target.value as AiProviderType)}
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="gemini">Gemini 原生协议</option>
              <option value="openai-compatible">OpenAI 兼容 (/chat/completions)</option>
              <option value="anthropic">Anthropic Claude (/v1/messages)</option>
            </select>
          </div>

          <div className="min-w-[240px] flex-1">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={`sk-${selectedKeyName}`} className="block font-medium text-slate-800">
                {selectedMeta.keyLabel}
              </label>
              {selectedKeyItem?.configured ? (
                <span
                  className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700"
                  title={`${selectedKeyItem.source === 'db' ? '已保存到数据库' : '来自 .env'} ··${selectedKeyItem.tail}`}
                >
                  <CheckCircle2 className="h-3 w-3" />
                  已配置（{selectedKeyItem.source === 'db' ? '数据库' : '.env'} ··{selectedKeyItem.tail}）
                </span>
              ) : (
                <span className="text-[10px] font-medium text-amber-600">未配置 Key</span>
              )}
            </div>
            <input
              id={`sk-${selectedKeyName}`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={aiKeyDraft}
              onChange={(e) => setAiKeyDraft(e.target.value)}
              placeholder={
                selectedKeyItem?.configured
                  ? '已配置，粘贴新 Key 可覆盖，留空不变'
                  : `粘贴 ${selectedMeta.keyLabel}`
              }
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={!aiKeyDraft.trim() || savingAiKey}
            onClick={handleSaveAiKey}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-35"
          >
            {savingAiKey ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            保存密钥
          </button>

          {selectedKeyItem?.configured && selectedKeyItem.source === 'db' && (
            <button
              type="button"
              disabled={clearingAiKey}
              onClick={handleClearAiKey}
              title="清除数据库中保存的该协议密钥"
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-40"
            >
              {clearingAiKey ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              清除 Key
            </button>
          )}
        </div>

        <div className="text-[11px] text-slate-500">{selectedMeta.note}</div>

        {aiKeyMsg ? (
          <div className={`text-[11px] font-medium ${aiKeyMsg.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
            {aiKeyMsg.text}
          </div>
        ) : null}

        {/* 第 2 行：Base URL + 模型 + 思考强度 */}
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="min-w-[260px] flex-1">
            <label htmlFor="ai-base-url" className="block font-medium text-slate-800">
              {aiProvider === 'gemini' ? 'API 端点' : 'Base URL'}
              {aiProvider !== 'gemini' && (
                <span className="ml-1 font-normal text-slate-500">留空走官方</span>
              )}
            </label>
            {aiProvider === 'gemini' ? (
              <div
                id="ai-base-url"
                className="mt-1 truncate rounded border border-slate-200 bg-slate-100/70 px-2.5 py-1.5 font-mono text-[11px] text-slate-500"
                title="Gemini 原生协议固定使用官方端点"
              >
                https://generativelanguage.googleapis.com
              </div>
            ) : (
              <input
                id="ai-base-url"
                type="text"
                value={aiBaseUrl}
                onChange={(e) => {
                  setAiBaseUrl(e.target.value);
                  updateCurrentSlot({ base_url: e.target.value });
                }}
                placeholder={selectedMeta.baseUrlPlaceholder}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px]"
              />
            )}
          </div>

          <div className="min-w-[180px] flex-1">
            <label htmlFor="ai-model-select" className="block font-medium text-slate-800">
              模型
            </label>
            <div className="mt-1 flex gap-1">
              <select
                id="ai-model-select"
                value={modelChoices.includes(aiModel) ? aiModel : ''}
                onChange={(e) => {
                  if (e.target.value) {
                    setAiModel(e.target.value);
                    updateCurrentSlot({ model: e.target.value });
                  }
                }}
                className="w-full min-w-0 rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px]"
              >
                {modelChoices.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
                {!modelChoices.includes(aiModel) && <option value="">自定义：{aiModel}</option>}
              </select>
              <button
                type="button"
                disabled={fetchingModels}
                onClick={handleFetchModels}
                title="从当前所选协议的端点拉取可用模型列表"
                className="shrink-0 rounded border border-slate-300 bg-white px-2 py-1.5 text-[11px] text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${fetchingModels ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="w-[180px] shrink-0">
            <label htmlFor="ai-thinking-level" className="block font-medium text-slate-800">
              思考强度
            </label>
            <select
              id="ai-thinking-level"
              value={thinkingLevel}
              onChange={(e) => {
                const lv = e.target.value as ThinkingLevel;
                setThinkingLevel(lv);
                updateCurrentSlot({ thinking_level: lv });
              }}
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[11px]"
            >
              <option value="max">最高档对齐 (自动)</option>
              <option value="high">high</option>
              <option value="medium">medium</option>
              <option value="low">low</option>
              <option value="off">off</option>
            </select>
          </div>
        </div>

        {/* 第 3 行：模型 ID 手填 */}
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="w-full">
            <label htmlFor="ai-model-name" className="block font-medium text-slate-800">
              模型 ID（可直接手填任意模型名）
            </label>
            <input
              id="ai-model-name"
              type="text"
              required
              value={aiModel}
              onChange={(e) => {
                setAiModel(e.target.value);
                updateCurrentSlot({ model: e.target.value });
              }}
              placeholder={selectedMeta.modelPlaceholder}
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px]"
            />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 text-xs">
        <div className="lg:col-span-2">
          <label htmlFor="prompt-specgen" className="block font-medium text-slate-700">
            SpecGen 主生成与选题系统提示词（控制 Hook 风格、时长区间、差异化规则）
          </label>
          <textarea
            id="prompt-specgen"
            rows={5}
            value={promptSpecgen}
            onChange={(e) => setPromptSpecgen(e.target.value)}
            className="mt-1 w-full rounded border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
          />
        </div>
        <div className="space-y-3">
          <div>
            <label htmlFor="prompt-next-ep" className="block font-medium text-slate-700">
              「做下一集」续集提示词
            </label>
            <textarea
              id="prompt-next-ep"
              rows={2}
              value={promptNextEp}
              onChange={(e) => setPromptNextEp(e.target.value)}
              className="mt-1 w-full rounded border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="prompt-comment" className="block font-medium text-slate-700">
              评论回复与风控起草提示词
            </label>
            <textarea
              id="prompt-comment"
              rows={2}
              value={promptComment}
              onChange={(e) => setPromptComment(e.target.value)}
              className="mt-1 w-full rounded border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* 文案改写、防重与合规提示词 */}
      <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="prompt-metadata-rewrite" className="font-semibold text-slate-800">
            标题 / 描述 / 钩子智能改写系统提示词（metadata_rewrite · 兼顾防重与合规）
          </label>
          <span className="font-mono text-[10px] text-slate-500">
            自动批量 6 条打包 + low 思考档位降本 · 输出再过本地合规守卫
          </span>
        </div>
        <textarea
          id="prompt-metadata-rewrite"
          rows={5}
          value={promptMetadataRewrite}
          onChange={(e) => setPromptMetadataRewrite(e.target.value)}
          className="w-full rounded border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
        />
        <div className="text-[11px] leading-relaxed text-slate-600">
          降本优化建议：① 优先用 <span className="font-mono text-slate-800">gemini-4-hydrogen</span> / <span className="font-mono text-slate-800">gpt-4o-mini</span> / <span className="font-mono text-slate-800">deepseek-chat</span>；② 本接口自动把 6 条打包进同一请求均摊系统提示词，并把推理自动降档至 <span className="font-mono text-slate-800">low</span>；③ 日常 200+ 条可先用「无 AI 本地防重引擎」批量分散，只对精选爆款或撞车条目点 AI 润色。
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="text-xs min-h-[20px]">
          {aiSaveMsg && (
            <span className={aiSaveMsg.ok ? 'font-medium text-emerald-700' : 'font-medium text-rose-700'}>
              {aiSaveMsg.text}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={aiTesting}
            onClick={handleTestAiConnection}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <Wifi className="h-3.5 w-3.5" />
            {aiTesting ? '测试中...' : `测试「${selectedMeta.shortName}」连通性`}
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            保存并设为全站生效 AI
          </button>
        </div>
      </div>
    </form>
  );
};
