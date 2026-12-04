'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface EditableWord {
  word: string;
  explains: string[];
  note?: string | null;
  mediaTitle?: string | null;
  mediaId?: string | null;
}

interface Props {
  open: boolean;
  initial?: EditableWord | null;
  onClose: () => void;
  onSaved: (w: EditableWord) => void;
}

/**
 * 生词本「手动新增 / 编辑」弹窗。
 * 为什么需要：现在只能从播放器点词加入，用户想自己补一个词、改释义、补来源都做不到。
 */
export function WordEditorModal({ open, initial, onClose, onSaved }: Props) {
  const [word, setWord] = useState('');
  const [explains, setExplains] = useState('');
  const [note, setNote] = useState('');
  const [mediaTitle, setMediaTitle] = useState('');
  const [mediaId, setMediaId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setWord(initial?.word ?? '');
    setExplains((initial?.explains ?? []).join('\n'));
    setNote(initial?.note ?? '');
    setMediaTitle(initial?.mediaTitle ?? '');
    setMediaId(initial?.mediaId ?? '');
    setError('');
  }, [open, initial]);

  if (!open) return null;

  const save = async () => {
    const w = word.trim().toLowerCase();
    if (!w) {
      setError('请填写单词或词组');
      return;
    }
    setSaving(true);
    setError('');
    const payload = {
      word: w,
      explains: explains.split('\n').map((x) => x.trim()).filter(Boolean),
      note: note.trim() || null,
      mediaTitle: mediaTitle.trim() || null,
      mediaId: mediaId.trim() || null,
    };
    try {
      const resp = initial
        ? await fetch(`/api/words/${encodeURIComponent(w)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              explains: payload.explains,
              note: payload.note,
              mediaTitle: payload.mediaTitle,
              mediaId: payload.mediaId,
            }),
          })
        : await fetch('/api/words', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
      if (!resp.ok) {
        setError(resp.status === 401 ? '请先登录' : `保存失败（${resp.status}）`);
        return;
      }
      onSaved({
        word: w,
        explains: payload.explains,
        note: payload.note,
        mediaTitle: payload.mediaTitle,
        mediaId: payload.mediaId,
      });
      onClose();
    } catch {
      setError('网络错误，请重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal>
      <div className="w-full max-w-[min(32rem,calc(100vw-2rem))] rounded-sheet border border-line-strong bg-panel p-4 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <div className="text-sm font-semibold text-ink">{initial ? '编辑词条' : '新增词条'}</div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-ink-3 hover:bg-ink/5" aria-label="关闭">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs text-ink-2">单词 / 词组</span>
            <Input value={word} onChange={(e) => setWord(e.target.value)} placeholder="如 frankly / get around to" disabled={Boolean(initial)} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-ink-2">释义（每行一条）</span>
            <textarea
              value={explains}
              onChange={(e) => setExplains(e.target.value)}
              rows={3}
              className="w-full rounded-control border border-line bg-ink/5 px-3 py-2 text-sm text-ink outline-none focus:border-accent"
              placeholder={'adv. 坦率地；老实说\nvi. 说实话'}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-ink-2">备注</span>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="选填，比如自己造的例句" />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-xs text-ink-2">来源视频标题</span>
              <Input value={mediaTitle} onChange={(e) => setMediaTitle(e.target.value)} placeholder="选填" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-ink-2">来源 mediaId</span>
              <Input value={mediaId} onChange={(e) => setMediaId(e.target.value)} placeholder="选填" />
            </label>
          </div>
          {error && <div className="text-xs text-red-500">{error}</div>}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>取消</Button>
          <Button size="sm" onClick={save} disabled={saving}>{saving ? '保存中…' : '保存'}</Button>
        </div>
      </div>
    </div>
  );
}
