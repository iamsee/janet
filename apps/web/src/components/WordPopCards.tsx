'use client';

import { BookMarked } from 'lucide-react';
import { useEffect, useState } from 'react';

/**
 * 生词飘卡：视频播放到含「生词本」单词的句子时，从右下角飘到画面右上角的小卡片。
 *
 * 为什么不用 toast：一句话里可能有 3–4 个生词，必须能同时看到、又互不遮挡，
 * 所以做成「右上角纵向队列 + 每张 2.6s 自动退场」，尺寸压到 40px 高，
 * 34vh 的手机视频区也放得下 3 张。
 */
export interface WordPopCard {
  id: number;
  word: string;
  gloss: string;
}

/**
 * 卡片停留时长：按「要读多少字」给时间，而不是一刀切。
 *
 * 业界口径（查过）：
 *  - Android Toast LENGTH_LONG = 3.5s（只够看一眼，不适合读释义）
 *  - Material Design Snackbar：**最少 4s**，带操作可到 10s
 *  - iOS 通知横幅：约 5s 自动收起
 *  - WCAG 2.2.1 / NN/g：需要阅读的临时信息，至少给 5s 量级
 * 所以取 3.8s 起步 + 每字 150ms，上限 6s（原来的 2.6s 明显偏短）。
 */
const MIN_TTL_MS = 3800;
const MAX_TTL_MS = 6000;
const PER_CHAR_MS = 150;
/** 退场动画时长：与 globals.css 的 word-pop-out 保持一致 */
const OUT_MS = 160;

function ttlFor(card: WordPopCard): number {
  const chars = (card.gloss || card.word).length;
  return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, 3800 + chars * PER_CHAR_MS));
}

export function WordPopCards({
  cards,
  onDone,
}: {
  cards: WordPopCard[];
  onDone: (id: number) => void;
}) {
  return (
    <div
      className="pointer-events-none absolute right-2 top-[calc(max(0.4rem,env(safe-area-inset-top,0px))+2.75rem)] z-40 flex w-[min(56vw,13rem)] flex-col items-end gap-2"
      aria-hidden="true"
      data-word-pop="true"
    >
      {cards.map((card) => (
        <PopCard key={card.id} card={card} onDone={onDone} />
      ))}
    </div>
  );
}

function PopCard({ card, onDone }: { card: WordPopCard; onDone: (id: number) => void }) {
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const ttl = ttlFor(card);
    const out = window.setTimeout(() => setLeaving(true), ttl - OUT_MS);
    const done = window.setTimeout(() => onDone(card.id), ttl);
    return () => {
      window.clearTimeout(out);
      window.clearTimeout(done);
    };
  }, [card.id, card.gloss, card.word, onDone]);

  return (
    <div
      className={`w-full rounded-control border border-white/15 bg-black/72 px-2 py-1 backdrop-blur ${
        leaving ? 'word-pop-out' : 'word-pop-in'
      }`}
    >
      <div className="flex items-center gap-1">
        <span className="min-w-0 truncate text-[13px] font-medium leading-[18px] text-white">
          {card.word}
        </span>
        <BookMarked className="size-3 shrink-0 text-white/40" strokeWidth={1.5} />
      </div>
      {card.gloss ? (
        <div className="truncate text-[11px] leading-[14px] text-white/70">{card.gloss}</div>
      ) : null}
    </div>
  );
}
