'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  BookMarked,
  Check,
  Loader2,
  Play,
  Plus,
  Quote,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { formatMsClock } from '@/lib/subtitle';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface PatternRecord {
  id: number;
  pattern: string;
  mediaId: string | null;
  mediaTitle: string | null;
  cueIndex: number | null;
  cueStartMs: number | null;
  cueText: string | null;
  cueTrans: string | null;
  note: string | null;
  createdAt: string;
}

export interface IndexedPattern {
  id: string;
  canonical: string;
  zh: string | null;
  tag: string | null;
  kind: 'library' | 'syntax';
  count: number;
  videos: number;
  example: {
    mediaId: string;
    mediaTitle: string;
    cueIndex: number;
    startMs: number;
    text: string;
    trans: string;
  } | null;
}

interface JobState {
  status: string;
  progress: number;
  total?: number;
  message: string | null;
  finished_at: string | null;
}

interface Props {
  initialIndex: IndexedPattern[];
  initialSaved: PatternRecord[];
  initialJob: JobState | null;
  indexTotal: number;
  isAdmin: boolean;
}

type Tab = 'index' | 'saved';
type KindFilter = 'all' | 'library' | 'syntax';

/**
 * 句式本 = 全库索引（批量跑出来的）+ 我收进来的。
 * 默认按出现次数倒序，次数只做标注，不作为筛选门槛。
 */
export function PatternsView({ initialIndex, initialSaved, initialJob, indexTotal, isAdmin }: Props) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('index');
  const [kind, setKind] = useState<KindFilter>('all');
  const [q, setQ] = useState('');
  const [visible, setVisible] = useState(60);

  const [saved, setSaved] = useState<PatternRecord[]>(initialSaved);
  const [savedKeys, setSavedKeys] = useState<Set<string>>(
    () => new Set(initialSaved.map((p) => p.pattern.toLowerCase()))
  );
  const [busy, setBusy] = useState<string | null>(null);

  const [job, setJob] = useState<JobState | null>(initialJob);
  const [starting, setStarting] = useState(false);

  const running = job?.status === 'queued' || job?.status === 'running';

  // 索引任务进度轮询：只有在跑的时候才轮询，跑完刷新一次服务端数据
  useEffect(() => {
    if (!running) return;
    let alive = true;
    const timer = setInterval(async () => {
      try {
        const resp = await fetch('/api/patterns/index');
        const data = (await resp.json()) as { job: JobState | null };
        if (!alive) return;
        setJob(data.job);
        if (data.job && (data.job.status === 'done' || data.job.status === 'error')) {
          router.refresh();
        }
      } catch {
        /* 忽略轮询失败 */
      }
    }, 2500);
    return () => { alive = false; clearInterval(timer); };
  }, [running, router]);

  const rebuild = async () => {
    setStarting(true);
    try {
      const resp = await fetch('/api/patterns/index', { method: 'POST' });
      const data = (await resp.json()) as { jobId?: number; status?: string };
      if (resp.ok) {
        setJob((prev) => ({
          status: data.status || 'queued',
          progress: prev?.status === 'running' ? prev.progress : 0,
          message: '已提交，等待索引服务接单',
          finished_at: null,
        }));
      }
    } finally {
      setStarting(false);
    }
  };

  const filteredIndex = useMemo(() => {
    const s = q.trim().toLowerCase();
    return initialIndex.filter((p) => {
      if (kind !== 'all' && p.kind !== kind) return false;
      if (!s) return true;
      return (
        p.canonical.toLowerCase().includes(s) ||
        (p.zh || '').includes(s) ||
        (p.example?.text || '').toLowerCase().includes(s)
      );
    });
  }, [initialIndex, kind, q]);

  const filteredSaved = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return saved;
    return saved.filter(
      (p) => p.pattern.toLowerCase().includes(s) || (p.cueText || '').toLowerCase().includes(s)
    );
  }, [saved, q]);

  const addToSaved = async (p: IndexedPattern) => {
    setBusy(p.id);
    try {
      const resp = await fetch('/api/patterns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pattern: p.canonical,
          mediaId: p.example?.mediaId ?? null,
          mediaTitle: p.example?.mediaTitle ?? null,
          cueIndex: p.example?.cueIndex ?? null,
          cueStartMs: p.example?.startMs ?? null,
          cueText: p.example?.text ?? null,
          cueTrans: p.example?.trans ?? null,
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { id?: number };
        setSavedKeys((prev) => new Set(prev).add(p.canonical.toLowerCase()));
        setSaved((prev) => [
          {
            id: data.id ?? Date.now(),
            pattern: p.canonical,
            mediaId: p.example?.mediaId ?? null,
            mediaTitle: p.example?.mediaTitle ?? null,
            cueIndex: p.example?.cueIndex ?? null,
            cueStartMs: p.example?.startMs ?? null,
            cueText: p.example?.text ?? null,
            cueTrans: p.example?.trans ?? null,
            note: null,
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ]);
      }
    } finally {
      setBusy(null);
    }
  };

  const removeSaved = async (it: PatternRecord) => {
    setSaved((prev) => prev.filter((x) => x.id !== it.id));
    setSavedKeys((prev) => {
      const next = new Set(prev);
      next.delete(it.pattern.toLowerCase());
      return next;
    });
    try {
      const resp = await fetch(`/api/patterns?id=${it.id}`, { method: 'DELETE' });
      if (!resp.ok) {
        setSaved(initialSaved);
      }
    } catch {
      setSaved(initialSaved);
    }
  };

  const totalVideos = initialJob?.total || 0;
  const updatedAt = initialJob?.finished_at ? new Date(initialJob.finished_at) : null;

  return (
    <main className="mx-auto w-full min-w-0 max-w-5xl space-y-4 px-4 py-6 sm:px-6">
      {/* 顶部：与生词本互切 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-medium text-ink">句式本</h1>
          <p className="mt-0.5 text-xs text-ink-2">
            全库 {totalVideos || '—'} 个视频批量挖掘 · 默认按出现次数倒序 · 点时间戳回跳原句
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-line bg-ink/5 p-0.5 text-xs">
            <Link href="/wordbook" className="rounded-md px-3 py-1 font-medium text-ink-2 hover:text-ink">
              生词
            </Link>
            <span className="rounded-md bg-accent px-3 py-1 font-medium text-white">句式</span>
          </div>
          {isAdmin && (
            <Button variant="ghost" size="sm" className="h-8 gap-1.5 px-2.5 text-xs" onClick={() => void rebuild()} disabled={starting || running}>
              {starting || running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              {running ? `索引中 ${job?.progress ?? 0}%` : '重建索引'}
            </Button>
          )}
        </div>
      </div>

      {isAdmin && running && (
        <div className="rounded-xl border border-accent/30 bg-accent/10 px-3 py-2 text-xs text-accent-ink">
          {job?.message || '索引服务正在处理全部字幕…'}
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink/10">
            <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${job?.progress ?? 0}%` }} />
          </div>
        </div>
      )}
      {isAdmin && !running && job?.status === 'error' && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          上次索引失败：{job.message}
        </div>
      )}

      {/* 主卡 */}
      <div className="space-y-3 rounded-2xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTab('index')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                tab === 'index' ? 'bg-accent text-white' : 'bg-ink/5 text-ink-2 hover:text-ink'
              }`}
            >
              <Quote className="h-3.5 w-3.5" />
              全库索引 {indexTotal}
            </button>
            <button
              type="button"
              onClick={() => setTab('saved')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                tab === 'saved' ? 'bg-accent text-white' : 'bg-ink/5 text-ink-2 hover:text-ink'
              }`}
            >
              <BookMarked className="h-3.5 w-3.5" />
              我的句式本 {saved.length}
            </button>
          </div>

          <div className="relative w-full min-w-0 sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" />
            <Input
              value={q}
              onChange={(e) => { setQ(e.target.value); setVisible(60); }}
              placeholder="搜索句式 / 中文 / 原句"
              className="pl-8"
            />
          </div>
        </div>

        {tab === 'index' && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {([
              ['all', '全部'],
              ['library', '预置句式库'],
              ['syntax', '句法挖掘'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => { setKind(key); setVisible(60); }}
                className={`rounded-full px-2.5 py-1 ${
                  kind === key ? 'bg-accent/15 font-medium text-accent' : 'bg-ink/5 text-ink-2 hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
            <span className="ml-auto text-ink-3">
              {filteredIndex.length} 条 · 共 {initialIndex.reduce((n, p) => n + p.count, 0)} 次出现
              {updatedAt ? ` · ${updatedAt.toISOString().slice(0, 10)} 更新` : ''}
            </span>
          </div>
        )}

        {tab === 'index' ? (
          filteredIndex.length === 0 ? (
            <div className="py-14 text-center text-sm text-ink-2">
              索引为空。去「学习资源库 → 重建句式索引」跑一次全量任务。
            </div>
          ) : (
            <>
              <ul className="space-y-1.5">
                {filteredIndex.slice(0, visible).map((p) => {
                  const isSaved = savedKeys.has(p.canonical.toLowerCase());
                  return (
                    <li key={p.id} className="rounded-xl border border-line bg-ink/[0.03] px-3 py-2.5">
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink break-words">{p.canonical}</span>
                            <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                              ×{p.count}
                            </span>
                            <span className="shrink-0 rounded bg-ink/5 px-1.5 py-0.5 text-[10px] text-ink-3">
                              {p.videos} 个视频
                            </span>
                            {p.tag && (
                              <span className="shrink-0 rounded bg-ink/5 px-1.5 py-0.5 text-[10px] text-ink-3">{p.tag}</span>
                            )}
                            <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                              p.kind === 'library' ? 'bg-ok/10 text-ok' : 'bg-accent/10 text-accent'
                            }`}>
                              {p.kind === 'library' ? '预置库' : '句法'}
                            </span>
                          </div>
                          {p.zh && <div className="mt-0.5 text-[11px] text-ink-2">{p.zh}</div>}
                          {p.example && p.example.text && (
                            <Link
                              href={`/watch/${p.example.mediaId}?t=${p.example.startMs}&cue=${p.example.cueIndex}`}
                              className="mt-1 line-clamp-2 block text-[11px] text-ink-3 hover:text-accent-ink"
                            >
                              <span className="font-mono">{formatMsClock(p.example.startMs)}</span>
                              {' · '}
                              {p.example.text}
                              {p.example.trans ? <span className="text-ink-3">（{p.example.trans}）</span> : null}
                            </Link>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={isSaved || busy === p.id}
                          onClick={() => void addToSaved(p)}
                          className={`shrink-0 rounded-lg px-2 py-1.5 text-[11px] font-medium ${
                            isSaved ? 'bg-ok/15 text-ok' : 'bg-accent text-white hover:bg-accent/90 disabled:opacity-50'
                          }`}
                          title={isSaved ? '已在句式本' : '收进我的句式本'}
                        >
                          {isSaved ? <Check className="h-3.5 w-3.5" /> : busy === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {visible < filteredIndex.length && (
                <button
                  type="button"
                  onClick={() => setVisible((v) => v + 80)}
                  className="mx-auto block rounded-lg bg-ink/5 px-4 py-1.5 text-xs text-ink-2 hover:bg-ink/10"
                >
                  再显示 80 条（剩 {filteredIndex.length - visible}）
                </button>
              )}
            </>
          )
        ) : filteredSaved.length === 0 ? (
          <div className="py-14 text-center text-sm text-ink-2">
            还没有收进句式本。在「全库索引」里点右侧 + 即可。
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {filteredSaved.map((it) => (
              <div key={it.id} className="min-w-0 rounded-2xl border border-line bg-panel p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-ink break-words [overflow-wrap:anywhere]">{it.pattern}</div>
                    {it.cueText && (
                      <div className="mt-1 text-xs text-ink-2 break-words [overflow-wrap:anywhere]">{it.cueText}</div>
                    )}
                    {it.cueTrans && (
                      <div className="mt-0.5 text-xs text-ink-3 break-words [overflow-wrap:anywhere]">{it.cueTrans}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void removeSaved(it)}
                    className="shrink-0 rounded-lg p-1.5 text-ink-3 hover:bg-red-500/15 hover:text-red-500 relative after:absolute after:-inset-2 after:content-['']"
                    title="从句式本移除"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="min-w-0 truncate text-ink-3">{it.mediaTitle || it.mediaId || '手动添加'}</span>
                  {it.mediaId && it.cueStartMs != null ? (
                    <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[11px]">
                      <Link
                        href={`/watch/${it.mediaId}?t=${it.cueStartMs}&cue=${it.cueIndex ?? 0}`}
                        className="inline-flex items-center gap-1"
                      >
                        <Play className="h-3 w-3" />
                        {formatMsClock(it.cueStartMs)}
                      </Link>
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
