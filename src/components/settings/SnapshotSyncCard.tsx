import React, { useRef, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileJson,
  Lock,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type { WorkspaceMergeSummary } from '../../domain/types';

interface SnapshotSyncCardProps {
  onRefresh: () => Promise<void>;
  busy: boolean;
  setBusy: (v: boolean) => void;
}

function isVaultFile(parsed: unknown): boolean {
  return Boolean(
    parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).schema_version === 'shorts-studio-vault/1'
  );
}

export const SnapshotSyncCard: React.FC<SnapshotSyncCardProps> = ({ onRefresh, busy, setBusy }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingSnapshot, setPendingSnapshot] = useState<unknown>(null);
  const [pendingFileName, setPendingFileName] = useState<string>('');
  const [preview, setPreview] = useState<WorkspaceMergeSummary | null>(null);
  const [pasteMode, setPasteMode] = useState(false);
  const [pastedJson, setPastedJson] = useState('');
  const [copiedSnapshot, setCopiedSnapshot] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Encrypted Vault export state
  const [vaultExportOpen, setVaultExportOpen] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [showExportPassphrase, setShowExportPassphrase] = useState(false);

  // Encrypted Vault import unlock state
  const [pendingVaultEnvelope, setPendingVaultEnvelope] = useState<unknown>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [showImportPassphrase, setShowImportPassphrase] = useState(false);
  const [restoreCredentials, setRestoreCredentials] = useState(true);

  const runDryRunPreview = async (parsed: unknown, label: string, passphrase?: string) => {
    setMsg(null);
    if (isVaultFile(parsed) && !passphrase?.trim()) {
      setPendingSnapshot(null);
      setPreview(null);
      setPendingVaultEnvelope(parsed);
      setPendingFileName(label);
      setRestoreCredentials(true);
      return;
    }

    setBusy(true);
    try {
      const res = await fetch('/api/import-merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snapshot: parsed,
          dry_run: true,
          passphrase: passphrase?.trim() || undefined,
          restore_credentials: restoreCredentials,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.needs_passphrase) {
          setPendingVaultEnvelope(parsed);
          setPendingFileName(label);
          setPreview(null);
          setPendingSnapshot(null);
          return;
        }
        setPreview(null);
        setPendingSnapshot(null);
        setMsg({ ok: false, text: data.error ?? '快照预检失败' });
        return;
      }
      setPendingVaultEnvelope(isVaultFile(parsed) ? parsed : null);
      setPendingSnapshot(parsed);
      setPendingFileName(label);
      setPreview(data.summary as WorkspaceMergeSummary);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? `快照解析失败：${err.message}` : '快照预检请求失败' });
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      setImportPassphrase('');
      await runDryRunPreview(parsed, file.name);
    } catch {
      setMsg({ ok: false, text: '所选文件不是合法的 JSON 格式，请检查是否从导出按钮下载。' });
    }
  };

  const handlePastePreview = async () => {
    try {
      const parsed = JSON.parse(pastedJson);
      setImportPassphrase('');
      await runDryRunPreview(parsed, '粘贴的 JSON 快照');
    } catch {
      setMsg({ ok: false, text: '粘贴的内容不是合法的 JSON 格式。' });
    }
  };

  const handleCopySnapshot = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/export');
      const text = await res.text();
      if (!res.ok) {
        setMsg({ ok: false, text: '读取导出快照失败' });
        return;
      }
      await navigator.clipboard.writeText(text);
      setCopiedSnapshot(true);
      setTimeout(() => setCopiedSnapshot(false), 2000);
      setMsg({
        ok: true,
        text: '已复制最新工作台 JSON 快照（含更新后的 Spec 标题/调校/审校状态/合集与表现数据），请去部署端「粘贴 JSON → 预检合并」。',
      });
    } catch (err) {
      setMsg({
        ok: false,
        text: err instanceof Error ? `复制失败：${err.message}，请改用「导出普通快照 (.json)」` : '复制快照失败',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUnlockVaultPreview = async () => {
    if (!pendingVaultEnvelope) return;
    if (importPassphrase.trim().length < 8) {
      setMsg({ ok: false, text: '请输入导出时设置的备份口令（至少 8 个字符）' });
      return;
    }
    await runDryRunPreview(pendingVaultEnvelope, pendingFileName, importPassphrase);
  };

  const handleExportVault = async () => {
    setMsg(null);
    if (exportPassphrase.trim().length < 8) {
      setMsg({ ok: false, text: '请设置至少 8 位备份口令，用于加密 API 凭据与 YouTube OAuth 令牌' });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/export-vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: exportPassphrase }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMsg({ ok: false, text: data.error ?? '导出加密完整备份失败' });
        return;
      }
      const env = data.envelope;
      const blob = new Blob([JSON.stringify(env, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `shorts-studio-vault-${new Date().toISOString().slice(0, 10)}.vault.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      const meta = env?.meta ?? {};
      const warnSuffix =
        Array.isArray(data.warnings) && data.warnings.length > 0
          ? `（注意：${data.warnings.join('；')}）`
          : '';
      setExportPassphrase('');
      setVaultExportOpen(false);
      setMsg({
        ok: true,
        text: `已导出加密完整备份：含 ${meta.secrets_count ?? 0} 项凭据、${meta.oauth_channels ?? 0} 个频道 OAuth 授权、${
          meta.specs ?? 0
        } 条 Spec。下次沙箱重启后导入即可一键恢复。${warnSuffix}`,
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? `导出失败：${err.message}` : '导出请求失败' });
    } finally {
      setBusy(false);
    }
  };

  const handleApplyMerge = async () => {
    if (!pendingSnapshot) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/import-merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snapshot: pendingSnapshot,
          dry_run: false,
          passphrase: importPassphrase.trim() || undefined,
          restore_credentials: restoreCredentials,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMsg({ ok: false, text: data.error ?? '合并写入失败' });
        return;
      }
      const s = data.summary as WorkspaceMergeSummary;
      setPendingSnapshot(null);
      setPendingVaultEnvelope(null);
      setPreview(null);
      setImportPassphrase('');
      setPastedJson('');
      setPasteMode(false);
      await onRefresh();
      const credNote = s.credentials_restored
        ? `已恢复 ${s.vault_secrets_count ?? 0} 项凭据与 ${s.vault_oauth_channels?.length ?? 0} 个频道 OAuth`
        : '已保留本地 OAuth 授权';
      setMsg({
        ok: true,
        text: `合并完成（${credNote}）：新增 Spec ${s.addedSpecs} 条（更新 ${s.updatedSpecs} 条）、视频排期/发布 ${
          s.addedVideos + s.updatedVideos
        } 条、远端表现 ${s.addedRemoteVideos + s.updatedRemoteVideos} 条、已发标记 ${s.addedManualLinks} 条。`,
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? `合并写入失败：${err.message}` : '合并请求失败' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <div className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <ArrowLeftRight className="h-4 w-4 text-slate-500" />
            双端同步与加密完整备份（含凭据 + OAuth 一键恢复）
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            沙箱磁盘 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">data/studio-db.json</code>{' '}
            存储内容与发布记录：可一键复制或导出 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">.json</code> 快照同步到你的部署端（<strong>已更新的 Spec 文案/音画调校/审校状态/合集也会随快照增量覆盖同步</strong>），同时保护对端 OAuth 与凭据不被覆盖；代码层改动仍需通过 GitHub 发布更新到部署端。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setVaultExportOpen((v) => !v);
              setMsg(null);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
          >
            <Lock className="h-3.5 w-3.5" />
            导出加密完整备份 (.vault.json)
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCopySnapshot()}
            className="inline-flex items-center gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-900 hover:bg-sky-100 disabled:opacity-50"
          >
            <Copy className="h-3.5 w-3.5" />
            {copiedSnapshot ? '✓ 已复制快照 JSON' : '一键复制快照 JSON'}
          </button>

          <a
            href="/api/export"
            download={`shorts-studio-snapshot-${new Date().toISOString().slice(0, 10)}.json`}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5" />
            导出普通快照 (.json)
          </a>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.vault.json,application/json"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            导入备份 / 快照
          </button>

          <button
            type="button"
            onClick={() => setPasteMode((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <FileJson className="h-3.5 w-3.5" />
            {pasteMode ? '收起粘贴框' : '粘贴 JSON'}
          </button>
        </div>
      </div>

      {vaultExportOpen && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50/60 p-4 space-y-2.5 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-emerald-950">
            <ShieldCheck className="h-4 w-4 text-emerald-700" />
            设置备份加密口令（至少 8 位）
          </div>
          <p className="text-[11px] text-emerald-900">
            系统会使用您输入的口令对所有网页保存的 API 凭据、YouTube 频道 OAuth Refresh Token 及全部工坊数据做 AES-256-GCM 加密。口令不会保存在服务器上，请妥善记住。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[240px] flex-1">
              <label htmlFor="vault-export-passphrase" className="sr-only">
                加密备份导出口令
              </label>
              <input
                id="vault-export-passphrase"
                type={showExportPassphrase ? 'text' : 'password'}
                value={exportPassphrase}
                onChange={(e) => setExportPassphrase(e.target.value)}
                placeholder="输入至少 8 位备份加密口令…"
                autoComplete="new-password"
                className="w-full rounded border border-emerald-300 bg-white py-1.5 pl-3 pr-9 font-mono text-xs text-slate-900 focus:border-emerald-700 focus:outline-none"
              />
              <button
                type="button"
                aria-label={showExportPassphrase ? '隐藏导出口令' : '显示导出口令'}
                onClick={() => setShowExportPassphrase((v) => !v)}
                className="absolute inset-y-0 right-1.5 flex items-center px-1 text-slate-400 hover:text-slate-700"
              >
                {showExportPassphrase ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <button
              type="button"
              disabled={busy || exportPassphrase.trim().length < 8}
              onClick={handleExportVault}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-4 py-1.5 font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              加密并下载 .vault.json
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setVaultExportOpen(false);
                setExportPassphrase('');
              }}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {pasteMode && (
        <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3">
          <textarea
            rows={4}
            value={pastedJson}
            onChange={(e) => setPastedJson(e.target.value)}
            placeholder="将另一端 /api/export 返回的 JSON 或 .vault.json 内容粘贴到这里…"
            className="w-full rounded border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy || pastedJson.trim().length < 5}
              onClick={handlePastePreview}
              className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
            >
              预检合并差异
            </button>
          </div>
        </div>
      )}

      {Boolean(pendingVaultEnvelope) && !preview && (
        <div className="rounded-md border border-amber-200 bg-amber-50/70 p-4 space-y-2.5 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-amber-950">
            <Lock className="h-4 w-4 text-amber-700" />
            检测到加密完整备份（{pendingFileName}）· 请输入备份口令解锁
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[240px] flex-1">
              <label htmlFor="vault-import-passphrase" className="sr-only">
                加密备份解锁口令
              </label>
              <input
                id="vault-import-passphrase"
                type={showImportPassphrase ? 'text' : 'password'}
                value={importPassphrase}
                onChange={(e) => setImportPassphrase(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleUnlockVaultPreview();
                  }
                }}
                placeholder="输入导出时设置的备份口令…"
                autoComplete="current-password"
                className="w-full rounded border border-amber-300 bg-white py-1.5 pl-3 pr-9 font-mono text-xs text-slate-900 focus:border-amber-700 focus:outline-none"
              />
              <button
                type="button"
                aria-label={showImportPassphrase ? '隐藏解锁口令' : '显示解锁口令'}
                onClick={() => setShowImportPassphrase((v) => !v)}
                className="absolute inset-y-0 right-1.5 flex items-center px-1 text-slate-400 hover:text-slate-700"
              >
                {showImportPassphrase ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <button
              type="button"
              disabled={busy || importPassphrase.trim().length < 8}
              onClick={handleUnlockVaultPreview}
              className="rounded-md bg-slate-900 px-4 py-1.5 font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              解密并预检差异
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPendingVaultEnvelope(null);
                setImportPassphrase('');
              }}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {preview && (
        <div className="rounded-md border border-sky-200 bg-sky-50/70 p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-sky-950">
              预检完成（{pendingFileName}）· 请确认增量合并结果：
            </div>
            {preview.vault_encrypted ? (
              <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800">
                含加密凭据 {preview.vault_secrets_count ?? 0} 项 · OAuth 频道{' '}
                {preview.vault_oauth_channels?.length ? preview.vault_oauth_channels.join(', ') : '0 个'}
              </span>
            ) : (
              preview.preservedLocalOAuthChannels.length > 0 && (
                <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800">
                  已锁定保护 OAuth：{preview.preservedLocalOAuthChannels.join(', ')}
                </span>
              )
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono tabular-nums">
            <div className="rounded border border-sky-200 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Specs 创意规格</div>
              <div className="mt-0.5 font-semibold text-slate-900">
                +{preview.addedSpecs} 新增 / {preview.updatedSpecs} 升级
              </div>
            </div>
            <div className="rounded border border-sky-200 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">排期与已发记录</div>
              <div className="mt-0.5 font-semibold text-slate-900">
                +{preview.addedVideos} 新增 / {preview.updatedVideos} 同步
              </div>
            </div>
            <div className="rounded border border-sky-200 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">远端表现与 CSV 留存</div>
              <div className="mt-0.5 font-semibold text-slate-900">
                +{preview.addedRemoteVideos} 新增 / {preview.updatedRemoteVideos} 更新
              </div>
            </div>
            <div className="rounded border border-sky-200 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">渲染/评论/手动标记</div>
              <div className="mt-0.5 font-semibold text-slate-900">
                +{preview.addedRenders + preview.addedComments + preview.addedManualLinks} 项
              </div>
            </div>
          </div>

          {preview.vault_encrypted && (
            <label className="flex items-center gap-2 rounded border border-emerald-200 bg-white px-3 py-2 text-xs text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={restoreCredentials}
                onChange={(e) => setRestoreCredentials(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              <span>
                同时恢复加密备份里的 API 凭据（{preview.vault_secrets_count ?? 0} 项）与频道 YouTube OAuth 授权（
                {preview.vault_oauth_channels?.length ?? 0} 个）
              </span>
            </label>
          )}

          {(preview.newSpecsPreview.length > 0 ||
            (preview.updatedSpecsPreview?.length ?? 0) > 0 ||
            preview.updatedVideosPreview.length > 0) && (
            <div className="rounded border border-sky-200/80 bg-white p-2.5 text-[11px] text-slate-700 space-y-1">
              {preview.newSpecsPreview.slice(0, 4).map((s) => (
                <div key={s.id} className="truncate">
                  + 新增 Spec [{s.status}]：{s.title}
                </div>
              ))}
              {preview.updatedSpecsPreview?.slice(0, 4).map((s) => (
                <div key={`upd-${s.id}`} className="truncate text-sky-800">
                  ↻ 更新 Spec [{s.status}]：{s.title}
                </div>
              ))}
              {preview.updatedVideosPreview.slice(0, 4).map((v) => (
                <div key={v.id} className="truncate text-emerald-800">
                  ↻ 同步视频 [{v.state}
                  {v.yt_video_id ? ` · ${v.yt_video_id}` : ''}]：{v.title}
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPreview(null);
                setPendingSnapshot(null);
                setPendingVaultEnvelope(null);
                setImportPassphrase('');
              }}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleApplyMerge}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-4 py-1.5 font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              确认增量合并写入当前工作台
            </button>
          </div>
        </div>
      )}

      {msg && (
        <div
          className={`rounded border px-3 py-2 text-xs font-medium ${
            msg.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {msg.text}
        </div>
      )}
    </div>
  );
};
