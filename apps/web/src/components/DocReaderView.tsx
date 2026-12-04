'use client';

import Link from 'next/link';
import {
  ArrowLeft,
  BookMarked,
  Bookmark,
  FileText,
  GraduationCap,
  Loader2,
  LogIn,
  MessageSquarePlus,
  NotebookPen,
  Pause,
  Play,
  RefreshCw,
  ScanText,
  Square,
  Search,
  Sparkles,
  Star,
  Volume2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { goSignIn } from '@/lib/signin';
import { saveExport } from '@/lib/app-download';
import { speakWithBrowser } from '@/lib/audio';
import { createLearnTracker, type LearnTracker } from '@/lib/learn-client';
import { useReadAloud } from '@/lib/use-read-aloud';
import { cleanWordToken, generateLemmaCandidates } from '@/lib/lemma';
import type {
  DocumentExtractRecord,
  DocumentSegment,
  SessionUser,
} from '@/lib/types';
import { ClickableSubtitleLine } from './ClickableSubtitleLine';
import { ExamWordsModal } from './ExamWordsModal';
import { NoteEditorModal } from './NoteEditorModal';
import { PdfJsViewer } from './PdfJsViewer';
import { SinglePredicateModal } from './SinglePredicateModal';
import { WordDictPopup, type WordPopupContext } from './WordDictPopup';
import type { SinglePredicateAnalysis } from '@/lib/ai';

export interface DocReaderItem {
  id: string;
  kind: string;
  title: string;
  series: string;
  filename: string;
  ext: string;
  sizeBytes: number;
}

interface DocReaderViewProps {
  item: DocReaderItem;
  initialDoc: DocumentExtractRecord;
  initialSavedWords: string[];
  user: SessionUser;
  /** 资源所有者或管理员：只有他们能重识别（会覆盖缓存、消耗 OCR） */
  canEdit?: boolean;
}

export function DocReaderView({
  canEdit = false,
  item,
  initialDoc,
  initialSavedWords,
  user,
}: DocReaderViewProps) {
  const [doc, setDoc] = useState<DocumentExtractRecord>(initialDoc);
  const [segments, setSegments] = useState<DocumentSegment[]>(initialDoc.segments);
  const [savedWords, setSavedWords] = useState<Set<string>>(
    () => new Set(initialSavedWords.map((w) => w.toLowerCase()))
  );
  const [examWords, setExamWords] = useState<Set<string>>(new Set());
  const [highlightExamTag, setHighlightExamTag] = useState('');
  const [reextracting, setReextracting] = useState(false);

  const [searchText, setSearchText] = useState('');
  const [filterMarked, setFilterMarked] = useState(false);
  const [showOriginalPane, setShowOriginalPane] = useState(true);
  const [activeSegmentIdx, setActiveSegmentIdx] = useState<number | null>(null);

  // 原件侧也可直接点词查义（文本/Markdown 默认，PDF 可切文本模式）
  const [originalTextView, setOriginalTextView] = useState(false);
  const [originalLineLimit, setOriginalLineLimit] = useState(200);
  // 文档阅读默认单栏：右栏「精读/AI 断句」按需展开
  const [showStudyPane, setShowStudyPane] = useState(false);

  const [examModalOpen, setExamModalOpen] = useState(false);
  const [editingCue, setEditingCue] = useState<DocumentSegment | null>(null);
  const [savingNote, setSavingNote] = useState(false);

  // Word Dictionary Popup
  const [wordPopup, setWordPopup] = useState<WordPopupContext | null>(null);
  const wordPopupOpenRef = useRef(false);
  wordPopupOpenRef.current = Boolean(wordPopup);

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2200);
  }, []);

  // CCC Single-Predicate Syntax Analysis Modal
  const [syntaxModal, setSyntaxModal] = useState<{
    sentence: string;
    analysis: SinglePredicateAnalysis;
  } | null>(null);
  const [analyzingSyntax, setAnalyzingSyntax] = useState(false);

  const handleAnalyzeSentence = async (sentence: string) => {
    setAnalyzingSyntax(true);
    showToast('正在按 CCC 单谓语法则剖析句型...');
    try {
      const resp = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'syntax', sentence }),
      });
      const data = (await resp.json()) as { ok?: boolean; result?: SinglePredicateAnalysis; error?: string };
      if (data.ok && data.result) {
        setSyntaxModal({ sentence, analysis: data.result });
      } else {
        showToast(data.error || '语法剖析失败');
      }
    } catch {
      showToast('网络请求失败');
    } finally {
      setAnalyzingSyntax(false);
    }
  };

  useEffect(() => {
    const onDocPointerDown = (e: PointerEvent) => {      if (!wordPopupOpenRef.current) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('[data-word-popup="true"]')) return;
      if (target.closest('[data-word-token="true"]')) return;
      setWordPopup(null);
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    return () => document.removeEventListener('pointerdown', onDocPointerDown, true);
  }, []);

  useEffect(() => {
    if (!highlightExamTag) {
      setExamWords(new Set());
      return;
    }
    fetch(`/api/dict/analyze?mediaId=${encodeURIComponent(item.id)}`)
      .then((r) => r.json())
      .then((data: { words?: Array<{ word: string; examTypes: string[] }> }) => {
        const set = new Set<string>();
        for (const w of data.words || []) {
          if (w.examTypes.includes(highlightExamTag)) set.add(w.word.toLowerCase());
        }
        setExamWords(set);
      })
      .catch(() => {});
  }, [highlightExamTag, item.id]);

  // ---------- 阅读埋点：可见即「精读」，5 分钟无操作降为挂机 ----------
  const learnRef = useRef<LearnTracker | null>(null);
  const lastInteractRef = useRef(Date.now());
  useEffect(() => {
    if (!user.isAuthenticated) return undefined;
    const tracker = createLearnTracker({
      mediaId: item.id,
      title: item.title,
      kind: 'document',
      probe: () => {
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        const idle = Date.now() - lastInteractRef.current > 5 * 60 * 1000;
        return {
          state: hidden ? 'hidden' : idle ? 'paused' : 'reading',
          posMs: 0,
          durMs: 0,
          rate: 1,
          shadow: false,
        };
      },
    });
    learnRef.current = tracker;
    tracker.start();
    const onInteract = () => { lastInteractRef.current = Date.now(); };
    window.addEventListener('pointerdown', onInteract, true);
    window.addEventListener('keydown', onInteract, true);
    window.addEventListener('wheel', onInteract, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onInteract, true);
      window.removeEventListener('keydown', onInteract, true);
      window.removeEventListener('wheel', onInteract);
      tracker.stop();
      if (learnRef.current === tracker) learnRef.current = null;
    };
  }, [item.id, item.title, user.isAuthenticated]);

  const handleWordClick = useCallback(
    (rawWord: string, seg: DocumentSegment, rect: DOMRect) => {
      learnRef.current?.track('lookup', {
        cueIndex: seg.index,
        payload: { word: cleanWordToken(rawWord) || rawWord.toLowerCase() },
      });
      setActiveSegmentIdx(seg.index);
      setWordPopup({
        rawWord,
        mediaId: item.id,
        mediaTitle: item.title,
        cueIndex: seg.index,
        cueStartMs: seg.page,
        cueText: seg.text,
        cueTrans: seg.secondaryText || '',
        anchorRect: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        },
      });
    },
    [item.id, item.title]
  );

  /** 把 PDF/文本里的"物理换行"重排成自然段落，再交给侧栏点词 */
  const originalBlocks = useMemo(() => {
    const raw = (doc.fullText || '').replace(/\r\n/g, '\n');
    if (!raw.trim()) return [] as string[];
    const lines = raw
      .split('\n')
      .map((l) => l.replace(/\s+$/, ''))
      .filter((l) => !/^---\s*Page\s+\d+\s*---$/i.test(l.trim()));

    const isBullet = (t: string) => /^([-*•·]|\d+[.)、])\s+/.test(t);
    const isHeading = (t: string) => /^#{1,6}\s/.test(t);
    const endsSentence = (t: string) => /[.!?。！？:：;；]$/.test(t);

    const blocks: string[] = [];
    let buf = '';
    for (const line of lines) {
      const t = line.trim();
      if (!t) {
        if (buf) {
          blocks.push(buf);
          buf = '';
        }
        continue;
      }
      if (isBullet(t) || isHeading(t)) {
        if (buf) {
          blocks.push(buf);
          buf = '';
        }
        blocks.push(t);
        continue;
      }
      if (!buf) {
        buf = t;
        continue;
      }
      if (endsSentence(buf)) {
        blocks.push(buf);
        buf = t;
        continue;
      }
      // 行尾连字符：把被拆开的英文单词接回去
      if (/-$/.test(buf)) {
        buf = buf.slice(0, -1) + t;
        continue;
      }
      buf = `${buf} ${t}`;
    }
    if (buf) blocks.push(buf);
    return blocks;
  }, [doc.fullText]);

  // —— 逐句朗读（Kokoro-82M / GPU，句子级流水线）——
  const [readVoice, setReadVoice] = useState('af_heart');
  const [readSpeed, setReadSpeed] = useState(1);
  const readAloud = useReadAloud(originalBlocks, { voice: readVoice, speed: readSpeed });

  const handleOriginalWordClick = useCallback(
    (rawWord: string, lineIdx: number, lineText: string, rect: DOMRect) => {
      handleWordClick(rawWord, { index: 900000 + lineIdx, page: 1, text: lineText }, rect);
    },
    [handleWordClick]
  );

  /** PDF 文本层点词：上下文用「第 N 页」代替句子 */
  const handlePdfWordClick = useCallback(
    (rawWord: string, rect: DOMRect, page: number) => {
      handleWordClick(rawWord, { index: 950000 + page, page, text: `PDF 第 ${page} 页` }, rect);
    },
    [handleWordClick]
  );

  const handleToggleMark = async (seg: DocumentSegment) => {
    if (!user.isAuthenticated) {
      goSignIn();
      return;
    }
    const nextMarked = !seg.isMarked;
    if (nextMarked) learnRef.current?.track('note', { cueIndex: seg.index });
    setSegments((prev) =>
      prev.map((s) => (s.index === seg.index ? { ...s, isMarked: nextMarked } : s))
    );
    await fetch(`/api/media/${encodeURIComponent(item.id)}/marks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cueIndex: seg.index,
        startMs: seg.page,
        endMs: seg.page,
        primaryText: seg.text,
        secondaryText: '',
        isMarked: nextMarked,
        noteText: seg.noteText ?? null,
      }),
    });
    showToast(nextMarked ? '已收藏该句' : '已取消收藏');
  };

  const handleSaveNote = async (
    cue: { index: number; startMs: number; primaryText: string },
    isMarked: boolean,
    noteText: string
  ) => {
    if (!user.isAuthenticated) {
      goSignIn();
      return;
    }
    setSavingNote(true);
    try {
      const resp = await fetch(`/api/media/${encodeURIComponent(item.id)}/marks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cueIndex: cue.index,
          startMs: cue.startMs,
          endMs: cue.startMs,
          primaryText: cue.primaryText,
          secondaryText: '',
          isMarked,
          noteText,
        }),
      });
      if (resp.ok) {
        const clean = noteText.trim() || null;
        setSegments((prev) =>
          prev.map((s) =>
            s.index === cue.index ? { ...s, isMarked, noteText: clean } : s
          )
        );
        setEditingCue(null);
        showToast('笔记已保存');
      }
    } finally {
      setSavingNote(false);
    }
  };

  const handleReExtract = async () => {
    if (!user.isAuthenticated) {
      goSignIn();
      return;
    }
    setReextracting(true);
    try {
      const resp = await fetch(`/api/docs/${encodeURIComponent(item.id)}/extract`, {
        method: 'POST',
      });
      const data = (await resp.json()) as { ok?: boolean; doc?: DocumentExtractRecord };
      if (resp.ok && data.doc) {
        setDoc(data.doc);
        setSegments(data.doc.segments);
        showToast(`重新识别完成：${data.doc.segments.length} 句`);
      }
    } finally {
      setReextracting(false);
    }
  };

  const visibleSegments = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return segments.filter((s) => {
      if (filterMarked && !s.isMarked && !s.noteText) return false;
      if (q && !s.text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [segments, searchText, filterMarked]);

  const isPdf = item.ext.toLowerCase() === 'pdf';

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-canvas text-ink">
      {/* Top Bar */}
      <header
        className="safe-top z-20 flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-deep/95 px-3 py-2 sm:gap-3 sm:px-5"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Link
            href="/"
            className="shrink-0 rounded-md p-1.5 text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink relative after:absolute after:-inset-2 after:content-['']"
            title="返回资源库"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="min-w-0 truncate text-[13px] font-medium leading-5 text-ink">{item.title}</h1>
            <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-ink-3">
              {doc.format.toUpperCase()} · {doc.pageCount}页
            </span>
            {doc.isScanned && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[10px] text-ink-3">
                <span className="h-1 w-1 rounded-full bg-accent" />
                OCR
              </span>
            )}
            <span className="hidden truncate text-[11px] text-ink-3 lg:inline">
              {item.series} · {segments.length} 句
            </span>
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => setShowOriginalPane((v) => !v)}
            className="hidden items-center gap-1 rounded-lg border border-line bg-ink/5 px-2.5 py-1.5 text-xs text-ink hover:bg-ink/10 md:inline-flex"
          >
            <FileText className="h-3.5 w-3.5 text-accent-ink" />
            <span>{showOriginalPane ? '仅看精读栏' : '分屏原件'}</span>
          </button>

          <div className="flex items-center gap-1 rounded-lg border border-line bg-ink/5 px-1 py-0.5">
            <button
              type="button"
              onClick={() => {
                if (readAloud.playing) readAloud.pause();
                else if (readAloud.blockIndex >= 0) readAloud.resume();
                else {
                  setShowOriginalPane(true);
                  readAloud.start(0);
                }
              }}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1.5 text-xs text-ink transition-colors hover:bg-ink/10 relative after:absolute after:-inset-2 after:content-['']"
              title={readAloud.playing ? '暂停朗读' : '从开头朗读（逐句）'}
            >
              {readAloud.playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">
                {readAloud.playing ? (readAloud.loading ? '缓冲…' : '暂停') : readAloud.blockIndex >= 0 ? '继续' : '朗读'}
              </span>
            </button>
            {readAloud.blockIndex >= 0 && (
              <button
                type="button"
                onClick={() => readAloud.stop()}
                className="rounded-md p-1.5 text-ink-2 transition-colors hover:bg-ink/10 hover:text-ink relative after:absolute after:-inset-2 after:content-['']"
                title="停止朗读"
              >
                <Square className="h-3 w-3" />
              </button>
            )}
            <select
              value={readVoice}
              onChange={(e) => setReadVoice(e.target.value)}
              className="rounded-md border border-line bg-panel px-1 py-0.5 text-[11px] text-ink-2"
              title="音色"
            >
              <option value="af_heart">女声 · 自然</option>
              <option value="af_bella">女声 · 明亮</option>
              <option value="am_michael">男声 · 沉稳</option>
              <option value="am_adam">男声 · 低沉</option>
            </select>
            <select
              value={String(readSpeed)}
              onChange={(e) => setReadSpeed(Number(e.target.value))}
              className="rounded-md border border-line bg-panel px-1 py-0.5 text-[11px] text-ink-2"
              title="语速"
            >
              <option value="0.8">0.8×</option>
              <option value="1">1.0×</option>
              <option value="1.2">1.2×</option>
            </select>
          </div>

          {isPdf && (
            <button
              type="button"
              onClick={() => {
                setShowOriginalPane(true);
                setOriginalTextView((v) => !v);
              }}
              className={`flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                originalTextView
                  ? 'border-accent/50 bg-accent/20 text-accent-ink'
                  : 'border-line bg-ink/5 text-ink hover:bg-ink/10'
              }`}
              title="在 PDF 文本层上直接点词查义"
            >
              <ScanText className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{originalTextView ? 'PDF 预览' : '文本点词'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowStudyPane((v) => !v)}
            className={`flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
              showStudyPane
                ? 'border-accent/50 bg-accent/20 text-accent-ink'
                : 'border-line bg-ink/5 text-ink hover:bg-ink/10'
            }`}
            title="切换句子精读 / AI 断句面板"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{showStudyPane ? '收起精读栏' : '精读栏'}</span>
          </button>

          <button
            type="button"
            onClick={() => setExamModalOpen(true)}
            className="flex items-center gap-1 rounded-lg border border-line bg-ink/5 px-2.5 py-1.5 text-xs text-ink hover:bg-ink/10"
          >
            <GraduationCap className="h-3.5 w-3.5 text-accent-ink" />
            <span className="hidden sm:inline">考纲分析</span>
          </button>

          {canEdit && (
            <button
              type="button"
              onClick={() => void handleReExtract()}
              disabled={reextracting}
              className="flex items-center gap-1 rounded-lg border border-line bg-ink/5 px-2.5 py-1.5 text-xs text-ink hover:bg-ink/10 disabled:opacity-40"
              title="重新触发文档与 OCR 识别（仅资源所有者）"
            >
              {reextracting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span className="hidden lg:inline">重识别</span>
            </button>
          )}

          <Link
            href="/wordbook"
            className="flex items-center gap-1 rounded-lg border border-line bg-ink/5 px-2.5 py-1.5 text-xs font-medium text-accent-ink hover:bg-ink/10"
          >
            <BookMarked className="h-3.5 w-3.5 text-accent" />
            <span>{savedWords.size}</span>
          </Link>

          {!user.isAuthenticated && (
            <a
              href="/api/auth/sign-in"
              className="flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1.5 text-xs font-medium text-white"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">登录</span>
            </a>
          )}
        </div>
      </header>

      {toastMsg && (
        <div className="pointer-events-none fixed left-1/2 top-16 z-40 max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-lg bg-black/85 px-3.5 py-1.5 text-center text-xs font-medium text-white ring-1 ring-line-strong break-words">
          {toastMsg}
        </div>
      )}

      {/* Split Workspace: Left Original Document / Right Interactive Study Sentences */}
      <div className="flex flex-1 flex-col overflow-hidden md:flex-row">
        {showOriginalPane && (
          <div
            className={`relative w-full border-b border-line bg-deep md:h-full md:border-b-0 md:border-r ${
              showStudyPane ? 'h-[52vh] min-h-0 shrink-0 md:w-1/2' : 'min-h-0 flex-1 md:w-full'
            }`}
          >
            {isPdf && !originalTextView ? (
              <PdfJsViewer
                fileUrl={`/api/docs/${encodeURIComponent(item.id)}/file`}
                title={item.title}
                savedWords={savedWords}
                examWords={examWords}
                activeWord={wordPopup?.rawWord}
                onWordClick={handlePdfWordClick}
                readingText={readAloud.sentence}
              />
            ) : (
              <div className="flex h-full min-h-0 flex-col">
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2 text-xs text-ink-2 sm:px-4">
                  <span className="min-w-0 break-words">
                    原文直读 · 点词即查（{item.filename}
                    {isPdf ? ' · 文本层' : ''}）
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    {isPdf && (
                      <button
                        type="button"
                        onClick={() => setOriginalTextView(false)}
                        className="whitespace-nowrap rounded-md border border-line bg-ink/5 px-2 py-0.5 text-[11px] text-ink-2 transition-colors hover:text-ink"
                      >
                        切回预览
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void saveExport(
                          `/api/docs/${encodeURIComponent(item.id)}/file`,
                          item.filename || `${item.id}.pdf`
                        )
                      }
                      className="text-accent-ink hover:underline"
                    >
                      下载原文件
                    </button>
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
                  {originalBlocks.length === 0 ? (
                    <div className="py-6 text-center text-xs text-ink-3">（未提取到文本内容）</div>
                  ) : (
                    <div className="min-w-0 text-[15px] leading-[1.85] text-ink">
                      {originalBlocks.slice(0, originalLineLimit).map((block, idx) => (
                        <p
                          key={idx}
                          data-read-block={idx}
                          className={`mb-3 break-words rounded px-1 -mx-1 transition-colors last:mb-0 ${
                            idx === readAloud.blockIndex ? 'bg-accent/12 ring-1 ring-accent/25' : ''
                          }`}
                        >
                          <ClickableSubtitleLine
                            text={block}
                            savedWords={savedWords}
                            examWords={examWords}
                            activeWord={wordPopup?.rawWord}
                            onWordClick={(w, rect) => handleOriginalWordClick(w, idx, block, rect)}
                          />
                        </p>
                      ))}
                      {originalBlocks.length > originalLineLimit && (
                        <button
                          type="button"
                          onClick={() => setOriginalLineLimit((n) => n + 200)}
                          className="mt-2 w-full rounded-lg border border-line bg-ink/5 px-3 py-2 text-xs text-ink-2 transition-colors hover:text-ink"
                        >
                          继续加载（已显示 {Math.min(originalLineLimit, originalBlocks.length)} /{' '}
                          {originalBlocks.length} 段）
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Right Interactive Sentence & Vocabulary Study Pane */}
        <div
          className={`flex min-w-0 flex-1 flex-col overflow-hidden bg-panel ${
            showStudyPane ? '' : 'hidden'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-2" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="在当前文档已识别句子中搜索..."
                className="w-full rounded-lg border border-line bg-ink/5 py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => setFilterMarked((v) => !v)}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                filterMarked
                  ? 'bg-accent text-white'
                  : 'border border-line bg-ink/5 text-ink-2'
              }`}
            >
              <Bookmark className="h-3.5 w-3.5" />
              <span>仅看收藏/笔记</span>
            </button>
          </div>

          <div className="flex-1 divide-y divide-line overflow-y-auto bg-deep px-2">
            {doc.status === 'error' ? (
              <div className="p-8 text-center text-sm text-accent-ink break-words">
                文档识别失败：{doc.errorMsg}
              </div>
            ) : visibleSegments.length === 0 ? (
              <div className="p-10 text-center text-sm text-ink-3">
                暂无匹配的句子内容
              </div>
            ) : (
              visibleSegments.map((seg) => {
                const isActive = activeSegmentIdx === seg.index;
                return (
                  <div
                    key={seg.index}
                    onClick={() => setActiveSegmentIdx(seg.index)}
                    className={`group relative px-3.5 py-3.5 transition-colors ${
                      isActive ? 'bg-ink/10' : 'hover:bg-ink/5'
                    }`}
                  >
                    {seg.isMarked && (
                      <div className="absolute bottom-2 left-0 top-2 w-1 rounded-r bg-accent" />
                    )}
                    {seg.noteText && (
                      <div
                        className={`absolute bottom-2 top-2 w-1 rounded-r bg-accent ${
                          seg.isMarked ? 'left-1' : 'left-0'
                        }`}
                      />
                    )}

                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-medium text-ok">
                        #{seg.index + 1} · 第 {seg.page} 页
                      </span>

                      <div className="flex shrink-0 items-center gap-2 opacity-80 md:opacity-0 md:group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            speakWithBrowser(seg.text, 'en-US', 0.94);
                          }}
                          className="rounded p-1.5 text-ink-2 hover:bg-ink/10 hover:text-accent-ink relative after:absolute after:-inset-2 after:content-['']"
                          title="朗读此句"
                        >
                          <Volume2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleMark(seg);
                          }}
                          className={`rounded p-1.5 relative after:absolute after:-inset-2 after:content-[''] ${
                            seg.isMarked ? 'text-accent' : 'text-ink-2 hover:text-accent'
                          }`}
                          title="收藏句"
                        >
                          <Star className={`h-3.5 w-3.5 ${seg.isMarked ? 'fill-warn' : ''}`} strokeWidth={1.5} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingCue(seg);
                          }}
                          className={`rounded p-1.5 relative after:absolute after:-inset-2 after:content-[''] ${
                            seg.noteText ? 'text-accent-ink' : 'text-ink-2 hover:text-accent-ink'
                          }`}
                          title="添加/编辑笔记"
                        >
                          <MessageSquarePlus className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleAnalyzeSentence(seg.text);
                          }}
                          className="rounded p-1.5 text-ink-2 hover:text-accent relative after:absolute after:-inset-2 after:content-['']"
                          title="CCC 单谓语语法断句剖析"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-1.5 min-w-0 text-[15px] leading-relaxed text-accent-ink break-words [overflow-wrap:anywhere]">
                      <ClickableSubtitleLine
                        text={seg.text}
                        savedWords={savedWords}
                        examWords={examWords}
                        activeWord={wordPopup?.rawWord}
                        onWordClick={(w, rect) => handleWordClick(w, seg, rect)}
                      />
                    </div>

                    {seg.noteText && (
                      <div className="mt-2 flex items-start gap-1.5 rounded-md border border-accent/30 bg-accent/10 px-2 py-1 text-xs text-ink">
                        <NotebookPen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-ink" />
                        <span className="min-w-0 break-words [overflow-wrap:anywhere]">{seg.noteText}</span>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Dictionary Popup anchored to clicked word */}
      <WordDictPopup
        context={wordPopup}
        accent="us"
        autoPlay={true}
        isAuthenticated={user.isAuthenticated}
        isSavedInWordbook={
          wordPopup
            ? generateLemmaCandidates(
                cleanWordToken(wordPopup.rawWord) || wordPopup.rawWord.toLowerCase()
              ).some((c) => savedWords.has(c))
            : false
        }
        onClose={() => setWordPopup(null)}
        onWordSaved={(w) => {
          learnRef.current?.track('save_word', { payload: { word: w } });
          setSavedWords((prev) => new Set(prev).add(w.toLowerCase()));
          showToast(`已收藏 "${w}" 到生词本`);
        }}
        onWordRemoved={(w) => {
          setSavedWords((prev) => {
            const next = new Set(prev);
            next.delete(w.toLowerCase());
            return next;
          });
          showToast(`已从生词本移除 "${w}"`);
        }}
      />

      <ExamWordsModal
        open={examModalOpen}
        mediaId={item.id}
        mediaTitle={item.title}
        accent="us"
        isAuthenticated={user.isAuthenticated}
        savedWords={savedWords}
        highlightExamTag={highlightExamTag}
        onSelectHighlightExam={(tag) => setHighlightExamTag(tag)}
        onJumpToMs={(page) => {
          const idx = segments.findIndex((s) => s.page >= page);
          if (idx >= 0) setActiveSegmentIdx(idx);
        }}
        onWordSaved={(w) => {
          learnRef.current?.track('save_word', { payload: { word: w } });
          setSavedWords((prev) => new Set(prev).add(w.toLowerCase()));
          showToast(`已收藏 "${w}"`);
        }}
        onClose={() => setExamModalOpen(false)}
      />

      <NoteEditorModal
        cue={
          editingCue
            ? {
                index: editingCue.index,
                startMs: editingCue.page * 1000,
                endMs: editingCue.page * 1000,
                primaryText: editingCue.text,
                secondaryText: '',
                isMarked: editingCue.isMarked,
                noteText: editingCue.noteText,
              }
            : null
        }
        saving={savingNote}
        onSave={handleSaveNote}
        onClose={() => setEditingCue(null)}
      />

      {syntaxModal && (
        <SinglePredicateModal
          sentence={syntaxModal.sentence}
          analysis={syntaxModal.analysis}
          onClose={() => setSyntaxModal(null)}
        />
      )}
    </div>
  );
}
