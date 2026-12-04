'use client';

import React from 'react';
import { cleanWordToken, generateLemmaCandidates } from '@/lib/lemma';
import { isOxfordOrVariant } from '@/lib/word-class';

interface ClickableSubtitleLineProps {
  text: string;
  savedWords?: Set<string>;
  examWords?: Set<string>;
  activeWord?: string | null;
  className?: string;
  /** 该词是否属于核心词表（用于轻提示，不影响点词） */
  isCoreWord?: (raw: string) => boolean;
  onWordClick: (word: string, rect: DOMRect) => void;
}

const WORD_SPLIT_RE = /([A-Za-z]+(?:'[A-Za-z]+)?)/g;



function normalizeToken(token: string): string {
  return cleanWordToken(token) || token.toLowerCase();
}

function matchesWordSet(wordSet: Set<string> | undefined, rawToken: string): boolean {
  if (!wordSet || wordSet.size === 0) return false;
  const lower = rawToken.toLowerCase();
  if (wordSet.has(lower)) return true;
  const norm = normalizeToken(rawToken);
  if (wordSet.has(norm)) return true;
  for (const cand of generateLemmaCandidates(norm)) {
    if (wordSet.has(cand)) return true;
  }
  return false;
}

export function ClickableSubtitleLine({
  text,
  savedWords,
  examWords,
  activeWord,
  className = '',
  isCoreWord,
  onWordClick,
}: ClickableSubtitleLineProps) {
  if (!text) return null;

  // Defense-in-depth: sanitize control characters, ligatures and non-standard whitespace before tokenizing
  const cleanText = text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/[\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g, ' ')
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/\uFB05/g, 'ft')
    .replace(/\uFB06/g, 'st');

  // Split by whitespace first so punctuation attached to words (e.g. win.") never wraps onto an orphan line
  const chunks = cleanText.split(/(\s+)/);

  return (
    <span className={className}>
      {chunks.map((chunk, chunkIdx) => {
        if (!chunk) return null;
        if (/^\s+$/.test(chunk)) {
          return <React.Fragment key={chunkIdx}>{chunk}</React.Fragment>;
        }

        const subParts = chunk.split(WORD_SPLIT_RE);
        return (
          <span key={chunkIdx} className="whitespace-nowrap">
            {subParts.map((part, idx) => {
              if (!part) return null;
              const isWord = /^[A-Za-z]+(?:'[A-Za-z]+)?$/.test(part);
              if (!isWord) {
                return <React.Fragment key={idx}>{part}</React.Fragment>;
              }
              const norm = normalizeToken(part);
              const isSaved = matchesWordSet(savedWords, part);
              const isExam = !isSaved && matchesWordSet(examWords, part);
              const isActive = activeWord && normalizeToken(activeWord) === norm;
              const isCore = !isSaved && !isExam && Boolean(isCoreWord?.(part));
              // 非考纲实词：句中大写视为专有名词（不标）；是否在词表用牛津全表判断，
              // 不能用 isCoreWord（那个只标 B1+，A1/A2 会漏判成非考纲）。
              // 首字母大写一律视为专有名词（人名/地名/品牌）不标注；
              // 句首大写的普通词会漏标，这是有意的取舍——宁可少标，不误导用户去记人名。
              const isCapitalized = /^[A-Z]/.test(part);
              const isOffList =
                !isSaved && !isExam && !isCapitalized && part.length > 1 && !isOxfordOrVariant(part);

              return (
                <button
                  key={idx}
                  type="button"
                  data-word-token="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    onWordClick(part, e.currentTarget.getBoundingClientRect());
                  }}
                  className={`inline cursor-pointer rounded-[3px] px-[1.5px] text-left transition-colors hover:bg-accent/55 hover:text-ink ${
                    isActive
                      ? 'bg-accent/75 text-white ring-1 ring-accent-ink'
                      : isSaved
                        ? 'bg-accent/20 font-bold text-accent-ink underline decoration-accent decoration-2 underline-offset-4'
                        : isExam
                          // 考纲词：绿色 + 2px 点线 —— 「要额外记」
                          ? 'text-ok underline decoration-ok decoration-dotted decoration-2 underline-offset-4'
                          : isCore
                            // 核心词表（B1+，非本集考纲）：中性色 1px 点线 —— 「眼熟即可」
                            ? 'underline decoration-ink-3/60 decoration-dotted decoration-1 underline-offset-4'
                            : isOffList
                              // 非考纲/超纲：灰色虚线 1px —— 「不用记」；用线型区分，不只靠颜色（色盲友好）
                              ? 'text-ink-3 underline decoration-ink-3/35 decoration-dashed decoration-1 underline-offset-4'
                              : ''
                  }`}
                >
                  {part}
                </button>
              );
            })}
          </span>
        );
      })}
    </span>
  );
}
