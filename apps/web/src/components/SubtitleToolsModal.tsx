'use client';

import { Download, FileText, Printer, Upload, X } from 'lucide-react';
import { useState } from 'react';
import { goSignIn } from '@/lib/signin';
import type { SubtitleCue } from '@/lib/subtitle';
import { useBackClose } from '@/lib/back-handler';
import { appOfflinePlugin, pickTextFile, saveExport } from '@/lib/app-download';

interface SubtitleToolsModalProps {
  open: boolean;
  mediaId: string;
  mediaTitle: string;
  subtitleOffsetMs: number;
  cuesCount: number;
  isAuthenticated: boolean;
  onChangeOffsetMs: (offsetMs: number) => void;
  onSubtitlesUploaded: (cues: SubtitleCue[], filename: string) => void;
  onClose: () => void;
}

export function SubtitleToolsModal({
  open,
  mediaId,
  mediaTitle,
  subtitleOffsetMs,
  cuesCount,
  isAuthenticated,
  onChangeOffsetMs,
  onSubtitlesUploaded,
  onClose,
}: SubtitleToolsModalProps) {
  useBackClose(open, onClose);
  const [uploading, setUploading] = useState(false);
  const [sharedGlobal, setSharedGlobal] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [exportScope, setExportScope] = useState<'all' | 'marked' | 'noted'>('all');

  if (!open) return null;

  const uploadSubtitleText = async (content: string, filename: string) => {
    if (!isAuthenticated) {
      goSignIn();
      return;
    }
    setUploading(true);
    setStatusMsg(null);
    try {
      const ext = filename.split('.').pop()?.toLowerCase() || 'srt';
      const resp = await fetch(`/api/media/${encodeURIComponent(mediaId)}/subtitles`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content,
          format: ext,
          filename,
          sharedGlobal,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        cues?: SubtitleCue[];
        filename?: string;
        error?: string;
      };
      if (!resp.ok || !data.cues) {
        setStatusMsg(data.error || '导入失败');
        return;
      }
      onSubtitlesUploaded(data.cues, data.filename || filename);
      setStatusMsg(`成功导入 ${data.cues.length} 条字幕！`);
    } catch {
      setStatusMsg('读取或上传字幕失败');
    } finally {
      setUploading(false);
    }
  };

  /** 导出：App 内原生保存，浏览器普通下载；失败给出可见反馈 */
  const doExport = async (format: 'html' | 'srtx' | 'srt', filename: string) => {
    setStatusMsg(null);
    const { result, saved, error } = await saveExport(
      `/api/media/${encodeURIComponent(mediaId)}/export?format=${format}&scope=${exportScope}`,
      filename
    );
    if (result === 'native') setStatusMsg(`已保存：${saved || filename}`);
    else if (result === 'unsupported') setStatusMsg('当前 App 版本不支持导出，请更新到最新版');
    else if (result === 'failed') setStatusMsg(`导出失败：${error || '请稍后重试'}`);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await uploadSubtitleText(await file.text(), file.name);
  };

  /** App 内：系统文件选择（WebView 的 file input 在部分 ROM 上拿不到文件） */
  const handleNativePick = async () => {
    if (!isAuthenticated) {
      goSignIn();
      return;
    }
    try {
      const res = await pickTextFile('*/*', [
        'text/plain',
        'text/vtt',
        'application/x-subrip',
        'application/octet-stream',
      ]);
      if (!res) return;
      await uploadSubtitleText(res.content, res.filename);
    } catch {
      setStatusMsg('读取字幕文件失败');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-[min(32rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-line-strong bg-panel text-ink shadow-2xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-base font-bold text-ink">字幕同步、导入与台词本导出</h2>
            <p className="text-xs text-ink-2 min-w-0 max-w-[min(380px,100%)] truncate">{mediaTitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-ink-2 hover:bg-ink/10 hover:text-ink"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 p-5 text-sm">
          {/* 1. Timeline sync (dialog_set_timeline) */}
          <div className="rounded-xl border border-line bg-ink/5 p-4">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-ink">字幕时间轴同步校准</span>
              <span className="font-mono text-sm font-bold text-accent-ink">
                {(subtitleOffsetMs / 1000).toFixed(1)}s
              </span>
            </div>
            <p className="mt-1 text-xs text-ink-2">
              字幕出现太快设置正值延迟；字幕出现太慢设置负值提前。
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {[-1000, -500, -100, 100, 500, 1000].map((delta) => (
                <button
                  key={delta}
                  type="button"
                  onClick={() => onChangeOffsetMs(subtitleOffsetMs + delta)}
                  className="rounded-lg border border-line bg-ink/5 px-2.5 py-1 text-xs font-medium text-ink hover:bg-ink/15"
                >
                  {delta > 0 ? `+${delta / 1000}s` : `${delta / 1000}s`}
                </button>
              ))}
              <button
                type="button"
                onClick={() => onChangeOffsetMs(0)}
                className="ml-auto rounded-lg bg-ink/10 px-2.5 py-1 text-xs text-ink-2 hover:bg-ink/20"
              >
                归零
              </button>
            </div>
          </div>

          {/* 2. Upload external subtitle (.vtt / .srt / .srtx / .ass) */}
          <div className="rounded-xl border border-line bg-ink/5 p-4">
            <div className="font-semibold text-ink">导入 / 绑定外挂字幕</div>
            <p className="mt-1 text-xs text-ink-2">
              支持 <code>.vtt / .srt / .srtx / .ass / .lrc</code> 格式（适合为 Modern Family 等无外挂字幕剧集挂载双语字幕）。
            </p>
            <label className="mt-2.5 flex items-center gap-2 text-xs text-ink-2">
              <input
                type="checkbox"
                checked={sharedGlobal}
                onChange={(e) => setSharedGlobal(e.target.checked)}
                className="rounded border-line-strong bg-ink/10"
              />
              <span>设为该视频全站默认字幕（所有登录用户可见）</span>
            </label>
            {appOfflinePlugin()?.pickTextFile ? (
              <button
                type="button"
                onClick={() => void handleNativePick()}
                disabled={uploading}
                className="mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-accent/60 bg-accent/10 px-4 py-3 text-xs font-semibold text-accent-ink transition hover:bg-accent/20 disabled:opacity-60"
              >
                <Upload className="h-4 w-4" />
                <span>{uploading ? '正在解析并上传...' : '选择本地字幕文件上传'}</span>
              </button>
            ) : (
              <label className="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-accent/60 bg-accent/10 px-4 py-3 text-xs font-semibold text-accent-ink transition hover:bg-accent/20">
                <Upload className="h-4 w-4" />
                <span>{uploading ? '正在解析并上传...' : '选择本地字幕文件上传'}</span>
                <input
                  type="file"
                  accept=".vtt,.srt,.srtx,.ass,.ssa,.lrc"
                  onChange={handleFileChange}
                  className="hidden"
                  disabled={uploading}
                />
              </label>
            )}
            {statusMsg && <div className="mt-2 text-xs text-ok">{statusMsg}</div>}
          </div>

          {/* 3. Export Script Book PDF / SRTX / SRT */}
          <div className="rounded-xl border border-line bg-ink/5 p-4">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-ink">导出台词本与字幕 ({cuesCount} 句)</span>
              <div className="flex items-center gap-1 rounded-lg bg-ink/5 p-0.5 text-[11px]">
                {(
                  [
                    ['all', '全部'],
                    ['marked', '已收藏'],
                    ['noted', '有笔记'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setExportScope(val)}
                    className={`rounded-md px-2 py-1 ${
                      exportScope === val ? 'bg-accent text-white' : 'text-ink-2'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => void doExport('html', 'janet-script.html')}
                className="flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-white hover:bg-accent/90"
              >
                <Printer className="h-3.5 w-3.5" />
                <span>台词本 / PDF</span>
              </button>
              <button
                type="button"
                onClick={() => void doExport('srtx', 'janet-subtitles.srtx')}
                className="flex items-center justify-center gap-1.5 rounded-lg border border-line-strong bg-ink/5 px-3 py-2 text-xs font-medium text-ink hover:bg-ink/15"
              >
                <FileText className="h-3.5 w-3.5" />
                <span>导出 .SRTX</span>
              </button>
              <button
                type="button"
                onClick={() => void doExport('srt', 'janet-subtitles.srt')}
                className="flex items-center justify-center gap-1.5 rounded-lg border border-line-strong bg-ink/5 px-3 py-2 text-xs font-medium text-ink hover:bg-ink/15"
              >
                <Download className="h-3.5 w-3.5" />
                <span>导出 .SRT</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
