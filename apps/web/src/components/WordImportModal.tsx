'use client';

import { AlertCircle, CheckCircle2, FileText, Loader2, Upload, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { UserWordRecord } from '@/lib/types';
import {
  parseAndValidateWordImportText,
  type InvalidImportLine,
} from '@/lib/wordbook-import';
import { useBackClose } from '@/lib/back-handler';
import { appOfflinePlugin, pickTextFile } from '@/lib/app-download';

interface WordImportModalProps {
  open: boolean;
  onImported: (words: UserWordRecord[], summary: string) => void;
  onClose: () => void;
}

interface PreviewResponse {
  ok: boolean;
  valid: boolean;
  formatError: string | null;
  totalLines: number;
  nonEmptyLines: number;
  blankLines: number;
  uniqueWords: string[];
  duplicateWords: string[];
  invalidLines: InvalidImportLine[];
  alreadyExistedCount?: number;
  newWordsCount?: number;
  dictMatchedCount?: number;
  unmatchedTotal?: number;
  unmatchedWords?: string[];
}

export function WordImportModal({ open, onImported, onClose }: WordImportModalProps) {
  useBackClose(open, onClose);
  const [content, setContent] = useState('');
  const [filename, setFilename] = useState('');
  const [conflictPolicy, setConflictPolicy] = useState<'skip' | 'overwrite'>('skip');
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
  }, [open]);

  // Run fast local validation first, then server preview (checks user_words & dict_words)
  useEffect(() => {
    if (!open) return;
    if (!content.trim()) {
      setPreview(null);
      setErrorMsg(null);
      return;
    }

    const local = parseAndValidateWordImportText(content);
    if (!local.valid) {
      setPreview({
        ok: false,
        ...local,
      });
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setPreviewing(true);
      setErrorMsg(null);
      try {
        const resp = await fetch('/api/words/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content,
            filename,
            mode: 'preview',
          }),
        });
        const data = (await resp.json()) as PreviewResponse;
        if (!cancelled) {
          setPreview(data);
        }
      } catch {
        if (!cancelled) setErrorMsg('校验请求失败，请检查网络');
      } finally {
        if (!cancelled) setPreviewing(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [content, filename, open]);

  if (!open) return null;

  /** App 内：原生文件选择，直接拿到文本 */
  const handleNativePick = async () => {
    try {
      const res = await pickTextFile('text/plain');
      if (!res) return;
      setFilename(res.filename);
      setContent(res.content);
      setErrorMsg(null);
    } catch {
      setErrorMsg('读取文件失败，请改用下面的粘贴方式');
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    if (!file.name.toLowerCase().endsWith('.txt')) {
      setFilename(file.name);
      setPreview({
        ok: false,
        valid: false,
        formatError: '文件扩展名必须为 .txt（每行一个英文单词的纯文本）',
        totalLines: 0,
        nonEmptyLines: 0,
        blankLines: 0,
        uniqueWords: [],
        duplicateWords: [],
        invalidLines: [],
      });
      return;
    }
    const text = await file.text();
    setFilename(file.name);
    setContent(text);
    e.target.value = '';
  };

  const handleCommit = async () => {
    if (!preview?.valid) return;
    setCommitting(true);
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/words/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content,
          filename,
          mode: 'commit',
          conflictPolicy,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        formatError?: string;
        importedCount?: number;
        updatedCount?: number;
        skippedCount?: number;
        words?: UserWordRecord[];
      };
      if (!resp.ok || !data.ok || !data.words) {
        setErrorMsg(data.formatError || '导入失败，请检查格式');
        return;
      }
      const summary = `导入完成：新增 ${data.importedCount || 0} 词${
        data.updatedCount ? `，更新 ${data.updatedCount} 词` : ''
      }${data.skippedCount ? `，跳过已存在 ${data.skippedCount} 词` : ''}`;
      setContent('');
      setFilename('');
      setPreview(null);
      onImported(data.words, summary);
    } catch {
      setErrorMsg('导入提交失败，请重试');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-[min(36rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-line-strong bg-panel text-ink shadow-2xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-base font-bold text-ink">导入生词本 (.txt)</h2>
            <p className="text-xs text-ink-2">
              参考格式：每行一个英文单词（UTF-8 纯文本），自动校验、去重并匹配音标释义
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-ink-2 hover:bg-ink/10 hover:text-ink"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
          {/* Format spec hint */}
          <div className="rounded-xl border border-line bg-ink/5 p-3 text-xs text-ink-2">
            <div className="flex items-center gap-1.5 font-semibold text-accent-ink">
              <FileText className="h-3.5 w-3.5" />
              <span>标准格式示例（每行一个英文单词）</span>
            </div>
            <pre className="mt-1.5 rounded-lg bg-ink/10 px-3 py-2 font-mono text-[11px] text-ok">
{`rental\nsubsidiary\nsociety\ndivision\npatronize`}
            </pre>
          </div>

          {/* File upload：浏览器走 input；App 内走原生文件选择（WebView 的 chooser 不可靠） */}
          {appOfflinePlugin()?.pickTextFile ? (
            <button
              type="button"
              onClick={() => void handleNativePick()}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-accent/60 bg-accent/10 px-4 py-3 text-xs font-semibold text-accent-ink transition hover:bg-accent/20"
            >
              <Upload className="h-4 w-4" />
              <span>
                {filename ? `已选择：${filename}（点击重新选择）` : '选择本地 .txt 生词文件'}
              </span>
            </button>
          ) : (
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-accent/60 bg-accent/10 px-4 py-3 text-xs font-semibold text-accent-ink transition hover:bg-accent/20">
              <Upload className="h-4 w-4" />
              <span>
                {filename ? `已选择：${filename}（点击重新选择）` : '选择本地 .txt 生词文件'}
              </span>
              <input
                type="file"
                accept=".txt,text/plain"
                onChange={(e) => void handleFileSelect(e)}
                className="hidden"
              />
            </label>
          )}

          {/* Direct paste textarea */}
          <div>
            <label className="mb-1 block text-xs font-medium text-ink-2">
              或直接粘贴单词列表（每行一个）
            </label>
            <textarea
              rows={5}
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                if (!e.target.value) setFilename('');
              }}
              placeholder={'rental\nsubsidiary\nsociety'}
              className="w-full rounded-xl border border-line-strong bg-ink/10 p-3 font-mono text-xs text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
            />
          </div>

          {/* Conflict policy */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-ink/5 px-3.5 py-2.5 text-xs">
            <span className="font-medium text-ink-2">重复生词处理策略</span>
            <div className="flex rounded-lg bg-ink/5 p-0.5">
              <button
                type="button"
                onClick={() => setConflictPolicy('skip')}
                className={`rounded-md px-2.5 py-1 ${
                  conflictPolicy === 'skip' ? 'bg-accent text-white' : 'text-ink-2'
                }`}
              >
                跳过已有（保留原记录）
              </button>
              <button
                type="button"
                onClick={() => setConflictPolicy('overwrite')}
                className={`rounded-md px-2.5 py-1 ${
                  conflictPolicy === 'overwrite' ? 'bg-accent text-white' : 'text-ink-2'
                }`}
              >
                覆盖更新释义
              </button>
            </div>
          </div>

          {/* Validation & Preview result */}
          {previewing && (
            <div className="flex items-center gap-2 text-xs text-ink-2">
              <Loader2 className="h-4 w-4 animate-spin text-accent" />
              <span>正在校验格式并匹配词典...</span>
            </div>
          )}

          {preview && (
            <div
              className={`rounded-xl border p-3.5 text-xs ${
                preview.valid
                  ? 'border-ok/30 bg-ok/10 text-ok'
                  : 'border-red-500/30 bg-red-500/10 text-red-500'
              }`}
            >
              {preview.valid ? (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-ok">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>格式校验通过</span>
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-ink sm:grid-cols-3">
                    <span>非空行数：{preview.nonEmptyLines}</span>
                    <span>去重有效词：{preview.uniqueWords.length}</span>
                    <span>文件内重复：{preview.duplicateWords.length}</span>
                    {typeof preview.newWordsCount === 'number' && (
                      <span>预计新增：{preview.newWordsCount}</span>
                    )}
                    {typeof preview.alreadyExistedCount === 'number' && (
                      <span>生词本已有：{preview.alreadyExistedCount}</span>
                    )}
                    {typeof preview.dictMatchedCount === 'number' && (
                      <span>本地词库命中：{preview.dictMatchedCount}</span>
                    )}
                  </div>
                  {typeof preview.unmatchedTotal === 'number' && preview.unmatchedTotal > 0 && (
                    <div className="text-[11px] text-accent-ink/90">
                      有 {preview.unmatchedTotal} 个词将在导入时尝试在线词典补全（如：
                      {preview.unmatchedWords?.slice(0, 5).join(', ')}）
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-red-500">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{preview.formatError || '格式校验未通过'}</span>
                  </div>
                  {preview.invalidLines.length > 0 && (
                    <div className="max-h-32 space-y-1 overflow-y-auto rounded-lg bg-ink/10 p-2 font-mono text-[11px]">
                      {preview.invalidLines.slice(0, 20).map((err) => (
                        <div key={err.line} className="text-red-500">
                          第 {err.line} 行 “{err.text}”：{err.reason}
                        </div>
                      ))}
                      {preview.invalidLines.length > 20 && (
                        <div className="text-ink-2">
                          … 还有 {preview.invalidLines.length - 20} 条错误行
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {errorMsg && <div className="text-xs text-red-500">{errorMsg}</div>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-line px-4 py-2 text-xs font-medium text-ink-2 hover:bg-ink/5"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!preview?.valid || committing || previewing}
            onClick={() => void handleCommit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-40"
          >
            {committing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>
              {committing
                ? '正在导入并匹配词典...'
                : `确认导入${preview?.valid ? ` (${preview.uniqueWords.length} 词)` : ''}`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
