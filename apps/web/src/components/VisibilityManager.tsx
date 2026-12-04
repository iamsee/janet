'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  Minus,
  Search,
  X,
} from 'lucide-react';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export type MediaVisibility = 'public' | 'private';

export interface VisibilityItem {
  id: string;
  title: string;
  series?: string | null;
  kind?: string | null;
  visibility: MediaVisibility;
}

export interface VisibilityManagerProps {
  /** 当前可见的媒体条目（父级 /api/media 的结果） */
  items: VisibilityItem[];
  /** 提交成功后的刷新回调（父级重新拉取 /api/media） */
  onChanged: () => void | Promise<void>;
  /** 抽屉开合（受控可选，不传则组件内部管理） */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 自定义触发器（不传则渲染默认按钮） */
  trigger?: React.ReactElement;
  className?: string;
}

type FilterKey = 'all' | 'public' | 'private';

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'public', label: '公开' },
  { key: 'private', label: '私有' },
];

const KIND_LABEL: Record<string, string> = {
  video: '视频',
  audio: '音频',
  pdf: 'PDF',
  text: '文本',
  document: '文档',
};

const BATCH_LIMIT = 500;
const UNGROUPED = '未分组';

function seriesKey(item: VisibilityItem) {
  const series = (item.series || '').trim();
  return series || UNGROUPED;
}

/**
 * 公开状态管理抽屉：批量 / 按系列 / 按筛选结果选中后，一键取消公开或重新公开。
 * 只做界面与请求编排，数据来源与刷新由父级提供（见 VisibilityManagerProps）。
 */
export function VisibilityManager({
  items,
  onChanged,
  open,
  onOpenChange,
  trigger,
  className,
}: VisibilityManagerProps) {
  const [innerOpen, setInnerOpen] = React.useState(false);
  const controlled = open !== undefined;
  const sheetOpen = controlled ? open : innerOpen;

  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<FilterKey>('all');
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [confirmAs, setConfirmAs] = React.useState<MediaVisibility | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => setMounted(true), []);

  /** 打开抽屉时拉一次真数据：父级 props 可能是几分钟前的快照 */
  const [liveItems, setLiveItems] = React.useState<VisibilityItem[] | null>(null);
  React.useEffect(() => {
    if (!sheetOpen) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch('/api/media?limit=1000', { cache: 'no-store' });
        const data = (await res.json()) as { items?: Array<Record<string, unknown>> };
        const mapped: VisibilityItem[] = (data.items || [])
          .filter((x) => typeof x.id === 'string')
          .map((x) => ({
            id: String(x.id),
            title: String(x.title || ''),
            series: String(x.series || ''),
            kind: String(x.kind || ''),
            visibility: x.visibility === 'public' ? 'public' : 'private',
          }));
        if (alive && mapped.length) setLiveItems(mapped);
      } catch {
        /* 拉取失败就退回 props */
      }
    })();
    return () => {
      alive = false;
    };
  }, [sheetOpen]);
  const effectiveItems = liveItems ?? items;

  React.useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 4000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const counts = React.useMemo(() => {
    let pub = 0;
    for (const item of effectiveItems) if (item.visibility === 'public') pub += 1;
    return { public: pub, private: effectiveItems.length - pub, total: effectiveItems.length };
  }, [effectiveItems]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return effectiveItems.filter((item) => {
      if (filter !== 'all' && item.visibility !== filter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) || seriesKey(item).toLowerCase().includes(q)
      );
    });
  }, [effectiveItems, filter, query]);

  const groups = React.useMemo(() => {
    const map = new Map<string, VisibilityItem[]>();
    for (const item of filtered) {
      const key = seriesKey(item);
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    }
    return Array.from(map.entries()).sort(([a], [b]) => {
      if (a === UNGROUPED) return 1;
      if (b === UNGROUPED) return -1;
      return a.localeCompare(b, 'zh-Hans-CN');
    });
  }, [filtered]);

  const visibleIds = React.useMemo(() => filtered.map((item) => item.id), [filtered]);
  const selectedCount = React.useMemo(
    () => visibleIds.reduce((n, id) => (selected.has(id) ? n + 1 : n), 0),
    [visibleIds, selected]
  );
  const allVisibleSelected = visibleIds.length > 0 && selectedCount === visibleIds.length;

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (!controlled) setInnerOpen(next);
      if (!next) {
        setConfirmAs(null);
        setFeedback(null);
      }
      onOpenChange?.(next);
    },
    [controlled, onOpenChange]
  );

  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setConfirmAs(null);
  };

  const toggleSeries = (list: VisibilityItem[]) => {
    setSelected((prev) => {
      const next = new Set(prev);
      const every = list.every((item) => next.has(item.id));
      for (const item of list) {
        if (every) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
    setConfirmAs(null);
  };

  const toggleAllVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) for (const id of visibleIds) next.delete(id);
      else for (const id of visibleIds) next.add(id);
      return next;
    });
    setConfirmAs(null);
  };

  const toggleGroup = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const targetIds = React.useMemo(
    () => visibleIds.filter((id) => selected.has(id)).slice(0, BATCH_LIMIT),
    [visibleIds, selected]
  );

  async function submit(visibility: MediaVisibility) {
    if (targetIds.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const response = await fetch('/api/media/visibility', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: targetIds, visibility }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        updated?: number;
        skipped?: number;
        error?: string;
      };
      if (!response.ok) {
        setFeedback({ tone: 'warn', text: data.error || `提交失败（${response.status}）` });
        return;
      }
      const updated = data.updated ?? 0;
      const skipped = data.skipped ?? 0;
      setFeedback({
        tone: skipped > 0 ? 'warn' : 'ok',
        text:
          visibility === 'private'
            ? `已取消公开 ${updated} 条${skipped ? `，跳过 ${skipped} 条` : ''}`
            : `已公开 ${updated} 条${skipped ? `，跳过 ${skipped} 条` : ''}`,
      });
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of targetIds) next.delete(id);
        return next;
      });
      setConfirmAs(null);
      setLiveItems((prev) =>
        prev
          ? prev.map((it) => (targetIds.includes(it.id) ? { ...it, visibility } : it))
          : prev
      );
      await onChanged();
    } catch (err) {
      setFeedback({ tone: 'warn', text: err instanceof Error ? err.message : '网络请求失败' });
    } finally {
      setSubmitting(false);
    }
  }

  const publicShare = counts.total > 0 ? Math.round((counts.public / counts.total) * 100) : 0;

  return (
    <Sheet open={sheetOpen} onOpenChange={handleOpenChange}>
      {trigger ? (
        <SheetTrigger render={trigger} />
      ) : (
        <SheetTrigger
          className={cn(
            buttonVariants({ variant: 'secondary', size: 'sm' }),
            'h-10 shrink-0 whitespace-nowrap sm:h-9'
          )}
        >
          <EyeOff className="size-4" strokeWidth={1.5} />
          管理公开状态
        </SheetTrigger>
      )}

      <SheetContent side="right" showClose={false} className={cn('w-[min(560px,100vw)]', className)}>
        <SheetHeader className="gap-3 py-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <SheetTitle>公开状态管理</SheetTitle>
              <SheetDescription>
                全库 {counts.total} 条，公开 {counts.public} 条，私有 {counts.private} 条
              </SheetDescription>
            </div>
            <SheetClose
              aria-label="关闭"
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent/60"
            >
              <X className="size-4" strokeWidth={1.5} />
            </SheetClose>
          </div>
          <div
            className="flex h-1 w-full overflow-hidden rounded-full bg-raised"
            role="img"
            aria-label={`公开占比 ${publicShare}%`}
          >
            <div className="h-full rounded-full bg-accent" style={{ width: `${publicShare}%` }} />
          </div>
        </SheetHeader>

        <div className="flex flex-col gap-3 border-b border-line px-4 py-3">
          <label className="relative block">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3"
              strokeWidth={1.5}
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索标题或系列"
              aria-label="搜索标题或系列"
              inputSize="md"
              className="h-11 pl-8"
            />
          </label>

          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 rounded-control border border-line bg-deep p-1">
              {FILTERS.map(({ key, label }) => {
                const active = filter === key;
                const count =
                  key === 'all' ? counts.total : key === 'public' ? counts.public : counts.private;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setFilter(key);
                      setConfirmAs(null);
                    }}
                    className={cn(
                      'inline-flex h-11 items-center gap-1 rounded-control px-3 text-[13px] font-medium transition-colors sm:h-9',
                      active
                        ? 'bg-surface text-ink shadow-[inset_0_0_0_1px_var(--line-strong)]'
                        : 'text-ink-2 hover:text-ink'
                    )}
                  >
                    {label}
                    <span className="tabular-nums text-ink-3">{count}</span>
                  </button>
                );
              })}
            </div>
            <span className="tabular-nums text-xs text-ink-3">
              已选 {selectedCount} / {visibleIds.length}
            </span>
          </div>

          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={toggleAllVisible}
              disabled={visibleIds.length === 0}
              className="inline-flex h-11 items-center gap-1.5 rounded-control px-2 text-[13px] font-medium text-ink-2 transition-colors hover:text-ink disabled:opacity-45"
            >
              <span
                aria-hidden
                className={cn(
                  'inline-flex size-4 items-center justify-center rounded-[4px] border',
                  allVisibleSelected ? 'border-accent bg-accent text-white' : 'border-line-strong'
                )}
              >
                {allVisibleSelected && <Check className="size-3" strokeWidth={2} />}
              </span>
              {allVisibleSelected ? '取消全选' : `全选 ${visibleIds.length} 条`}
            </button>
            <button
              type="button"
              onClick={() => {
                setSelected(new Set());
                setConfirmAs(null);
              }}
              disabled={selectedCount === 0}
              className="inline-flex h-11 items-center rounded-control px-2 text-[13px] font-medium text-ink-3 transition-colors hover:text-ink disabled:opacity-45"
            >
              清空选择
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {groups.length === 0 ? (
            <p className="px-2 py-8 text-center text-[13px] text-ink-3">没有匹配的条目</p>
          ) : (
            groups.map(([series, list]) => {
              const isCollapsed = collapsed.has(series);
              const allSeriesSelected = list.every((item) => selected.has(item.id));
              const seriesPublic = list.filter((item) => item.visibility === 'public').length;
              return (
                <section key={series} className="mb-1">
                  <div className="flex items-center gap-1 rounded-control px-1">
                    {/* 分组级勾选：整组一次选中/取消（移动端主要入口，44px 热区） */}
                    <button
                      type="button"
                      onClick={() => toggleSeries(list)}
                      role="checkbox"
                      aria-checked={allSeriesSelected}
                      aria-label={`${allSeriesSelected ? '取消选择' : '选择'}整个分组 ${series}（${list.length} 条）`}
                      className="flex size-11 shrink-0 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink"
                    >
                      <span
                        className={cn(
                          'flex size-4 items-center justify-center rounded-[4px] border transition-colors',
                          allSeriesSelected
                            ? 'border-accent bg-accent text-white'
                            : list.some((item) => selected.has(item.id))
                              ? 'border-accent bg-accent/15 text-accent-ink'
                              : 'border-line-strong'
                        )}
                      >
                        {allSeriesSelected ? (
                          <Check className="size-3" strokeWidth={2.5} />
                        ) : list.some((item) => selected.has(item.id)) ? (
                          <Minus className="size-3" strokeWidth={2.5} />
                        ) : null}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleGroup(series)}
                      aria-expanded={!isCollapsed}
                      className="inline-flex h-11 min-w-0 flex-1 items-center gap-1.5 rounded-control px-1 text-left text-[13px] font-medium text-ink transition-colors hover:text-ink-2"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="size-4 shrink-0 text-ink-3" strokeWidth={1.5} />
                      ) : (
                        <ChevronDown className="size-4 shrink-0 text-ink-3" strokeWidth={1.5} />
                      )}
                      <span className="truncate">{series}</span>
                      <span className="shrink-0 tabular-nums text-xs font-normal text-ink-3">
                        {list.length} 条 · 公开 {seriesPublic}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleSeries(list)}
                      className="inline-flex h-11 shrink-0 items-center rounded-control px-2 text-xs font-medium text-ink-2 transition-colors hover:text-ink"
                    >
                      {allSeriesSelected ? '取消' : `全选 ${list.length}`}
                    </button>
                  </div>

                  {!isCollapsed && (
                    <ul className="flex flex-col">
                      {list.map((item) => {
                        const checked = selected.has(item.id);
                        const isPublic = item.visibility === 'public';
                        return (
                          <li key={item.id}>
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={checked}
                              onClick={() => toggleOne(item.id)}
                              className={cn(
                                'flex min-h-11 w-full items-center gap-3 rounded-control px-2 py-1.5 text-left transition-colors',
                                checked ? 'bg-surface' : 'hover:bg-surface/70'
                              )}
                            >
                              <span
                                aria-hidden
                                className={cn(
                                  'inline-flex size-5 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
                                  checked
                                    ? 'border-accent bg-accent text-white'
                                    : 'border-line-strong bg-transparent'
                                )}
                              >
                                {checked && <Check className="size-3.5" strokeWidth={2} />}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[13px] text-ink">{item.title}</span>
                                <span className="mt-0.5 block text-xs text-ink-3">
                                  {KIND_LABEL[item.kind || ''] || item.kind || '资源'}
                                </span>
                              </span>
                              <span
                                className={cn(
                                  'inline-flex shrink-0 items-center gap-1 rounded-[4px] border px-1.5 py-0.5 text-xs',
                                  isPublic
                                    ? 'border-accent/40 text-accent-ink'
                                    : 'border-line text-ink-3'
                                )}
                              >
                                {isPublic ? (
                                  <Eye className="size-3.5" strokeWidth={1.5} />
                                ) : (
                                  <EyeOff className="size-3.5" strokeWidth={1.5} />
                                )}
                                {isPublic ? '公开' : '私有'}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              );
            })
          )}
        </div>

        {confirmAs && (
          <div className="border-t border-line bg-deep px-4 py-3" role="alertdialog" aria-live="polite">
            <p className="text-[13px] text-ink">
              {confirmAs === 'private'
                ? `这 ${targetIds.length} 条会从公开页消失`
                : `这 ${targetIds.length} 条会出现在公开页`}
            </p>
            <p className="mt-0.5 text-xs text-ink-2">
              {selectedCount > BATCH_LIMIT
                ? `单次最多 ${BATCH_LIMIT} 条，本次提交前 ${BATCH_LIMIT} 条`
                : confirmAs === 'private'
                  ? '确认后立即生效，可随时重新公开'
                  : '确认后任何人可见，可随时取消公开'}
            </p>
            <div className="mt-3 flex items-center gap-2">
              <Button
                variant={confirmAs === 'private' ? 'danger' : 'primary'}
                className="h-11"
                disabled={submitting}
                onClick={() => void submit(confirmAs)}
              >
                {submitting && <Loader2 className="size-4 animate-spin" strokeWidth={1.5} />}
                {submitting ? '提交中' : confirmAs === 'private' ? '确认取消公开' : '确认公开'}
              </Button>
              <Button
                variant="ghost"
                className="h-11"
                disabled={submitting}
                onClick={() => setConfirmAs(null)}
              >
                返回
              </Button>
            </div>
          </div>
        )}

        <SheetFooter className="gap-2 px-4 py-3">
          <Button
            variant="danger"
            className="h-11 sm:min-w-28"
            disabled={selectedCount === 0 || submitting}
            onClick={() => setConfirmAs('private')}
          >
            <EyeOff className="size-4" strokeWidth={1.5} />
            取消公开
          </Button>
          <Button
            variant="secondary"
            className="h-11 sm:min-w-28"
            disabled={selectedCount === 0 || submitting}
            onClick={() => setConfirmAs('public')}
          >
            <Eye className="size-4" strokeWidth={1.5} />
            公开
          </Button>
        </SheetFooter>
      </SheetContent>

      {mounted && feedback
        ? createPortal(
            <div
              role="status"
              aria-live="polite"
              className="fixed bottom-4 right-4 z-[60] flex max-w-[min(360px,calc(100vw-32px))] items-start gap-2 rounded-panel border border-line-strong bg-panel px-3 py-2.5 shadow-[0_16px_40px_-16px_rgba(0,0,0,0.7)]"
            >
              <span
                className={cn(
                  'mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full',
                  feedback.tone === 'ok' ? 'bg-ok/15 text-ok' : 'bg-warn/15 text-warn'
                )}
              >
                <Check className="size-3" strokeWidth={2} />
              </span>
              <p className="flex-1 text-[13px] leading-5 text-ink">{feedback.text}</p>
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => setFeedback(null)}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-surface hover:text-ink"
              >
                <X className="size-3.5" strokeWidth={1.5} />
              </button>
            </div>,
            document.body
          )
        : null}
    </Sheet>
  );
}

export default VisibilityManager;
