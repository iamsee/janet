'use client';

import Link from 'next/link';
import { Bookmark, LogIn, NotebookPen, Play, Star, Trash2, Volume2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { speakWithBrowser } from '@/lib/audio';
import type { SessionUser } from '@/lib/logto';
import { formatMsClock } from '@/lib/subtitle';
import { TopNav } from './TopNav';

export interface NoteRecord {
  id: number;
  mediaId: string;
  mediaKind?: string;
  mediaTitle: string;
  cueIndex: number;
  startMs: number;
  endMs: number;
  primaryText: string;
  secondaryText: string;
  isMarked: boolean;
  noteText: string | null;
  updatedAt: string;
}

interface NotesViewProps {
  user: SessionUser;
  wordCount: number;
  initialNotes: NoteRecord[];
}

export function NotesView({ user, wordCount, initialNotes }: NotesViewProps) {
  const [filter, setFilter] = useState<'all' | 'marked' | 'noted'>('all');
  // 本地副本：删除后立即从列表移除，不必整页刷新
  const [notes, setNotes] = useState<NoteRecord[]>(initialNotes);

  const deleteNote = async (item: NoteRecord) => {
    setNotes((prev) => prev.filter((n) => n.id !== item.id));
    try {
      const resp = await fetch(`/api/notes?id=${item.id}`, { method: 'DELETE' });
      if (!resp.ok) setNotes(initialNotes); // 失败回滚
    } catch {
      setNotes(initialNotes);
    }
  };

  const filtered = useMemo(() => {
    if (filter === 'marked') return notes.filter((n) => n.isMarked);
    if (filter === 'noted') return notes.filter((n) => Boolean(n.noteText));
    return notes;
  }, [notes, filter]);

  return (
    <div className="min-h-screen bg-canvas">
      <TopNav user={user} wordCount={wordCount} />

      <main className="mx-auto w-full min-w-0 max-w-5xl px-4 py-6 space-y-5 sm:px-6">
        {!user.isAuthenticated ? (
          <div className="mx-auto max-w-md rounded-2xl border border-line bg-panel p-6 text-center sm:p-8">
            <Bookmark className="mx-auto h-10 w-10 text-accent-ink" strokeWidth={1.5} />
            <h1 className="mt-3 text-lg font-medium text-ink break-words">请登录 Logto 查看句收藏与笔记</h1>
            <p className="mt-1.5 text-xs text-ink-2">
              收藏的台词句子、句笔记与「只看收藏句」数据绑定到您的 Logto 账户。
            </p>
            <a
              href="/api/auth/sign-in"
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white hover:bg-accent/90"
            >
              <LogIn className="h-4 w-4" />
              <span>通过 Logto 登录</span>
            </a>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-panel p-4 sm:p-5">
              <div className="min-w-0">
                <h1 className="text-lg font-medium text-ink break-words">
                  收藏句子与学习笔记 ({notes.length})
                </h1>
                <p className="text-xs text-ink-2 break-words">
                  点击任意句子的时间戳，直接回跳到视频播放器对应位置精读
                </p>
              </div>
              <div className="flex max-w-full flex-wrap items-center gap-1.5 rounded-xl bg-ink/5 p-1 text-xs">
                {(
                  [
                    ['all', '全部'],
                    ['marked', '仅收藏句'],
                    ['noted', '仅含笔记'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setFilter(val)}
                    className={`whitespace-nowrap rounded-lg px-3 py-1.5 font-medium ${
                      filter === val ? 'bg-accent text-white' : 'text-ink-2'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="rounded-2xl border border-line bg-panel py-16 text-center text-sm text-ink-2">
                暂无收藏句子或笔记，在播放器右侧字幕列表中点击星标或笔记图标即可添加。
              </div>
            ) : (
              <div className="space-y-3">
                {filtered.map((item) => (
                  <div
                    key={item.id}
                    className="min-w-0 rounded-2xl border border-line bg-panel p-4 transition-colors hover:border-line-strong"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {item.isMarked && <Star className="h-3.5 w-3.5 shrink-0 fill-warn text-accent" strokeWidth={1.5} />}
                        <span className="min-w-0 font-medium text-ink break-words">{item.mediaTitle}</span>
                        <span className="whitespace-nowrap font-mono text-ok">
                          #{item.cueIndex + 1} · {formatMsClock(item.startMs)}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => deleteNote(item)}
                          className="rounded-lg bg-ink/5 p-1.5 text-ink-2 hover:bg-red-500/15 hover:text-red-500 relative after:absolute after:-inset-2 after:content-['']"
                          title="删除这条收藏/笔记"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => speakWithBrowser(item.primaryText)}
                          className="rounded-lg bg-ink/5 p-1.5 text-ink-2 hover:bg-ink/15 hover:text-accent-ink relative after:absolute after:-inset-2 after:content-['']"
                          title="朗读此句"
                        >
                          <Volume2 className="h-3.5 w-3.5" />
                        </button>
                        <Link
                          href={
                            item.mediaKind === 'pdf' ||
                            item.mediaKind === 'document' ||
                            item.mediaKind === 'text'
                              ? `/read/${item.mediaId}`
                              : `/watch/${item.mediaId}?t=${item.startMs}&cue=${item.cueIndex}`
                          }
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent/20 px-2.5 py-1 text-xs font-medium text-accent-ink hover:bg-accent hover:text-white"
                        >
                          <Play className="h-3 w-3" />
                          <span>回看原句</span>
                        </Link>
                      </div>
                    </div>

                    <div className="mt-2.5 text-base font-medium text-accent-ink break-words [overflow-wrap:anywhere]">
                      {item.primaryText}
                    </div>
                    {item.secondaryText && (
                      <div className="mt-1 text-sm text-ink-2 break-words [overflow-wrap:anywhere]">{item.secondaryText}</div>
                    )}
                    {item.noteText && (
                      <div className="mt-2.5 flex items-start gap-1.5 rounded-xl border border-accent/30 bg-accent/10 px-3 py-2 text-xs text-ink">
                        <NotebookPen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-ink" />
                        <span className="min-w-0 break-words [overflow-wrap:anywhere]">{item.noteText}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
