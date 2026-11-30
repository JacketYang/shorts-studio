import React, { useRef, useState } from 'react';
import { ArrowLeftRight, CheckCircle2, Download, FileJson, Upload } from 'lucide-react';
import type { WorkspaceMergeSummary } from '../../domain/types';

interface SnapshotSyncCardProps {
  onRefresh: () => Promise<void>;
  busy: boolean;
  setBusy: (v: boolean) => void;
}

export const SnapshotSyncCard: React.FC<SnapshotSyncCardProps> = ({ onRefresh, busy, setBusy }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingSnapshot, setPendingSnapshot] = useState<unknown>(null);
  const [pendingFileName, setPendingFileName] = useState<string>('');
  const [preview, setPreview] = useState<WorkspaceMergeSummary | null>(null);
  const [pasteMode, setPasteMode] = useState(false);
  const [pastedJson, setPastedJson] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const runDryRunPreview = async (parsed: unknown, label: string) => {
    setMsg(null);
    setBusy(true);
    try {
      const res = await fetch('/api/import-merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshot: parsed, dry_run: true }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPreview(null);
        setPendingSnapshot(null);
        setMsg({ ok: false, text: data.error ?? '快照预检失败' });
        return;
      }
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
      await runDryRunPreview(parsed, file.name);
    } catch {
      setMsg({ ok: false, text: '所选文件不是合法的 JSON 格式，请检查是否从「导出工作台快照」下载。' });
    }
  };

  const handlePastePreview = async () => {
    try {
      const parsed = JSON.parse(pastedJson);
      await runDryRunPreview(parsed, '粘贴的 JSON 快照');
    } catch {
      setMsg({ ok: false, text: '粘贴的内容不是合法的 JSON 格式。' });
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
        body: JSON.stringify({ snapshot: pendingSnapshot, dry_run: false }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMsg({ ok: false, text: data.error ?? '合并写入失败' });
        return;
      }
      const s = data.summary as WorkspaceMergeSummary;
      setPendingSnapshot(null);
      setPreview(null);
      setPastedJson('');
      setPasteMode(false);
      await onRefresh();
      setMsg({
        ok: true,
        text: `合并完成（已保留本地 OAuth 授权）：新增 Spec ${s.addedSpecs} 条（更新 ${s.updatedSpecs} 条）、视频排期/发布 ${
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <ArrowLeftRight className="h-4 w-4 text-slate-500" />
            双端工作台数据合并与快照备份（无数据库增量同步）
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            当前未接外置共享数据库，沙箱与 GitHub 自动部署环境各自保存本地 JSON。可随时在一端导出快照并到另一端<strong>增量合并</strong>：自动按{' '}
            <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">spec_hash</code> /{' '}
            <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">workbench_id</code> /{' '}
            <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">yt_video_id</code> 去重，且<strong>严格保留当前环境的 OAuth 授权与凭据</strong>。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <a
            href="/api/export"
            download={`shorts-studio-snapshot-${new Date().toISOString().slice(0, 10)}.json`}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5" />
            导出当前快照 (.json)
          </a>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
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
            导入并合并另一端快照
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

      {pasteMode && (
        <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3">
          <textarea
            rows={4}
            value={pastedJson}
            onChange={(e) => setPastedJson(e.target.value)}
            placeholder="将另一端 /api/export 返回的 JSON 粘贴到这里…"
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

      {preview && (
        <div className="rounded-md border border-sky-200 bg-sky-50/70 p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-sky-950">
              预检完成（{pendingFileName}）· 请确认增量合并结果：
            </div>
            {preview.preservedLocalOAuthChannels.length > 0 && (
              <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800">
                已锁定保护 OAuth：{preview.preservedLocalOAuthChannels.join(', ')}
              </span>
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

          {(preview.newSpecsPreview.length > 0 || preview.updatedVideosPreview.length > 0) && (
            <div className="rounded border border-sky-200/80 bg-white p-2.5 text-[11px] text-slate-700 space-y-1">
              {preview.newSpecsPreview.slice(0, 4).map((s) => (
                <div key={s.id} className="truncate">
                  + 新增 Spec [{s.status}]：{s.title}
                </div>
              ))}
              {preview.updatedVideosPreview.slice(0, 4).map((v) => (
                <div key={v.id} className="truncate text-emerald-800">
                  ↻ 同步视频 [{v.state}{v.yt_video_id ? ` · ${v.yt_video_id}` : ''}]：{v.title}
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
