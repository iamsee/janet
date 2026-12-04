'use client';

import { useEffect, useMemo, useState } from 'react';
import { BookMarked, Loader2, Plus, X } from 'lucide-react';
import { extractPatterns } from '@/lib/patterns';
import { extractChunks } from '@/lib/chunks';
import { formatMsClock } from '@/lib/subtitle';

interface Cue {
  index: number;
  startMs: number;
  primaryText: string;
  secondaryText?: string | null;
}

interface Props {
  open: boolean;
  cues: Cue[];
  mediaId: string;
  mediaTitle: string;
  onClose: () => void;
  onSeek?: (cueIndex: number, startMs: number) => void;
}

/**
 * 播放页「句式」面板。
 * 句式来源是「常用句式库」（what do you think / how about / it takes sb … to do），
 * 不是词频组合；默认按本集出现次数倒序。
 */
export function PatternPanel({ open, cues, mediaId, mediaTitle, onClose, onSeek }: Props) {
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);

  // 默认就是「按出现次数倒序」的平铺列表；分类只作为标签，不参与排序
  const hits = useMemo(() => (open ? extractPatterns(cues, { limit: 40 }) : []), [open, cues]);
  // 语料统计的短语动词：频次 ≥2、分散 ≥3 个 cue、PMI ≥3（Biber 频次+分散度；PMI 关联强度）
  const chunks = useMemo(() => (open ? extractChunks(cues, { limit: 10 }) : []), [open, cues]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetch('/api/patterns')
      .then((r) => r.json())
      .then((d) => {
        if (alive) setSaved(new Set((d.patterns || []).map((p: { pattern: string }) => p.pattern)));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [open]);

  if (!open) return null;

  const add = async (h: { pattern: string; example: string; exampleTrans?: string; cueIndex: number; cueStartMs: number }) => {
    setBusy(h.pattern);
    try {
      const resp = await fetch('/api/patterns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pattern: h.pattern,
          mediaId,
          mediaTitle,
          cueIndex: h.cueIndex,
          cueStartMs: h.cueStartMs,
          cueText: h.example,
          cueTrans: h.exampleTrans ?? null,
        }),
      });
      if (resp.ok) setSaved((prev) => new Set(prev).add(h.pattern));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" role="dialog" aria-modal>
      <div className="flex max-h-[85dvh] w-full max-w-[min(40rem,100vw)] flex-col rounded-t-sheet border border-line-strong bg-panel sm:rounded-sheet">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <BookMarked className="h-4 w-4 text-accent" />
              本集命中的句式（预览）
            </div>
            <div className="mt-0.5 truncate text-[11px] text-ink-3">{mediaTitle} · 来自预置句式库，按出现次数排序</div>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭" className="rounded-lg p-1.5 text-ink-3 hover:bg-ink/5">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {chunks.length > 0 && (
            <section className="mb-3">
              <div className="mb-1.5 flex items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-3">短语动词 / 高频搭配</span>
                <span className="text-[10px] text-ink-3">语料统计 · 频次+分散度+PMI</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {chunks.map((ch) => (
                  <button
                    key={ch.chunk}
                    type="button"
                    onClick={() => onSeek?.(ch.cueIndex, ch.cueStartMs)}
                    className="rounded-lg border border-line bg-ink/[0.04] px-2 py-1 text-[11px] text-ink hover:border-accent/50 hover:text-accent-ink"
                    title={`${ch.chunk}：出现 ${ch.count} 次 / ${ch.dispersion} 个片段 / PMI ${ch.pmi}`}
                  >
                    {ch.chunk} <span className="text-ink-3">×{ch.count}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {hits.length === 0 ? (
            <div className="py-12 text-center text-xs text-ink-3">
              这集里没匹配到常用句式（句式库覆盖口语、结构、连接、时态、礼貌五类）
            </div>
          ) : (
            <ul className="space-y-1.5">
              {hits.map((h) => {
                const isSaved = saved.has(h.pattern);
                return (
                  <li key={h.id} className="rounded-xl border border-line bg-ink/[0.03] px-3 py-2">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-ink break-words">{h.pattern}</span>
                          <span className="shrink-0 rounded bg-accent/15 px-1.5 text-[10px] font-semibold text-accent">
                            ×{h.count}
                          </span>
                          <span className="shrink-0 rounded bg-ink/5 px-1.5 text-[10px] text-ink-3">{h.tag}</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-ink-3">{h.zh}</div>
                        {h.example && (
                          <button
                            type="button"
                            onClick={() => onSeek?.(h.cueIndex, h.cueStartMs)}
                            className="mt-1 block w-full text-left text-[11px] text-ink-3 hover:text-accent-ink"
                          >
                            <span className="font-mono">{formatMsClock(h.cueStartMs)}</span> · {h.example}
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={isSaved || busy === h.pattern}
                        onClick={() => void add(h)}
                        className={`shrink-0 rounded-lg px-2 py-1 text-[11px] font-semibold ${
                          isSaved ? 'bg-ok/15 text-ok' : 'bg-accent text-white hover:bg-accent/90 disabled:opacity-50'
                        }`}
                        title={isSaved ? '已在句式本' : '收进句式本'}
                      >
                        {isSaved ? '已收' : busy === h.pattern ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="border-t border-line px-4 py-2 text-center">
          <a href="/patterns" className="text-[11px] font-semibold text-accent hover:underline">
            查看全库句式索引（批量挖掘 {`·`} 按出现次数倒序）→
          </a>
        </div>
      </div>
    </div>
  );
}
