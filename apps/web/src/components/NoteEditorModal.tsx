'use client';

import { Star, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatMsClock, type SubtitleCue } from '@/lib/subtitle';
import { useBackClose } from '@/lib/back-handler';

interface NoteEditorModalProps {
  cue: SubtitleCue | null;
  saving: boolean;
  onSave: (cue: SubtitleCue, isMarked: boolean, noteText: string) => Promise<void>;
  onClose: () => void;
}

export function NoteEditorModal({ cue, saving, onSave, onClose }: NoteEditorModalProps) {
  useBackClose(cue !== null, onClose);
  const [isMarked, setIsMarked] = useState(false);
  const [noteText, setNoteText] = useState('');

  useEffect(() => {
    if (!cue) return;
    setIsMarked(Boolean(cue.isMarked));
    setNoteText(cue.noteText || '');
  }, [cue]);

  if (!cue) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-[min(32rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-line-strong bg-panel text-ink shadow-2xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="flex items-center gap-2">
            <span className="text-sm font-bold text-ink">编辑句笔记与收藏</span>
            <span className="rounded bg-ok/20 px-2 py-0.5 text-xs font-medium text-ok">
              #{cue.index + 1} · {formatMsClock(cue.startMs)}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-ink-2 hover:bg-ink/10 hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="rounded-xl border border-line bg-ink/10 p-3.5">
            <div className="break-words text-sm font-medium text-accent-ink">{cue.primaryText}</div>
            {cue.secondaryText && (
              <div className="mt-1 break-words text-xs text-ink-2">{cue.secondaryText}</div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setIsMarked((v) => !v)}
            className={`flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-sm font-medium transition ${
              isMarked
                ? 'border-accent/50 bg-accent/15 text-accent-ink'
                : 'border-line bg-ink/5 text-ink-2 hover:bg-ink/10'
            }`}
          >
            <span className="flex items-center gap-2">
              <Star className={`h-4 w-4 ${isMarked ? 'fill-accent-ink' : ''}`} />
              <span>收藏此句（支持「只看收藏句」循环精听）</span>
            </span>
            <span className="text-xs">{isMarked ? '已收藏' : '未收藏'}</span>
          </button>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-ink-2">
              学习笔记 / 语法地道表达记录
            </label>
            <textarea
              rows={4}
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="输入这句话的生词短语、连读技巧或语法笔记..."
              className="w-full rounded-xl border border-line-strong bg-ink/10 p-3 text-sm text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-line px-4 py-2 text-xs font-medium text-ink-2 hover:bg-ink/5"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void onSave(cue, isMarked, noteText)}
              className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-50"
            >
              {saving ? '保存中...' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
