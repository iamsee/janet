'use client';

import { BookmarkCheck, BookmarkPlus, Highlighter, Loader2, Play, Search, Volume2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { goSignIn } from '@/lib/signin';
import { playWordAudio } from '@/lib/audio';
import type { AnalyzedWord } from '@/lib/dictionary';
import { formatMsClock } from '@/lib/subtitle';
import { useBackClose } from '@/lib/back-handler';

interface ExamWordsModalProps {
  open: boolean;
  mediaId: string;
  mediaTitle: string;
  accent: 'us' | 'uk';
  isAuthenticated: boolean;
  savedWords: Set<string>;
  highlightExamTag: string;
  onSelectHighlightExam: (examTag: string) => void;
  onJumpToMs: (ms: number) => void;
  onWordSaved: (word: string) => void;
  onClose: () => void;
}

type AnalyzedWordWithStatus = AnalyzedWord & { inWordbook: boolean };

export function ExamWordsModal({
  open,
  mediaId,
  mediaTitle,
  accent,
  isAuthenticated,
  savedWords,
  highlightExamTag,
  onSelectHighlightExam,
  onJumpToMs,
  onWordSaved,
  onClose,
}: ExamWordsModalProps) {
  useBackClose(open, onClose);
  const [loading, setLoading] = useState(false);
  const [words, setWords] = useState<AnalyzedWordWithStatus[]>([]);
  const [examCounts, setExamCounts] = useState<Record<string, number>>({});
  const [selectedExam, setSelectedExam] = useState<string>('ALL');
  const [searchText, setSearchText] = useState('');
  const [savingWord, setSavingWord] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    fetch(`/api/dict/analyze?mediaId=${encodeURIComponent(mediaId)}`)
      .then((r) => r.json())
      .then((data: { words?: AnalyzedWordWithStatus[]; examCounts?: Record<string, number> }) => {
        if (cancelled) return;
        setWords(data.words || []);
        setExamCounts(data.examCounts || {});
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, mediaId]);

  const examTags = useMemo(() => {
    const order = ['IELTS', 'TOEFL', 'GRE', 'CET6', 'CET4', '考研', '专八', 'GMAT', 'SAT', '商务英语', '高中', '初中', 'PET', 'KET', '1000FQ'];
    const entries = Object.entries(examCounts);
    entries.sort((a, b) => {
      const ia = order.indexOf(a[0]);
      const ib = order.indexOf(b[0]);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return b[1] - a[1];
    });
    return entries;
  }, [examCounts]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return words.filter((w) => {
      if (selectedExam !== 'ALL' && !w.examTypes.includes(selectedExam)) return false;
      if (q && !w.word.toLowerCase().includes(q) && !w.explains.join(' ').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [words, selectedExam, searchText]);

  if (!open) return null;

  const handleSave = async (item: AnalyzedWordWithStatus) => {
    if (!isAuthenticated) {
      goSignIn();
      return;
    }
    setSavingWord(item.word);
    try {
      const resp = await fetch('/api/words', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: item.word.toLowerCase(),
          ukPhonetic: item.ukPhonetic,
          usPhonetic: item.usPhonetic,
          explains: item.explains,
          examTypes: item.examTypes,
          mediaId,
          mediaTitle,
          cueIndex: item.firstCueIndex,
          cueStartMs: item.firstStartMs,
        }),
      });
      if (resp.ok) {
        onWordSaved(item.word.toLowerCase());
      }
    } finally {
      setSavingWord(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex max-h-[86vh] w-full max-w-[min(48rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-line-strong bg-panel text-ink shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-base font-bold text-ink">字幕词汇 &amp; 考纲词频分析</h2>
            <p className="text-xs text-ink-2">
              匹配词库共 {words.length} 词 · 点击可发音、跳句、收藏或设为字幕高亮
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-ink-2 hover:bg-ink/10 hover:text-ink"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Exam tags bar */}
        <div className="border-b border-line bg-deep px-5 py-3 space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedExam('ALL')}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition ${
                selectedExam === 'ALL'
                  ? 'bg-accent text-white'
                  : 'bg-ink/5 text-ink-2 hover:bg-ink/10'
              }`}
            >
              全部 ({words.length})
            </button>
            {examTags.map(([tag, count]) => (
              <button
                key={tag}
                type="button"
                onClick={() => setSelectedExam(tag)}
                className={`rounded-full px-2.5 py-1 text-xs font-medium transition ${
                  selectedExam === tag
                    ? 'bg-accent text-white'
                    : 'bg-ink/5 text-ink-2 hover:bg-ink/10'
                }`}
              >
                {tag} ({count})
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-2" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="筛选单词或中文释义..."
                className="w-full rounded-lg border border-line bg-ink/5 py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
              />
            </div>
            {selectedExam !== 'ALL' && (
              <button
                type="button"
                onClick={() =>
                  onSelectHighlightExam(highlightExamTag === selectedExam ? '' : selectedExam)
                }
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  highlightExamTag === selectedExam
                    ? 'bg-accent text-white'
                    : 'border border-line-strong bg-ink/5 text-accent-ink hover:bg-ink/10'
                }`}
              >
                <Highlighter className="h-3.5 w-3.5" />
                <span>
                  {highlightExamTag === selectedExam
                    ? `取消字幕高亮 (${selectedExam})`
                    : `在字幕中高亮 ${selectedExam} 词汇`}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Word list */}
        <div className="flex-1 overflow-y-auto divide-y divide-white/5 px-5 py-2">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-2">
              <Loader2 className="h-5 w-5 animate-spin text-accent" />
              <span>正在分析字幕词汇...</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-sm text-ink-3">暂无匹配词汇</div>
          ) : (
            filtered.slice(0, 300).map((item) => {
              const isSaved = savedWords.has(item.word.toLowerCase()) || item.inWordbook;
              return (
                <div
                  key={item.word}
                  className="flex items-start justify-between gap-3 py-3 hover:bg-ink/5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-accent-ink">{item.word}</span>
                      {(item.usPhonetic || item.ukPhonetic) && (
                        <span className="text-xs text-ink-2">
                          [{accent === 'uk' ? item.ukPhonetic || item.usPhonetic : item.usPhonetic || item.ukPhonetic}]
                        </span>
                      )}
                      <span className="rounded bg-ink/5 px-1.5 py-0.5 text-[10px] text-ink-2">
                        出现 {item.count} 次
                      </span>
                      {item.examTypes.slice(0, 4).map((t) => (
                        <span
                          key={t}
                          className="rounded bg-ok/15 px-1.5 py-0.5 text-[10px] text-ok"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                    <div className="mt-1 text-xs text-ink-2 line-clamp-2">
                      {item.explains.join('；')}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void playWordAudio(item.word, accent)}
                      className="rounded-lg bg-ink/5 p-2 text-accent-ink hover:bg-ink/15"
                      title="播放发音"
                    >
                      <Volume2 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onJumpToMs(item.firstStartMs);
                        onClose();
                      }}
                      className="flex items-center gap-1 rounded-lg bg-ink/5 px-2 py-1.5 text-[11px] text-ink-2 hover:bg-ink/15"
                      title="跳转到首次出现位置"
                    >
                      <Play className="h-3 w-3" />
                      <span>{formatMsClock(item.firstStartMs)}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSave(item)}
                      disabled={isSaved || savingWord === item.word}
                      className={`rounded-lg p-2 transition ${
                        isSaved
                          ? 'bg-accent/20 text-accent-ink'
                          : 'bg-ink/5 text-accent-ink hover:bg-accent/20'
                      }`}
                      title={isSaved ? '已在生词本' : '添加到生词本'}
                    >
                      {savingWord === item.word ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : isSaved ? (
                        <BookmarkCheck className="h-4 w-4" />
                      ) : (
                        <BookmarkPlus className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
