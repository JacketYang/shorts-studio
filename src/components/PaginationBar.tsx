import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export function paginateSlice<T>(
  items: readonly T[],
  requestedPage: number,
  pageSize: number
): {
  items: T[];
  page: number;
  totalPages: number;
  totalItems: number;
  startIndex: number;
  endIndex: number;
} {
  const safeSize = Math.max(1, pageSize);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const page = Math.min(Math.max(1, requestedPage), totalPages);
  const startIndex = (page - 1) * safeSize;
  const endIndex = Math.min(totalItems, startIndex + safeSize);
  return {
    items: items.slice(startIndex, endIndex),
    page,
    totalPages,
    totalItems,
    startIndex,
    endIndex,
  };
}

interface PaginationBarProps {
  page: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  pageSizeOptions?: number[];
  unitLabel?: string;
  compact?: boolean;
}

export const PaginationBar: React.FC<PaginationBarProps> = ({
  page,
  pageSize,
  totalItems,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions,
  unitLabel = '条',
  compact = false,
}) => {
  const totalPages = Math.max(1, Math.ceil(totalItems / Math.max(1, pageSize)));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(totalItems, safePage * pageSize);

  if (totalItems === 0) return null;
  if (totalPages === 1 && !onPageSizeChange) {
    return compact ? null : (
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-3 py-2 text-[11px] text-slate-500 font-mono tabular-nums">
        <span>
          共 {totalItems} {unitLabel}（当前全部展示）
        </span>
      </div>
    );
  }

  // Build compact numeric page window (max 5 page numbers)
  const pages: Array<number | 'ellipsis-left' | 'ellipsis-right'> = [];
  if (totalPages <= 5) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    if (safePage > 3) pages.push('ellipsis-left');
    const winStart = Math.max(2, safePage - 1);
    const winEnd = Math.min(totalPages - 1, safePage + 1);
    for (let i = winStart; i <= winEnd; i++) pages.push(i);
    if (safePage < totalPages - 2) pages.push('ellipsis-right');
    pages.push(totalPages);
  }

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 ${
        compact ? 'pt-2 text-[11px]' : 'border-t border-slate-100 px-3 py-2.5 text-xs'
      } text-slate-600`}
    >
      <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
        <span>
          第 {start}–{end} {unitLabel} / 共 {totalItems} {unitLabel}（第 {safePage}/{totalPages} 页）
        </span>
        {onPageSizeChange && pageSizeOptions && pageSizeOptions.length > 0 && (
          <select
            aria-label="每页显示数量"
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700"
          >
            {pageSizeOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt} {unitLabel}/页
              </option>
            ))}
          </select>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center gap-1 font-mono tabular-nums">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onPageChange(safePage - 1)}
            aria-label="上一页"
            className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
          >
            <ChevronLeft className="h-3 w-3" />
            <span>上一页</span>
          </button>

          {!compact &&
            pages.map((p, idx) =>
              typeof p === 'number' ? (
                <button
                  key={p}
                  type="button"
                  onClick={() => onPageChange(p)}
                  className={`min-w-[26px] rounded border px-1.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    p === safePage
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {p}
                </button>
              ) : (
                <span key={`${p}-${idx}`} className="px-1 text-slate-400">
                  …
                </span>
              )
            )}

          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(safePage + 1)}
            aria-label="下一页"
            className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
          >
            <span>下一页</span>
            <ChevronRight className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
};
