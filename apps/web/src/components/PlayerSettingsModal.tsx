'use client';

import { useEffect } from 'react';
import { X } from 'lucide-react';
import type { PlayerPreferences } from '@/lib/types';
import { useBackClose } from '@/lib/back-handler';
import { PlayerSettingsPanel } from './PlayerSettingsPanel';

interface PlayerSettingsModalProps {
  open: boolean;
  prefs: PlayerPreferences;
  onChange: (next: PlayerPreferences) => void;
  onClose: () => void;
}

/**
 * 播放设置：<md 底部弹层（可滚动、带拖拽条），≥md 居中对话框。
 * 面板本体在 PlayerSettingsPanel，这里只负责外壳与关闭手势。
 */
export function PlayerSettingsModal({
  open,
  prefs,
  onChange,
  onClose,
}: PlayerSettingsModalProps) {
  useBackClose(open, onClose);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 md:items-center md:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="播放设置"
        onClick={(e) => e.stopPropagation()}
        className="fixed inset-x-0 bottom-0 max-h-[85vh] w-full overflow-y-auto rounded-t-2xl border-t border-line bg-panel text-ink shadow-2xl md:relative md:mx-auto md:max-w-lg md:rounded-panel md:border md:border-line-strong"
      >
        {/* 移动端拖拽条 */}
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-line md:hidden" />

        <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line bg-panel px-4 py-2 md:px-5 md:py-3.5">
          <h2 className="text-[15px] font-medium text-ink">播放设置</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭播放设置"
            title="关闭播放设置"
            className="flex h-11 w-11 items-center justify-center rounded-control text-ink-2 hover:bg-ink/5 hover:text-ink"
          >
            <X className="size-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="px-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-5 md:pb-4">
          <PlayerSettingsPanel preferences={prefs} onChange={onChange} />
        </div>
      </div>
    </div>
  );
}
