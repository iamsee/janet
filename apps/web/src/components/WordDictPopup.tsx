'use client';

import {
  BookOpen,
  Check,
  BookmarkCheck,
  BookmarkPlus,
  Compass,
  ExternalLink,
  Layers,
  Loader2,
  Repeat,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { goSignIn } from '@/lib/signin';
import { isOxfordOrVariant } from '@/lib/word-class';
import { playWordAudio, warmUpVoices } from '@/lib/audio';
import type { DictEntry } from '@/lib/dictionary';
import type { ContextRepetition, RootAffixAnalysis } from '@/lib/ai';
import { useBackClose } from '@/lib/back-handler';

export interface AnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface WordPopupContext {
  rawWord: string;
  mediaId: string;
  mediaTitle: string;
  cueIndex: number;
  cueStartMs: number;
  cueText: string;
  cueTrans: string;
  anchorRect?: AnchorRect;
}

interface WordDictPopupProps {
  context: WordPopupContext | null;
  accent: 'us' | 'uk';
  autoPlay: boolean;
  isAuthenticated: boolean;
  isSavedInWordbook: boolean;
  /** 该词属于核心词表时的等级（A1…B2），不在词表则为 null */
  coreLevel?: string | null;
  /** 是否已标记「我认识」 */
  isKnownWord?: boolean;
  onMarkKnown?: (word: string) => void;
  onClose: () => void;
  onWordSaved: (word: string) => void;
  onWordRemoved: (word: string) => void;
}

export function WordDictPopup({
  context,
  accent,
  autoPlay,
  isAuthenticated,
  isSavedInWordbook,
  coreLevel = null,
  isKnownWord = false,
  onMarkKnown,
  onClose,
  onWordSaved,
  onWordRemoved,
}: WordDictPopupProps) {
  useBackClose(context !== null, onClose);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [queryWord, setQueryWord] = useState('');
  /** 在弹窗内点同源词时切换查询目标（null = 用外部点击的原词） */
  const [localWord, setLocalWord] = useState<string | null>(null);
  const [entry, setEntry] = useState<DictEntry | null>(null);
  const [saved, setSaved] = useState(isSavedInWordbook);
  const [speakingAccent, setSpeakingAccent] = useState<'us' | 'uk' | null>(null);

  // 提前加载系统语音，避免第一次点发音时 getVoices() 还是空数组
  useEffect(() => {
    warmUpVoices();
  }, []);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // CCC Methodology Tabs
  const [activeTab, setActiveTab] = useState<'dict' | 'ccc' | 'context'>('dict');
  const [rootAffix, setRootAffix] = useState<RootAffixAnalysis | null>(null);
  const [loadingRootAffix, setLoadingRootAffix] = useState(false);
  const [contextData, setContextData] = useState<ContextRepetition | null>(null);
  const [libraryExamples, setLibraryExamples] = useState<
    Array<{ sourceTitle: string; text: string; page?: number }>
  >([]);
  const [loadingContext, setLoadingContext] = useState(false);

  /** 当前生效的词：异步结果回来时用它判断是否已被切走（防止旧词结果覆盖新词） */
  const currentWordRef = useRef('');
  /** 当前 tab：换词后按 tab 重新拉取，避免闭包读到旧值 */
  const activeTabRef = useRef<'dict' | 'ccc' | 'context'>('dict');

  const popupRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; placement: 'above' | 'below' } | null>(
    null
  );

  useLayoutEffect(() => {
    if (!context) {
      setPos(null);
      return;
    }

    const computePosition = () => {
      const el = popupRef.current;
      const vv = typeof window !== 'undefined' ? window.visualViewport : null;
      const vw = Math.round(vv?.width ?? window.innerWidth);
      const vh = Math.round(vv?.height ?? window.innerHeight);
      const margin = 12;
      const gap = 8;
      // 手机端顶栏（约 52px + 安全区）会盖住弹层：给顶部留出下限
      const isMobile = window.matchMedia('(max-width: 768px)').matches;
      const safeTop = isMobile
        ? Math.max(margin, 52 + (Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sat')) || 0))
        : margin;
      const cardW = el?.offsetWidth || Math.min(vw - margin * 2, 390);
      const cardH = el?.offsetHeight || 280;

      const anchor = context.anchorRect;
      if (!anchor) {
        setPos({
          left: Math.max(margin, Math.round((vw - cardW) / 2)),
          top: Math.max(safeTop, vh - cardH - 80),
          placement: 'above',
        });
        return;
      }

      // Center horizontally around the clicked word, clamped inside viewport
      const desiredLeft = anchor.left + anchor.width / 2 - cardW / 2;
      const left = Math.round(Math.max(margin, Math.min(vw - cardW - margin, desiredLeft)));

      // Decide above vs below based on available space
      const spaceAbove = anchor.top - margin - gap;
      const spaceBelow = vh - anchor.bottom - margin - gap;

      let placement: 'above' | 'below';
      let top: number;

      if (spaceBelow >= cardH) {
        // Fits cleanly below unless word is in lower third and above also fits nicely
        if (anchor.top > vh * 0.62 && spaceAbove >= cardH) {
          placement = 'above';
          top = anchor.top - gap - cardH;
        } else {
          placement = 'below';
          top = anchor.bottom + gap;
        }
      } else if (spaceAbove >= cardH) {
        placement = 'above';
        top = anchor.top - gap - cardH;
      } else if (spaceAbove > spaceBelow) {
        placement = 'above';
        top = Math.max(margin, anchor.top - gap - cardH);
      } else {
        placement = 'below';
        top = Math.min(vh - cardH - margin, anchor.bottom + gap);
      }

      setPos({
        left,
        top: Math.round(Math.max(safeTop, Math.min(vh - cardH - margin, top))),
        placement,
      });
    };

    computePosition();
    window.addEventListener('resize', computePosition);
    return () => window.removeEventListener('resize', computePosition);
  }, [context, loading, entry]);

  useEffect(() => {
    setLocalWord(null);
  }, [context?.rawWord, context?.cueIndex]);

  useEffect(() => {
    setSaved(isSavedInWordbook);
  }, [isSavedInWordbook, context?.rawWord]);

  useEffect(() => {
    if (!context) return;
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setErrorMsg(null);
      const lookupTarget = localWord || context.rawWord;
      try {
        const resp = await fetch(`/api/dict/lookup?word=${encodeURIComponent(lookupTarget)}`);
        const data = (await resp.json()) as {
          queryWord: string;
          entry: DictEntry | null;
          inWordbook?: boolean;
        };
        if (cancelled) return;
        setQueryWord(data.queryWord || lookupTarget);
        setEntry(data.entry);
        if (typeof data.inWordbook === 'boolean') {
          setSaved(data.inWordbook);
        }
        if (autoPlay && !localWord) {
          // 读「点下去的那个词」（You're），不要读词典还原后的词元（you）：
          // 用内置语音时这个差别会被直接听出来
          const target = context.rawWord || data.queryWord || data.entry?.displayWord || '';
          if (target) {
            setSpeakingAccent(accent);
            playWordAudio(target, accent).finally(() => {
              if (!cancelled) setSpeakingAccent(null);
            });
          }
        }
      } catch {
        if (!cancelled) setErrorMsg('词典查询失败，请重试');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [context, localWord, accent, autoPlay]);

  const targetWord = entry?.word || queryWord || context?.rawWord.toLowerCase() || '';
  /** 非考纲词：不在牛津 3000/5000（提示「听懂即可」，收藏仍可用） */
  const isOffListWord = targetWord ? !isOxfordOrVariant(targetWord) : false;
  const displayWord = entry?.displayWord || queryWord || context?.rawWord || '';

  const loadRootAffix = async (word: string, ctxText?: string) => {
    if (!word) return;
    setLoadingRootAffix(true);
    try {
      const resp = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'root-affix', word, contextSentence: ctxText }),
      });
      const data = (await resp.json()) as { ok?: boolean; result?: RootAffixAnalysis };
      if (currentWordRef.current !== word) return; // 已经切到别的词，丢弃
      if (data.ok && data.result) {
        setRootAffix(data.result);
      }
    } catch {
      // ignore
    } finally {
      setLoadingRootAffix(false);
    }
  };

  const loadContextRepetitions = async (word: string) => {
    if (!word) return;
    setLoadingContext(true);
    try {
      const [resContext, resLib] = await Promise.all([
        fetch('/api/ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'context', word }),
        }).then((r) => r.json()),
        fetch('/api/ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'library-examples', word }),
        }).then((r) => r.json()),
      ]);
      if (currentWordRef.current !== word) return; // 已经切到别的词，丢弃
      if (resContext.ok && resContext.result) {
        setContextData(resContext.result as ContextRepetition);
      }
      if (resLib.ok && resLib.matches) {
        setLibraryExamples(resLib.matches as Array<{ sourceTitle: string; text: string; page?: number }>);
      }
    } catch {
      // ignore
    } finally {
      setLoadingContext(false);
    }
  };

  // 换词：先清空旧词的「词根强化 / 语境复现」，再按当前 tab 重新拉取。
  // 之前只缓存一次（!rootAffix 才加载），所以换词后一直显示上一个词的内容。
  useEffect(() => {
    currentWordRef.current = targetWord;
    setRootAffix(null);
    setContextData(null);
    setLibraryExamples([]);
    if (!targetWord) return;
    if (activeTabRef.current === 'ccc') {
      void loadRootAffix(targetWord, context?.cueText);
    } else if (activeTabRef.current === 'context') {
      void loadContextRepetitions(targetWord);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetWord, context?.cueText]);

  const handleTabSwitch = (tab: 'dict' | 'ccc' | 'context') => {
    activeTabRef.current = tab;
    setActiveTab(tab);
    if (tab === 'ccc' && !rootAffix) {
      void loadRootAffix(targetWord, context?.cueText);
    } else if (tab === 'context' && !contextData) {
      void loadContextRepetitions(targetWord);
    }
  };

  const handleSpeak = async (chosenAccent: 'us' | 'uk') => {
    setSpeakingAccent(chosenAccent);
    try {
      await playWordAudio(displayWord, chosenAccent);
    } finally {
      setSpeakingAccent(null);
    }
  };

  const handleToggleSave = async () => {
    if (!isAuthenticated) {
      goSignIn();
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      if (saved) {
        const resp = await fetch(`/api/words/${encodeURIComponent(targetWord)}`, {
          method: 'DELETE',
        });
        if (resp.ok) {
          setSaved(false);
          onWordRemoved(targetWord);
        }
      } else {
        const resp = await fetch('/api/words', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            word: targetWord,
            ukPhonetic: entry?.ukPhonetic ?? null,
            usPhonetic: entry?.usPhonetic ?? null,
            explains: entry?.explains ?? [],
            examTypes: entry?.examTypes ?? [],
            mediaId: context?.mediaId,
            mediaTitle: context?.mediaTitle,
            cueIndex: context?.cueIndex,
            cueStartMs: context?.cueStartMs,
            cueText: context?.cueText,
            cueTrans: context?.cueTrans,
          }),
        });
        if (resp.ok) {
          setSaved(true);
          onWordSaved(targetWord);
        } else if (resp.status === 401) {
          goSignIn();
        }
      }
    } catch {
      setErrorMsg('操作失败，请检查网络连接');
    } finally {
      setSaving(false);
    }
  };

  // 所有 hook 都已执行完，这里再处理"没有选中词"的情况（保证 hooks 顺序稳定）
  if (!context) return null;

  const popup = (
    <div
      ref={popupRef}
      data-word-popup="true"
      style={
        pos
          ? { left: `${pos.left}px`, top: `${pos.top}px` }
          : { left: '12px', top: '56px', visibility: 'hidden' }
      }
      data-placement={pos?.placement || 'below'}
      className="fixed z-[140] w-[min(92vw,390px)]"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Faithful APK pop_translation deep forest green card (#064420) */}
      <div className="overflow-hidden rounded-xl border border-ok/30 bg-panel text-ink shadow-2xl shadow-black/70 ring-1 ring-line">
        {((entry as { demo?: boolean } | null)?.demo || (window as unknown as { __JANET_DEMO__?: boolean }).__JANET_DEMO__) ? (
          <div className="border-b border-line-strong bg-ok/10 px-3.5 py-1.5 text-[11px] leading-4 text-ok/90">
            演示数据：只收录本片词汇的简释。完整词典、例句、发音与 AI 词根需自部署。
          </div>
        ) : null}
        {/* Top Row: Exam Tags + Close */}
        <div className="flex items-start justify-between gap-2 border-b border-line-strong px-3.5 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {entry?.examTypes && entry.examTypes.length > 0 ? (
              entry.examTypes.map((tag) => (
                <span
                  key={tag}
                  className="rounded bg-ok/15 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-ok"
                >
                  {tag}
                </span>
              ))
            ) : (
              <span className="text-[11px] font-medium text-ok/75">词典释义</span>
            )}
            {isOffListWord ? (
              <span className="rounded bg-ink/10 px-1.5 py-0.5 text-[10px] font-medium text-ink-3">
                非考纲 · 听懂即可
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="relative rounded-lg p-1 text-ink/75 transition-colors after:absolute after:-inset-2 after:content-[''] hover:bg-ink/10 hover:text-ink"
            aria-label="关闭词典"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Word + Add to Wordbook + External Dict */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 pt-3 pb-1.5">
          <div className="flex w-full min-w-0 items-center gap-2.5 sm:w-auto sm:flex-1">
            <h3 className="truncate text-xl font-medium tracking-tight text-ink">{displayWord}</h3>
            {queryWord && displayWord.toLowerCase() !== context.rawWord.toLowerCase() && (
              <span className="rounded bg-ink/5 px-1.5 py-0.5 text-[11px] text-ok/90">
                原词: {context.rawWord}
              </span>
            )}
          </div>

          <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto sm:justify-end">
            <button
              type="button"
              onClick={handleToggleSave}
              disabled={saving}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                saved
                  ? 'bg-accent text-white shadow'
                  : 'bg-ink/15 text-ink hover:bg-ink/25'
              }`}
              title={saved ? '移出生词本' : '收藏到生词本'}
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : saved ? (
                <BookmarkCheck className="h-3.5 w-3.5" />
              ) : (
                <BookmarkPlus className="h-3.5 w-3.5" />
              )}
              <span>{saved ? '已收藏' : isAuthenticated ? '加生词本' : '登录收藏'}</span>
            </button>

            {coreLevel && !saved && (
              <button
                type="button"
                disabled={isKnownWord}
                onClick={() => onMarkKnown?.(displayWord)}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-60 ${
                  isKnownWord
                    ? 'bg-ok/15 text-ok'
                    : 'border border-line text-ink-2 hover:border-line-strong hover:text-ink'
                }`}
                title={`牛津核心词 ${coreLevel.toUpperCase()} · 我认识，不用再标记`}
              >
                <Check className="h-3.5 w-3.5" />
                <span>{isKnownWord ? '已会' : '我认识'}</span>
                <span className="font-mono text-[10px] tabular-nums opacity-70">{coreLevel.toUpperCase()}</span>
              </button>
            )}

            <a
              href={`https://www.youdao.com/result?word=${encodeURIComponent(displayWord)}&lang=en`}
              target="_blank"
              rel="noreferrer"
              className="relative rounded-lg p-1.5 text-accent-ink transition-colors after:absolute after:-inset-2 after:content-[''] hover:bg-ink/10"
              title="有道详细释义"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>

        {/* Phonetics & Pronunciation Buttons */}
        <div className="flex flex-wrap items-center gap-2 px-3.5 pb-2.5 text-xs text-ink/85">
          <button
            type="button"
            onClick={() => handleSpeak('us')}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
              speakingAccent === 'us'
                ? 'bg-accent text-white'
                : 'bg-ink/5 text-accent-ink hover:bg-ink/10'
            }`}
          >
            <Volume2 className="h-3.5 w-3.5" />
            <span>美 {entry?.usPhonetic ? `[${entry.usPhonetic}]` : '发音'}</span>
          </button>

          <button
            type="button"
            onClick={() => handleSpeak('uk')}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
              speakingAccent === 'uk'
                ? 'bg-accent text-white'
                : 'bg-ink/5 text-accent-ink hover:bg-ink/10'
            }`}
          >
            <Volume2 className="h-3.5 w-3.5" />
            <span>英 {entry?.ukPhonetic ? `[${entry.ukPhonetic}]` : '发音'}</span>
          </button>
        </div>

        {/* 词性 + 同源词形 */}
        {(() => {
          const posSet: string[] = [];
          for (const line of entry?.explains || []) {
            const m = /^([a-z]+\.)/.exec(line.trim());
            if (!m) continue;
            const raw = m[1];
            const norm = raw === 'vt.' || raw === 'vi.' ? 'v.' : raw;
            if (!posSet.includes(norm)) posSet.push(norm);
          }
          const family = (entry?.family || []).filter(
            (f) => f.word.toLowerCase() !== displayWord.toLowerCase()
          );
          if (posSet.length === 0 && family.length === 0) return null;
          return (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-3.5 pb-2.5 text-[11px] leading-4">
              {posSet.map((p) => (
                <span key={p} className="rounded bg-ink/8 px-1.5 py-0.5 font-mono text-ink-2">
                  {p}
                </span>
              ))}
              {family.length > 0 && (
                <>
                  <span className="ml-0.5 shrink-0 text-ink-3">词形</span>
                  {family.slice(0, 6).map((f) => (
                    <button
                      key={f.word}
                      type="button"
                      onClick={() => {
                        setLocalWord(f.word);
                        void playWordAudio(f.word, accent);
                      }}
                      className="flex min-w-0 flex-col items-start rounded-md bg-ink/5 px-2 py-1 text-left text-ink-2 transition-colors hover:bg-ink/10 hover:text-ink"
                      title={f.uk || f.us ? `[${f.uk || f.us}]` : f.word}
                    >
                      <span className="flex min-w-0 items-baseline gap-1">
                        <span className="truncate text-[11px] leading-4">{f.word}</span>
                        {f.pos && (
                          <span className="shrink-0 font-mono text-[10px] leading-4 text-ink-3">{f.pos}</span>
                        )}
                      </span>
                      {(f.uk || f.us) && (
                        <span className="max-w-[9.5rem] truncate font-mono text-[10px] leading-3 text-ink-3/80">
                          [{f.uk || f.us}]
                        </span>
                      )}
                    </button>
                  ))}
                </>
              )}
            </div>
          );
        })()}

        {/* Methodology Tabs Bar */}
        <div className="flex overflow-x-auto border-b border-line bg-ink/10 px-3.5 pt-1 text-[11px]">
          <button
            type="button"
            onClick={() => handleTabSwitch('dict')}
            className={`whitespace-nowrap border-b-2 px-2.5 py-1.5 font-medium transition-colors ${
              activeTab === 'dict'
                ? 'border-accent text-accent-ink'
                : 'border-transparent text-ink-2 hover:text-ink'
            }`}
          >
            词库释义
          </button>
          <button
            type="button"
            onClick={() => handleTabSwitch('ccc')}
            className={`flex items-center gap-1 whitespace-nowrap border-b-2 px-2.5 py-1.5 font-medium transition-colors ${
              activeTab === 'ccc'
                ? 'border-accent text-accent-ink'
                : 'border-transparent text-ink-2 hover:text-ink'
            }`}
          >
            <Compass className="h-3 w-3" />
            <span>CCC 词根同化</span>
          </button>
          <button
            type="button"
            onClick={() => handleTabSwitch('context')}
            className={`flex items-center gap-1 whitespace-nowrap border-b-2 px-2.5 py-1.5 font-medium transition-colors ${
              activeTab === 'context'
                ? 'border-accent text-accent-ink'
                : 'border-transparent text-ink-2 hover:text-ink'
            }`}
          >
            <Repeat className="h-3 w-3" />
            <span>7-9 语境复现</span>
          </button>
        </div>

        {/* Body: Explains, Phrases, Memory Method OR CCC Tabs */}
        <div className="max-h-64 space-y-2.5 overflow-y-auto border-t border-line bg-ink/5 px-3.5 py-3 text-sm">
          {activeTab === 'dict' ? (
            loading ? (
              <div className="flex items-center gap-2 py-4 text-xs text-ink-3">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在查询词库释义…</span>
              </div>
            ) : entry ? (
              <>
                {entry.explains.length > 0 && (
                  <div className="space-y-1">
                    {entry.explains.map((line, i) => (
                      <div key={i} className="break-words leading-snug text-ink/95">
                        {line}
                      </div>
                    ))}
                  </div>
                )}

                {entry.remMethod && (
                  <div className="flex items-start gap-1.5 rounded-lg bg-ok/10 px-2.5 py-1.5 text-xs text-ok">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-ink" />
                    <span>助记：{entry.remMethod}</span>
                  </div>
                )}

                {entry.phrases && entry.phrases.length > 0 && (
                  <div className="border-t border-line pt-2">
                    <div className="mb-1 text-[11px] font-medium text-ok/70">
                      常见搭配
                    </div>
                    <div className="space-y-1 text-xs">
                      {entry.phrases.slice(0, 4).map((p, i) => (
                        <div key={i} className="flex items-baseline justify-between gap-2">
                          <span className="font-medium text-accent-ink">{p.pContent}</span>
                          <span className="truncate text-ink/75">{p.pCn}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="py-2 text-xs text-ink/75">
                离线词库暂未收录 “{context.rawWord}”，可点击上方【CCC 词根同化】通过 AI 拆解。
              </div>
            )
          ) : activeTab === 'ccc' ? (
            /* CCC Root / Affix Assimilation Tab */
            loadingRootAffix ? (
              <div className="flex items-center gap-2 py-6 text-xs text-ink-3">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在按《CCC 词根词缀同化律》深度剖析...</span>
              </div>
            ) : rootAffix ? (
              <div className="space-y-2.5 text-xs">
                {/* Structural Formula */}
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-ink/10 p-2 text-xs">
                  {rootAffix.prefix && (
                    <span className="rounded bg-accent/30 px-1.5 py-0.5 font-medium text-accent-ink">
                      前缀: {rootAffix.prefix.raw} ({rootAffix.prefix.meaning})
                    </span>
                  )}
                  {rootAffix.root && (
                    <span className="rounded bg-accent/30 px-1.5 py-0.5 font-medium text-accent-ink">
                      词根: {rootAffix.root.raw} ({rootAffix.root.meaning})
                    </span>
                  )}
                  {rootAffix.suffix && (
                    <span className="rounded bg-ok/20 px-1.5 py-0.5 font-medium text-ok">
                      后缀: {rootAffix.suffix.raw} ({rootAffix.suffix.partOfSpeech})
                    </span>
                  )}
                </div>

                {rootAffix.prefix?.assimilationNote && (
                  <div className="rounded bg-ok/10 p-2 text-ok">
                    <span className="font-medium text-accent-ink">辅音同化规律：</span>
                    {rootAffix.prefix.assimilationNote}
                  </div>
                )}

                {rootAffix.etymologyStory && (
                  <div className="leading-relaxed text-ink">
                    <span className="font-medium text-ok">意象演化：</span>
                    {rootAffix.etymologyStory}
                  </div>
                )}

                {rootAffix.cccMemoryHook && (
                  <div className="flex items-start gap-1.5 rounded-lg border border-accent/30 bg-accent/10 p-2 text-xs text-accent-ink">
                    <Sparkles className="h-4 w-4 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-medium">毕老师过目不忘口诀：</span>
                      <span>{rootAffix.cccMemoryHook}</span>
                    </div>
                  </div>
                )}

                {rootAffix.familyWords && rootAffix.familyWords.length > 0 && (
                  <div className="border-t border-line pt-2">
                    <div className="mb-1 text-[11px] font-medium text-ink-2">同根家族衍生词：</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {rootAffix.familyWords.map((fw, idx) => (
                        <div key={idx} className="rounded bg-ink/5 px-2 py-1">
                          <span className="font-medium text-accent-ink">{fw.word}</span>
                          <span className="ml-1 text-ink-2 text-[11px]">{fw.meaning}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="py-4 text-xs text-ink-2">未能解析该词根</div>
            )
          ) : (
            /* 7-9 Context Repetitions Tab */
            loadingContext ? (
              <div className="flex items-center gap-2 py-6 text-xs text-ink-3">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在检索全库原句并生成 7-9 语境...</span>
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                {/* Real Library Matches */}
                <div>
                  <div className="mb-1.5 flex items-center gap-1 font-medium text-ok text-[11px]">
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>资料库真实原句复现 ({libraryExamples.length})</span>
                  </div>
                  {libraryExamples.length === 0 ? (
                    <div className="text-ink-2 text-[11px]">本库暂无其它原句，正在建立更多关联</div>
                  ) : (
                    <div className="space-y-1.5">
                      {libraryExamples.map((ex, i) => (
                        <div key={i} className="rounded bg-ink/5 p-2 leading-relaxed">
                          <div className="text-[10px] text-ink-2 mb-0.5">
                            《{ex.sourceTitle}》{ex.page ? `· P${ex.page}` : ''}
                          </div>
                          <div className="text-ink">{ex.text}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* AI-Generated Context Scenarios */}
                {contextData?.sentences && contextData.sentences.length > 0 && (
                  <div className="border-t border-line pt-2">
                    <div className="mb-1.5 flex items-center gap-1 font-medium text-accent-ink text-[11px]">
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>7-9 语境强化（职场/Homelab/实战）</span>
                    </div>
                    <div className="space-y-2">
                      {contextData.sentences.map((st, i) => (
                        <div key={i} className="rounded bg-ink/10 p-2 space-y-1">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-ink/10 px-1 py-0.2 text-[10px] text-ink-2">
                              {st.scenario}
                            </span>
                          </div>
                          <div className="text-ink font-medium">{st.en}</div>
                          <div className="text-ink-2 text-[11px]">{st.zh}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )
          )}

          {errorMsg && <div className="text-xs text-red-500">{errorMsg}</div>}
        </div>
      </div>
    </div>
  );

  // 挂到 body：避免被播放器/顶栏/浮窗（各层 z-index 与 transform）裁剪或盖住
  return typeof document === 'undefined' ? popup : createPortal(popup, document.body);
}
