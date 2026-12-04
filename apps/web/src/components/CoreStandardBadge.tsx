'use client';

import { useState } from 'react';
import { Info } from 'lucide-react';
import { Sheet, SheetContent } from './ui/sheet';
import {
  coverageFromContent,
  difficultyFromContent,
  difficultyFromTokens,
  oxfordListTotal,
} from '@/lib/oxford';

export interface CoreStandardData {
  uniqueWords: number;
  core3000: number;
  core5000: number;
  tokenLevels?: Record<string, number> | null;
  /** 词汇口径 v2：内容词分布、内容词总数、非考纲实词/专名/语气词 */
  contentLevels?: Record<string, number> | null;
  contentTokens?: number;
  offLexical?: number;
  offProper?: number;
  offFiller?: number;
  offTypes?: number;
}

interface CoreStandardBadgeProps {
  data: CoreStandardData;
  /** 用于浮窗标题（片子名） */
  title?: string;
  className?: string;
  /** 播放页元信息行位置紧：隐藏「占目标」（卡片仍保留） */
  hideTarget?: boolean;
  /** 更紧凑：不画双色条（播放页那一行放不下），只留等级 + 两个百分比 */
  dense?: boolean;
}

/**
 * 词汇标准：难度（CEFR）+ 考纲/非考纲构成 + 占目标。
 *
 * 这是个「可复核的静态事实」：
 * - 难度：内容词（剔除功能词/专名/语气词）按 CEFR 累计到 90%，再按非考纲实词比例修正；
 * - 构成：考纲覆盖 vs 非考纲实词，一根双色条 + 两个百分比，一眼看出「好学 / 生词多」；
 * - 占目标：本片去重核心词 ÷ 词表总数（广度），卡片保留。
 */
export function CoreStandardBadge({ data, title, className = '', hideTarget = false, dense = false }: CoreStandardBadgeProps) {
  const [open, setOpen] = useState(false);
  const level =
    difficultyFromContent(data.contentLevels, data.contentTokens || 0, data.offLexical || 0) ??
    difficultyFromTokens(data.tokenLevels ?? null);
  const total3000 = oxfordListTotal('ox3000');
  const total5000 = oxfordListTotal('ox5000');
  const pct3000 = data.core3000 > 0 ? (data.core3000 / total3000) * 100 : 0;
  const pct5000 = data.core5000 > 0 ? (data.core5000 / total5000) * 100 : 0;

  const contentTokens = data.contentTokens || 0;
  const offLexical = data.offLexical || 0;
  const coverage = coverageFromContent(contentTokens, offLexical);
  const offRate = coverage == null ? null : 1 - coverage;
  if (!level && data.core3000 === 0) return null;

  return (
    <>
      <span
        role="button"
        tabIndex={0}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
          }
        }}
        className={`inline-flex cursor-pointer items-center gap-x-1.5 whitespace-nowrap ${dense ? '' : 'flex-wrap gap-y-0.5'} ${className}`}
        title="点击查看这个标准的算法"
      >
        {level && <span className="text-ink-2">{level}</span>}
        {coverage != null && (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="text-ink-3/50">·</span>
            {!dense && (
              <span className="inline-flex h-1 w-9 shrink-0 overflow-hidden rounded-full bg-ink/10" aria-hidden>
                <span className="h-full bg-accent/70" style={{ width: `${coverage * 100}%` }} />
                <span className="h-full bg-ink-3/40" style={{ width: `${(1 - coverage) * 100}%` }} />
              </span>
            )}
            <span className="text-ink-3 tabular-nums">考纲 {(coverage * 100).toFixed(0)}%</span>
            <span className="text-ink-3/50">·</span>
            <span className="text-ink-3 tabular-nums">非考纲 {((offRate ?? 0) * 100).toFixed(0)}%</span>
          </span>
        )}
        <span className="ml-0.5 inline-flex items-center gap-1 whitespace-nowrap">
          {!hideTarget && (
            <span className="text-accent-ink tabular-nums">占目标 {pct3000.toFixed(1)}%</span>
          )}
          <Info className="size-3 shrink-0 text-ink-3/70" strokeWidth={1.75} />
        </span>
      </span>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          className="px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3"
        >
          <h2 className="text-sm font-medium text-ink">这个标准怎么来的</h2>
          {title && <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-ink-2">{title}</p>}

          <dl className="mt-3 space-y-2 text-[12px] leading-5">
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-ink-2">难度（CEFR）</dt>
              <dd className="font-mono tabular-nums text-ink">{level ?? '—'}</dd>
            </div>
            {coverage != null && (
              <>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-ink-2">考纲覆盖（内容词）</dt>
                  <dd className="font-mono tabular-nums text-accent-ink">{(coverage * 100).toFixed(1)}%</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-ink-2">非考纲实词</dt>
                  <dd className="font-mono tabular-nums text-ink">
                    {(100 - coverage * 100).toFixed(1)}%
                    {data.offTypes ? <span className="ml-1 text-ink-3">（{data.offTypes} 个词头）</span> : null}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-ink-2">专有名词（不计难度）</dt>
                  <dd className="font-mono tabular-nums text-ink-3">
                    {data.offProper && contentTokens > 0
                      ? `${Math.round((data.offProper / Math.max(1, contentTokens + data.offProper)) * 100)}%`
                      : '—'}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-ink-2">内容词总数</dt>
                  <dd className="font-mono tabular-nums text-ink">{contentTokens}</dd>
                </div>
              </>
            )}
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-ink-2">本片去重词</dt>
              <dd className="font-mono tabular-nums text-ink">{data.uniqueWords}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-ink-2">其中牛津 3000 核心词</dt>
              <dd className="font-mono tabular-nums text-ink">{data.core3000}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-ink-2">占目标（{total3000.toLocaleString()} 词）</dt>
              <dd className="font-mono tabular-nums text-accent-ink">{pct3000.toFixed(1)}%</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-ink-2">占牛津 5000（{total5000.toLocaleString()} 词）</dt>
              <dd className="font-mono tabular-nums text-ink-2">{pct5000.toFixed(1)}%</dd>
            </div>
          </dl>

          <p className="mt-3 text-[11px] leading-4 text-ink-3">
            难度 = 内容词按 A1→C1 累计到 90% 得到基线，再按非考纲实词比例修正：5% 以内不调整，之后每多 10% 上调一档（最多两档）。
            考纲/非考纲按台词出现次数统计，分母是内容词（剔除 the/a/is、语气词与专有名词）；专有名词单独列出，不参与难度。
            覆盖 95% 可基本看懂，98% 接近无障碍。
          </p>
        </SheetContent>
      </Sheet>
    </>
  );
}
