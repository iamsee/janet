'use client';

import Link from 'next/link';
import {
  BookMarked,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Layers,
  LogIn,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { playWordAudio } from '@/lib/audio';
import { formatMsClock } from '@/lib/subtitle';
import type { SessionUser, UserWordRecord } from '@/lib/types';
import { TopNav } from './TopNav';
import { WordImportModal } from './WordImportModal';
import { saveExport } from '@/lib/app-download';
import {
  oxfordProgress,
  OXFORD_LIST_OPTIONS,
  type OxfordListId,
} from '@/lib/oxford';
import type { ExposureResult } from '@/lib/media-vocab';
import { WordEditorModal } from './WordEditorModal';
import { Sheet, SheetContent } from './ui/sheet';

interface WordbookViewProps {
  user: SessionUser;
  initialWords: UserWordRecord[];
  /** 手动标记「我认识」的核心词（修正生词本口径的系统性低估） */
  initialKnownWords?: string[];
  /** 看过的视频里出现过的核心词（自动，不需要人工校准） */
  initialExposure?: ExposureResult | null;
}

const MASTERY_LABELS: Record<number, { label: string; badge: string }> = {
  0: { label: '新词', badge: 'bg-amber-500/20 text-accent' },
  1: { label: '学习中', badge: 'bg-blue-500/20 text-accent-ink' },
  2: { label: '已掌握', badge: 'bg-ok/15 text-ok' },
};

export function WordbookView({
  user,
  initialWords,
  initialKnownWords = [],
  initialExposure = null,
}: WordbookViewProps) {
  const [words, setWords] = useState<UserWordRecord[]>(initialWords);
  const [knownWords, setKnownWords] = useState<string[]>(initialKnownWords);
  /** 目标词表：牛津 3000（默认）/ 5000，选择记在本机 */
  const [oxfordList, setOxfordList] = useState<OxfordListId>(() => {
    if (typeof window === 'undefined') return 'ox3000';
    return window.localStorage.getItem('janet.oxford.list') === 'ox5000' ? 'ox5000' : 'ox3000';
  });
  const [searchText, setSearchText] = useState('');
  const [examFilter, setExamFilter] = useState<string>('ALL');
  const [masteryFilter, setMasteryFilter] = useState<number | 'ALL'>('ALL');
  const [hideExplains, setHideExplains] = useState(false);
  const [flashcardMode, setFlashcardMode] = useState(false);
  const [flashIdx, setFlashIdx] = useState(0);
  const [flashReveal, setFlashReveal] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  /** App 内导出：走原生保存；浏览器保持下载 */
  const handleExport = async (format: 'txt' | 'csv' | 'tsv', filename: string) => {
    const { result, saved, error } = await saveExport(`/api/words/export?format=${format}`, filename);
    if (result === 'native') setBannerMsg(`已保存：${saved || filename}`);
    else if (result === 'unsupported') setBannerMsg('当前 App 版本不支持导出，请更新到最新版');
    else if (result === 'failed') setBannerMsg(`保存失败：${error || '请稍后重试'}`);
  };
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [oxfordOpen, setOxfordOpen] = useState(false);

  /** 牛津 3000 覆盖：生词本收录即算，掌握度 ≥ 2 记「已掌握」 */
  const oxford = useMemo(
    () => oxfordProgress({ saved: words, known: knownWords, list: oxfordList }),
    [words, knownWords, oxfordList]
  );
  /** 接触面（自动，来自看过的视频）；没有观看记录时退回生词本口径 */
  const exposure = initialExposure?.lists?.[oxfordList] ?? null;
  const exposureByLevel = exposure?.byLevel ?? [];

  const examOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const w of words) {
      for (const t of w.examTypes) {
        counts.set(t, (counts.get(t) || 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [words]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return words.filter((w) => {
      if (examFilter !== 'ALL' && !w.examTypes.includes(examFilter)) return false;
      if (masteryFilter !== 'ALL' && w.mastery !== masteryFilter) return false;
      if (
        q &&
        !w.word.toLowerCase().includes(q) &&
        !w.explains.join(' ').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [words, searchText, examFilter, masteryFilter]);

  const updateMastery = async (word: string, mastery: number, incrementReview = false) => {
    setWords((prev) =>
      prev.map((w) =>
        w.word === word
          ? { ...w, mastery, reviewCount: w.reviewCount + (incrementReview ? 1 : 0) }
          : w
      )
    );
    await fetch(`/api/words/${encodeURIComponent(word)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mastery, incrementReview }),
    });
  };

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<{ word: string; explains: string[]; note?: string | null; mediaTitle?: string | null; mediaId?: string | null } | null>(null);

  const applySavedWord = (w: { word: string; explains: string[]; note?: string | null; mediaTitle?: string | null; mediaId?: string | null }) => {
    setWords((prev) => {
      const exists = prev.some((x) => x.word === w.word);
      if (!exists) {
        return [{ ...(w as unknown as (typeof prev)[number]) }, ...prev];
      }
      return prev.map((x) => (x.word === w.word
        ? { ...x, explains: w.explains.length ? w.explains : x.explains, note: w.note ?? x.note, mediaTitle: w.mediaTitle ?? x.mediaTitle, mediaId: w.mediaId ?? x.mediaId }
        : x));
    });
  };

  const deleteWord = async (word: string) => {
    setWords((prev) => prev.filter((w) => w.word !== word));
    await fetch(`/api/words/${encodeURIComponent(word)}`, { method: 'DELETE' });
  };

  const activeFlashCard = filtered[flashIdx] || filtered[0] || null;

  return (
    <div className="min-h-screen bg-canvas">
      <TopNav user={user} wordCount={words.length} />

      <main className="mx-auto w-full min-w-0 max-w-6xl px-4 py-6 space-y-5 sm:px-6">
        {!user.isAuthenticated ? (
          <div className="mx-auto max-w-md rounded-2xl border border-line bg-panel p-6 text-center sm:p-8">
            <BookMarked className="mx-auto h-10 w-10 text-accent" />
            <h1 className="mt-3 text-lg font-bold text-ink break-words">请登录 Logto 查看个人生词本</h1>
            <p className="mt-1.5 text-xs text-ink-2">
              生词本、闪卡复习进度、视频出处时间戳与多端同步均与您的 Logto 账号绑定。
            </p>
            <a
              href="/api/auth/sign-in"
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent/90"
            >
              <LogIn className="h-4 w-4" />
              <span>通过 Logto 登录</span>
            </a>
          </div>
        ) : (
          <>
            {/* Header + Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-panel p-4 sm:p-5">
              <div className="min-w-0">
                <h1 className="text-lg font-bold text-ink break-words">我的生词本 ({words.length})</h1>
                <p className="text-xs text-ink-2 break-words">
                  支持发音练习、自测遮盖释义、闪卡记忆以及回跳视频原声句位置
                </p>
                <div className="mt-2 inline-flex rounded-lg border border-line bg-ink/5 p-0.5 text-xs">
                  <span className="rounded-md bg-accent px-3 py-1 font-semibold text-white">生词</span>
                  <Link href="/patterns" className="rounded-md px-3 py-1 font-medium text-ink-2 hover:text-ink">
                    句式
                  </Link>
                </div>
              </div>

              <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
                <button
                  type="button"
                  onClick={() => { setEditing(null); setEditorOpen(true); }}
                  className="flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-xl bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent/90"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>新增词条</span>
                </button>

                <button
                  type="button"
                  onClick={() => setHideExplains((v) => !v)}
                  className={`flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                    hideExplains
                      ? 'border-accent/50 bg-accent/15 text-accent'
                      : 'border-line bg-ink/5 text-ink hover:bg-ink/10'
                  }`}
                >
                  {hideExplains ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  <span>{hideExplains ? '显示释义' : '隐藏释义自测'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setFlashcardMode((v) => !v);
                    setFlashIdx(0);
                    setFlashReveal(false);
                  }}
                  disabled={filtered.length === 0}
                  className={`flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-semibold transition disabled:opacity-40 ${
                    flashcardMode
                      ? 'bg-emerald-600 text-white'
                      : 'bg-accent text-white hover:bg-accent/90'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>{flashcardMode ? '退出闪卡' : '闪卡复习'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setImportOpen(true)}
                  className="flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-xl border border-ok/30 bg-ok/15 px-3 py-1.5 text-xs font-semibold text-ok transition hover:bg-ok/25"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>导入生词 (.txt)</span>
                </button>

                {([
                  { fmt: 'txt', label: '导出 TXT', file: 'janet-words.txt' },
                  { fmt: 'csv', label: '导出 CSV', file: 'janet-wordbook.csv' },
                  { fmt: 'tsv', label: 'Anki TSV', file: 'janet-anki.tsv' },
                ] as const).map((it) => (
                  <button
                    key={it.fmt}
                    type="button"
                    onClick={() => void handleExport(it.fmt, it.file)}
                    className="flex items-center gap-1 rounded-xl border border-line bg-ink/5 px-3 py-1.5 text-xs text-ink hover:bg-ink/10"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{it.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setOxfordOpen(true)}
              aria-label="核心词覆盖进度"
              className="w-full rounded-xl bg-ink/5 px-3 py-2.5 text-left transition-colors hover:bg-ink/10"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="shrink-0 text-[11px] leading-4 text-ink-2">
                  {exposure ? '核心词接触' : '核心词覆盖'}
                </span>
                <span className="truncate font-mono text-[10px] leading-4 tabular-nums text-ink-3">
                  {exposure && initialExposure
                    ? `已看 ${initialExposure.watchedVideos} 部`
                    : `${oxford.learned} / ${oxford.total}`}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="font-mono text-xl leading-7 tabular-nums text-ink">
                  {(exposure ? exposure.pct : oxford.pct).toFixed(1)}%
                </span>
                <span className="font-mono text-[11px] leading-4 tabular-nums text-ink-2">
                  {exposure ? exposure.count : oxford.learned} / {exposure ? exposure.total : oxford.total}
                </span>
                <span className="text-[11px] leading-4 tabular-nums text-ink-3">
                  生词本 {oxford.learned}
                </span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-ink/10">
                <div
                  className="h-full rounded-full bg-accent"
                  style={{ width: `${Math.max(exposure ? exposure.pct : oxford.pct, 0.6)}%` }}
                />
              </div>
            </button>

            {bannerMsg && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ok/30 bg-ok/15 px-4 py-2.5 text-xs text-ok">
                <span className="min-w-0 break-words">{bannerMsg}</span>
                <button
                  type="button"
                  onClick={() => setBannerMsg(null)}
                  className="shrink-0 text-ok hover:text-ink"
                >
                  关闭
                </button>
              </div>
            )}

            {/* Filters */}
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                {(
                  [
                    ['ALL', '全部状态'],
                    [0, '新词'],
                    [1, '学习中'],
                    [2, '已掌握'],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={String(m)}
                    type="button"
                    onClick={() => setMasteryFilter(m)}
                    className={`rounded-lg px-2.5 py-1.5 font-medium ${
                      masteryFilter === m
                        ? 'bg-accent text-white'
                        : 'bg-panel text-ink-2 hover:bg-ink/10'
                    }`}
                  >
                    {label}
                  </button>
                ))}

                {examOptions.length > 0 && (
                  <select
                    value={examFilter}
                    onChange={(e) => setExamFilter(e.target.value)}
                    className="max-w-full rounded-lg border border-line bg-panel px-2.5 py-1.5 text-xs text-ink"
                  >
                    <option value="ALL">全部考纲</option>
                    {examOptions.map(([tag, cnt]) => (
                      <option key={tag} value={tag}>
                        {tag} ({cnt})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-2" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="搜索生词或中文释义..."
                  className="w-full rounded-xl border border-line bg-panel py-2 pl-8 pr-3 text-xs text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
                />
              </div>
            </div>

            {/* Flashcard Mode */}
            {flashcardMode && activeFlashCard ? (
              <div className="mx-auto w-full max-w-xl min-w-0 rounded-2xl border border-emerald-400/25 bg-ok p-5 text-center shadow-2xl sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-200/80">
                  <span>
                    卡片 {Math.min(flashIdx + 1, filtered.length)} / {filtered.length}
                  </span>
                  <div className="flex gap-1">
                    {activeFlashCard.examTypes.slice(0, 3).map((t) => (
                      <span key={t} className="rounded bg-ink/15 px-1.5 py-0.5 text-[10px]">
                        {t}
                      </span>
                    ))}
                  </div>
                </div>

                <h2 className="mt-6 text-3xl font-bold text-white break-words [overflow-wrap:anywhere]">{activeFlashCard.word}</h2>
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void playWordAudio(activeFlashCard.word, 'us')}
                    className="inline-flex items-center gap-1 rounded-lg bg-black/25 px-3 py-1.5 text-xs text-accent-ink hover:bg-black/40"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    美 {activeFlashCard.usPhonetic ? `[${activeFlashCard.usPhonetic}]` : ''}
                  </button>
                  <button
                    type="button"
                    onClick={() => void playWordAudio(activeFlashCard.word, 'uk')}
                    className="inline-flex items-center gap-1 rounded-lg bg-black/25 px-3 py-1.5 text-xs text-accent-ink hover:bg-black/40"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    英 {activeFlashCard.ukPhonetic ? `[${activeFlashCard.ukPhonetic}]` : ''}
                  </button>
                </div>

                {activeFlashCard.cueText && (
                  <p className="mt-4 rounded-xl bg-black/25 p-3 text-xs italic text-emerald-100/90 break-words [overflow-wrap:anywhere]">
                    “{activeFlashCard.cueText}”
                  </p>
                )}

                {!flashReveal ? (
                  <button
                    type="button"
                    onClick={() => setFlashReveal(true)}
                    className="mt-6 w-full rounded-xl bg-ink/15 py-3 text-sm font-semibold text-white hover:bg-ink/20"
                  >
                    点击查看释义
                  </button>
                ) : (
                  <div className="mt-5 space-y-4">
                    <div className="rounded-xl bg-black/30 p-3.5 text-left text-sm text-white/95 break-words [overflow-wrap:anywhere]">
                      {activeFlashCard.explains.map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                      {activeFlashCard.cueTrans && (
                        <div className="mt-2 border-t border-line pt-2 text-xs text-emerald-100/70">
                          {activeFlashCard.cueTrans}
                        </div>
                      )}
                    </div>

                    <div className="grid min-w-0 grid-cols-3 gap-2">
                      {(
                        [
                          [0, '不认识 (新词)'],
                          [1, '模糊 (学习中)'],
                          [2, '秒记 (已掌握)'],
                        ] as const
                      ).map(([lvl, label]) => (
                        <button
                          key={lvl}
                          type="button"
                          onClick={() => {
                            void updateMastery(activeFlashCard.word, lvl, true);
                            setFlashReveal(false);
                            setFlashIdx((i) => (i + 1 < filtered.length ? i + 1 : 0));
                          }}
                          className="min-w-0 rounded-xl bg-ink/15 px-1 py-2.5 text-xs font-semibold leading-snug text-white break-words hover:bg-ink/20"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : filtered.length === 0 ? (
              <div className="rounded-2xl border border-line bg-panel py-16 text-center text-sm text-ink-2">
                {words.length === 0
                  ? '生词本还是空的，去视频播放页点击字幕单词收藏吧！'
                  : '没有符合筛选条件的单词'}
              </div>
            ) : (
              <div className="grid min-w-0 gap-3 md:grid-cols-2">
                {filtered.map((item) => {
                  const mInfo = MASTERY_LABELS[item.mastery] || MASTERY_LABELS[0];
                  return (
                    <div
                      key={item.word}
                      className="flex min-w-0 flex-col justify-between rounded-2xl border border-line bg-panel p-4 transition hover:border-line-strong"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="min-w-0 text-lg font-bold text-accent-ink break-words [overflow-wrap:anywhere]">{item.word}</span>
                            <button
                              type="button"
                              onClick={() => void playWordAudio(item.word, 'us')}
                              className="inline-flex items-center gap-1 rounded-md bg-ink/5 px-2 py-0.5 text-xs text-ink-2 hover:bg-ink/15"
                            >
                              <Volume2 className="h-3.5 w-3.5 text-accent-ink" />
                              <span>{item.usPhonetic ? `[${item.usPhonetic}]` : '美音'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void playWordAudio(item.word, 'uk')}
                              className="inline-flex items-center gap-1 rounded-md bg-ink/5 px-2 py-0.5 text-xs text-ink-2 hover:bg-ink/15"
                            >
                              <Volume2 className="h-3.5 w-3.5 text-ok" />
                              <span>{item.ukPhonetic ? `[${item.ukPhonetic}]` : '英音'}</span>
                            </button>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                void updateMastery(item.word, (item.mastery + 1) % 3)
                              }
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${mInfo.badge}`}
                              title="点击切换掌握状态"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              {mInfo.label}
                            </button>
                            <button
                              type="button"
                              onClick={() => { setEditing({ word: item.word, explains: item.explains, note: item.note, mediaTitle: item.mediaTitle, mediaId: item.mediaId }); setEditorOpen(true); }}
                              className="rounded-lg p-1.5 text-ink-3 hover:bg-ink/10 hover:text-accent"
                              title="编辑词条"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteWord(item.word)}
                              className="rounded-lg p-1.5 text-ink-3 hover:bg-red-500/20 hover:text-red-300"
                              title="移出生词本"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {item.examTypes.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {item.examTypes.map((tag) => (
                              <span
                                key={tag}
                                className="rounded bg-ok/15 px-1.5 py-0.5 text-[10px] text-ok"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}

                        <div
                          className={`mt-2.5 min-w-0 text-xs leading-relaxed text-ink break-words [overflow-wrap:anywhere] ${
                            hideExplains ? 'blur-sm hover:blur-none transition' : ''
                          }`}
                        >
                          {item.explains.map((line, i) => (
                            <div key={i}>{line}</div>
                          ))}
                        </div>
                      </div>

                      {item.cueText && (
                        <div className="mt-3 min-w-0 rounded-xl border border-line bg-ink/5 p-2.5 text-xs">
                          <div className="text-ink break-words [overflow-wrap:anywhere]">{item.cueText}</div>
                          {item.cueTrans && !hideExplains && (
                            <div className="mt-1 text-ink-2 break-words [overflow-wrap:anywhere]">{item.cueTrans}</div>
                          )}
                          {item.mediaId && (
                            <div className="mt-2 flex min-w-0 items-center justify-between gap-2 text-[11px]">
                              <span className="truncate text-ink-3">
                                来源：{item.mediaTitle || item.mediaId}
                              </span>
                              <Link
                                href={`/watch/${item.mediaId}?t=${item.cueStartMs || 0}${
                                  item.cueIndex !== null ? `&cue=${item.cueIndex}` : ''
                                }`}
                                className="inline-flex shrink-0 items-center gap-1 font-semibold text-accent-ink hover:underline"
                              >
                                <Play className="h-3 w-3" />
                                <span>{formatMsClock(item.cueStartMs || 0)}</span>
                                <ExternalLink className="h-3 w-3" />
                              </Link>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>

      <Sheet open={oxfordOpen} onOpenChange={setOxfordOpen}>
        <SheetContent
          side="bottom"
          className="px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3"
        >
          <h2 className="text-sm font-medium text-ink">核心词覆盖</h2>
          <p className="mt-0.5 text-[11px] leading-4 text-ink-2">
            接触 = 看过的视频（进度 ≥ 80%）字幕里出现过的核心词，自动统计，不用手动标记
          </p>
          <div className="mt-2 inline-flex rounded-lg bg-ink/5 p-0.5 text-[11px]">
            {OXFORD_LIST_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setOxfordList(opt.id);
                  try {
                    window.localStorage.setItem('janet.oxford.list', opt.id);
                  } catch {
                    /* ignore */
                  }
                }}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  oxfordList === opt.id ? 'bg-accent text-white' : 'text-ink-2 hover:text-ink'
                }`}
              >
                {opt.label}
                <span className="ml-1 font-mono tabular-nums opacity-70">{opt.total}</span>
              </button>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap items-end gap-x-2 gap-y-1">
            <span className="font-mono text-2xl leading-8 tabular-nums text-ink">
              {(exposure ? exposure.pct : oxford.pct).toFixed(1)}%
            </span>
            <span className="pb-1 font-mono text-[11px] tabular-nums text-ink-2">
              {exposure ? exposure.count : oxford.learned} / {exposure ? exposure.total : oxford.total} 词
              {initialExposure && exposure ? ` · 已看 ${initialExposure.watchedVideos} 部` : ''}
            </span>
          </div>
          <div className="mt-1 font-mono text-[11px] tabular-nums text-ink-3">
            生词本覆盖 {oxford.learned} / {oxford.total}（{oxford.pct.toFixed(1)}%）· 已会 {oxford.known}
          </div>

          <div className="mt-3 space-y-2">
            {(exposure ? exposureByLevel : oxford.byLevel).map((l) => (
              <div key={l.level}>
                <div className="flex items-baseline justify-between gap-2 text-[11px] leading-4">
                  <span className="font-medium text-ink">{l.label}</span>
                  <span className="font-mono tabular-nums text-ink-2">
                    {'count' in l ? l.count : l.learned} / {l.total}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink/10">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${l.pct}%` }} />
                </div>
              </div>
            ))}
          </div>

          <p className="mt-3 text-[11px] leading-4 text-ink-3">
            生词本只反映你主动收藏的词（越难越可能被收藏），接触面更接近真实水平。
            标记「我认识」可以进一步修正——在字幕里点那个词即可。
          </p>
        </SheetContent>
      </Sheet>

      <WordEditorModal
        open={editorOpen}
        initial={editing}
        onClose={() => setEditorOpen(false)}
        onSaved={applySavedWord}
      />

      <WordImportModal
        open={importOpen}
        onImported={(nextWords, summary) => {
          setWords(nextWords);
          setBannerMsg(summary);
          setImportOpen(false);
        }}
        onClose={() => setImportOpen(false)}
      />
    </div>
  );
}
