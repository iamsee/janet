'use client';

import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CornerLeftUp,
  Database,
  Download,
  FolderCog,
  FolderOpen,
  FolderTree,
  HardDrive,
  HardDriveDownload,
  Loader2,
  PackageCheck,
  Play,
  RefreshCw,
  Save,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { goSignIn } from '@/lib/signin';
import type { ResourceSourceConfig } from '@/lib/types';
import type { DownloadTask } from '@/lib/downloader';
import { useBackClose } from '@/lib/back-handler';

interface ResourceSourcesModalProps {
  open: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  onUpdated: () => void;
  onClose: () => void;
}

interface ConventionNode {
  dir: string;
  label: string;
  note: string;
}

const UPLOAD_TARGETS = [
  { dir: '00-inbox', label: '00-inbox 收件箱（默认，待归类）' },
  { dir: '10-video/single', label: '10-video/single 单集视频' },
  { dir: '20-audio', label: '20-audio 音频' },
  { dir: '30-doc/pdf', label: '30-doc/pdf PDF 读物' },
  { dir: '30-doc/office', label: '30-doc/office Office 文档' },
  { dir: '30-doc/ebook', label: '30-doc/ebook 电子书' },
  { dir: '30-doc/text', label: '30-doc/text 文本' },
];

export function ResourceSourcesModal({
  open,
  isAuthenticated,
  isAdmin,
  onUpdated,
  onClose,
}: ResourceSourcesModalProps) {
  useBackClose(open, onClose);
  const [activeTab, setActiveTab] = useState<'library' | 'download'>('library');

  const [root, setRoot] = useState<ResourceSourceConfig | null>(null);
  const [convention, setConvention] = useState<ConventionNode[]>([]);
  const [looseCount, setLooseCount] = useState(0);
  const [loading, setLoading] = useState(false);

  // Root editor
  const [editingRoot, setEditingRoot] = useState(false);
  const [rootInput, setRootInput] = useState('');
  const [savingRoot, setSavingRoot] = useState(false);

  // Directory browser
  const [roots, setRoots] = useState<Array<{ label: string; hostPath: string; exists: boolean }>>([]);
  const [browsePath, setBrowsePath] = useState('');
  const [browseDirs, setBrowseDirs] = useState<Array<{ name: string; hostPath: string }>>([]);
  const [breadcrumbs, setBreadcrumbs] = useState<Array<{ name: string; path: string }>>([]);
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [browseTest, setBrowseTest] = useState<{
    exists: boolean;
    isDirectory: boolean;
    readable: boolean;
    itemCount: number;
    error?: string;
  } | null>(null);

  // Upload
  const [uploadTarget, setUploadTarget] = useState('00-inbox');
  const [seriesName, setSeriesName] = useState('');
  const [uploading, setUploading] = useState(false);

  // Maintenance
  const [scanning, setScanning] = useState(false);
  const [patternJob, setPatternJob] = useState<{ status: string; progress: number; message: string | null } | null>(null);
  const [storage, setStorage] = useState<{ usedText: string; quotaText: string; percent: number } | null>(null);
  const [patternStarting, setPatternStarting] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Downloader
  const [dlUrl, setDlUrl] = useState('');
  const [dlExtractAudio, setDlExtractAudio] = useState(false);
  const [dlSubtitles, setDlSubtitles] = useState(true);
  const [dlTranslate, setDlTranslate] = useState(true);
  const [dlAsr, setDlAsr] = useState(true);
  const [submittingDl, setSubmittingDl] = useState(false);
  const [downloadTasks, setDownloadTasks] = useState<DownloadTask[]>([]);
  const sseRef = useRef<EventSource | null>(null);

  const loadLibrary = async () => {
    setLoading(true);
    try {
      const resp = await fetch('/api/sources');
      const data = (await resp.json()) as {
        root: ResourceSourceConfig;
        convention: ConventionNode[];
        looseCount: number;
      };
      setRoot(data.root);
      setConvention(data.convention || []);
      setLooseCount(data.looseCount || 0);
      if (!rootInput) setRootInput(data.root?.path || '');
    } finally {
      setLoading(false);
    }
  };

  const loadTasks = async () => {
    try {
      const resp = await fetch('/api/download');
      const data = (await resp.json()) as { tasks: DownloadTask[] };
      setDownloadTasks(data.tasks || []);
    } catch {
      // ignore
    }
  };

  const loadRoots = async () => {
    try {
      const resp = await fetch('/api/sources/browse');
      const data = (await resp.json()) as {
        roots?: Array<{ label: string; hostPath: string; exists: boolean }>;
      };
      setRoots(data.roots || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const load = async () => {
      try {
        const resp = await fetch('/api/patterns/index');
        const data = (await resp.json()) as { job: { status: string; progress: number; message: string | null } | null };
        if (alive) setPatternJob(data.job);
      } catch {
        /* 忽略 */
      }
    };
    void load();
    const timer = setInterval(() => { if (alive) void load(); }, 4000);
    return () => { alive = false; clearInterval(timer); };
  }, [open]);

  useEffect(() => {
    if (!open) {
      sseRef.current?.close();
      sseRef.current = null;
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);
    void loadTasks();
    void fetch('/api/storage')
      .then((r) => r.json())
      .then((d) => {
        if (d?.quotaText) {
          setStorage({ usedText: d.usedText, quotaText: d.quotaText, percent: d.percent || 0 });
        }
      })
      .catch(() => {});

    const sse = new EventSource('/api/download/progress');
    sseRef.current = sse;
    sse.addEventListener('init', (e) => {
      try {
        setDownloadTasks(JSON.parse(e.data) as DownloadTask[]);
      } catch {
        // ignore
      }
    });
    sse.addEventListener('task', (e) => {
      try {
        const updated = JSON.parse(e.data) as DownloadTask;
        setDownloadTasks((prev) => {
          const idx = prev.findIndex((t) => t.id === updated.id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = updated;
            return next;
          }
          return [updated, ...prev];
        });
        if (updated.status === 'completed') {
          onUpdated();
          void loadLibrary();
        }
      } catch {
        // ignore
      }
    });

    return () => sse.close();
  }, [open]);

  const ensureAuth = () => {
    if (!isAuthenticated) {
      goSignIn();
      return false;
    }
    return true;
  };

  const browseInto = async (dirPath: string) => {
    setBrowsePath(dirPath);
    try {
      const resp = await fetch(`/api/sources/browse?path=${encodeURIComponent(dirPath)}`);
      const data = (await resp.json()) as {
        directories?: Array<{ name: string; hostPath: string }>;
        breadcrumbs?: Array<{ name: string; path: string }>;
        parentPath?: string | null;
        test?: {
          exists: boolean;
          isDirectory: boolean;
          readable: boolean;
          itemCount: number;
          error?: string;
        };
      };
      if (resp.ok) {
        setBrowseDirs(data.directories || []);
        setBreadcrumbs(data.breadcrumbs || []);
        setParentPath(data.parentPath || null);
        setBrowseTest(data.test || null);
      }
    } catch {
      // ignore
    }
  };

  const handleSaveRoot = async () => {
    if (!ensureAuth()) return;
    setSavingRoot(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const resp = await fetch('/api/sources', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: rootInput.trim() }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        root?: ResourceSourceConfig;
        created?: string[];
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || '保存根目录失败');
        return;
      }
      setRoot(data.root || null);
      setEditingRoot(false);
      setStatusMsg(
        `库根目录已切换为 ${data.root?.path}，并补齐规范目录 ${data.created?.length || 0} 个`
      );
      onUpdated();
    } catch {
      setErrorMsg('网络请求失败');
    } finally {
      setSavingRoot(false);
    }
  };

  const handleRebuildSkeleton = async () => {
    if (!ensureAuth()) return;
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/sources', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rebuildSkeleton: true }),
      });
      const data = (await resp.json()) as { ok?: boolean; created?: string[]; error?: string };
      if (!resp.ok) {
        setErrorMsg(data.error || '重建目录失败');
        return;
      }
      setStatusMsg(`规范目录骨架已校验，补齐 ${data.created?.length || 0} 个空目录`);
      await loadLibrary();
    } catch {
      setErrorMsg('网络请求失败');
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !ensureAuth()) return;
    setUploading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const form = new FormData();
      form.append('file', file);

      const resp = await fetch('/api/upload', { method: 'POST', body: form });
      const data = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        storedPath?: string;
        item?: { title: string };
        extract?: { pageCount: number; segmentCount: number; ocrEngine: string } | null;
      };
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || '上传失败');
        return;
      }
      setStatusMsg(
        `已上传《${data.item?.title || file.name}》，已存入你的空间` +
          (data.extract
            ? ` · ${data.extract.pageCount} 页 / ${data.extract.segmentCount} 句（${data.extract.ocrEngine}）`
            : '')
      );
      await loadLibrary();
      onUpdated();
    } catch {
      setErrorMsg('上传失败');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleIndexPatterns = async () => {
    if (!ensureAuth()) return;
    setPatternStarting(true);
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/patterns/index', { method: 'POST' });
      const data = (await resp.json()) as { status?: string; message?: string };
      if (!resp.ok) {
        setErrorMsg(data.message || '提交索引任务失败');
        return;
      }
      setStatusMsg('句式索引任务已提交，后台会扫描全部字幕（进度见下方按钮）');
      setPatternJob({ status: data.status || 'queued', progress: 0, message: '等待索引服务接单' });
    } catch {
      setErrorMsg('提交索引任务失败');
    } finally {
      setPatternStarting(false);
    }
  };

  const handleScan = async () => {
    if (!ensureAuth()) return;
    setScanning(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const resp = await fetch('/api/sources/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ extractDocs: true }),
      });
      const data = (await resp.json()) as {
        totalItems?: number;
        extractedDocs?: number;
        scannedDocs?: number;
      };
      setStatusMsg(
        `扫描完成：共 ${data.totalItems || 0} 项资源，文档识别 ${data.extractedDocs || 0} 份（含扫描版 OCR ${data.scannedDocs || 0} 份）`
      );
      await loadLibrary();
      onUpdated();
    } catch {
      setErrorMsg('扫描与识别失败');
    } finally {
      setScanning(false);
    }
  };

  const handleOrganize = async () => {
    if (!ensureAuth()) return;
    if (looseCount === 0) {
      setStatusMsg('根目录下没有需要归类的散落文件');
      return;
    }
    setOrganizing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const resp = await fetch('/api/sources/organize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apply: true }),
      });
      const data = (await resp.json()) as { ok?: boolean; moved?: number; error?: string };
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || '归档整理失败');
        return;
      }
      setStatusMsg(`已按规范归档 ${data.moved || 0} 个散落文件`);
      await loadLibrary();
      onUpdated();
    } catch {
      setErrorMsg('归档整理失败');
    } finally {
      setOrganizing(false);
    }
  };

  const handleCreateDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dlUrl.trim() || !ensureAuth()) return;
    setSubmittingDl(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const resp = await fetch('/api/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: dlUrl.trim(),
          extractAudio: dlExtractAudio,
          subtitles: dlSubtitles,
          translateSubtitles: dlSubtitles && dlTranslate,
          asrFallback: dlSubtitles && dlAsr,
        }),
      });
      const data = (await resp.json()) as { ok?: boolean; task?: DownloadTask; error?: string };
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || '提交下载任务失败');
        return;
      }
      setDlUrl('');
      setStatusMsg(`已加入抓取队列：${data.task?.title || '解析中...'}`);
      void loadTasks();
    } catch {
      setErrorMsg('网络请求失败');
    } finally {
      setSubmittingDl(false);
    }
  };

  const handleCancelDownload = async (id: string) => {
    try {
      await fetch(`/api/download?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      void loadTasks();
    } catch {
      // ignore
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-[min(48rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-line-strong bg-panel text-ink shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="flex items-center gap-3">
            <h2 className="text-base font-medium text-ink">我的空间</h2>
            <div className="flex rounded-lg border border-line bg-ink/10 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setActiveTab('library')}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  activeTab === 'library'
                    ? 'bg-accent text-white shadow'
                    : 'text-ink-2 hover:text-ink'
                }`}
              >
                上传与存储
              </button>
              {isAdmin && (
              <button
                type="button"
                onClick={() => setActiveTab('download')}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
                  activeTab === 'download'
                    ? 'bg-accent text-white shadow'
                    : 'text-ink-2 hover:text-ink'
                }`}
              >
                <Download className="h-3.5 w-3.5" />
                <span>B站/YouTube 抓取</span>
                {downloadTasks.some((t) => t.status === 'downloading' || t.status === 'queued') && (
                  <span className="h-2 w-2 animate-pulse rounded-full bg-ok" />
                )}
              </button>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-ink-2 hover:bg-ink/10 hover:text-ink relative after:absolute after:-inset-2 after:content-['']"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
          {statusMsg && (
            <div className="flex items-center gap-2 rounded-xl border border-ok/30 bg-ok/10 px-3.5 py-2.5 text-xs text-ok">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />
              <span>{statusMsg}</span>
            </div>
          )}
          {errorMsg && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-500">
              {errorMsg}
            </div>
          )}

          {!isAdmin || activeTab === 'library' ? (
            <>
              {/* 存储空间 */}
              <div className="rounded-xl border border-line bg-gradient-to-br from-panel to-deep p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
                    <HardDrive className="h-4 w-4 text-ok" />
                    <span>我的资源空间</span>
                  </div>
                  <span className="font-mono text-[11px] tabular-nums text-ink-2">
                    {storage ? `${storage.usedText} / ${storage.quotaText}` : '加载中…'}
                  </span>
                </div>
                <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-line">
                  <div
                    className={`h-full rounded-full ${(storage?.percent || 0) >= 90 ? 'bg-red-500' : 'bg-accent'}`}
                    style={{ width: `${storage?.percent || 0}%` }}
                  />
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-ink-2">
                  所有资源都挂在个人名下；上传按登录账号自动隔离。把资源设为公开后，其他登录用户和游客可通过播放页查看。
                </p>
              </div>

              {/* 上传 */}
              <div className="space-y-3 rounded-xl border border-line bg-ink/5 p-4">
                <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
                  <Upload className="h-4 w-4 text-accent-ink" />
                  <span>上传到我的空间</span>
                </div>
                <p className="text-[11px] leading-relaxed text-ink-2">
                  系统按文件类型自动归类：视频 → 10-video，音频 → 20-audio，文档 → 30-doc。无需手动选择目录。
                </p>
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-accent/60 bg-accent/10 px-4 py-3 text-xs font-medium text-accent-ink transition-colors hover:bg-accent/20">
                  {uploading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  <span>{uploading ? '上传并识别中...' : '选择文件上传'}</span>
                  <input
                    type="file"
                    accept=".pdf,.docx,.pptx,.xlsx,.epub,.md,.txt,.csv,.mp4,.mkv,.mp3,.m4a,.wav"
                    onChange={(e) => void handleUploadFile(e)}
                    className="hidden"
                    disabled={uploading}
                  />
                </label>
              </div>

              {isAdmin && (
                <div className="space-y-3 rounded-xl border border-line bg-ink/5 p-4">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
                    <Sparkles className="h-4 w-4 text-accent-ink" />
                    <span>系统维护（仅管理员）</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-ink-2">
                    重建全库句式索引。系统媒体目录由 S3 索引提供，不再扫描本地目录。
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleIndexPatterns()}
                    disabled={patternStarting || patternJob?.status === 'running' || patternJob?.status === 'queued'}
                    className="flex items-center justify-center gap-2 rounded-xl border border-accent/40 bg-accent/15 px-4 py-2.5 text-xs font-medium text-accent-ink transition-colors hover:bg-accent/25 disabled:opacity-50"
                  >
                    {patternStarting || patternJob?.status === 'running' || patternJob?.status === 'queued' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    <span>
                      {patternJob?.status === 'running' || patternJob?.status === 'queued'
                        ? `句式索引 ${patternJob?.progress ?? 0}%`
                        : '重建句式索引'}
                    </span>
                  </button>
                  {(patternJob?.status === 'running' || patternJob?.status === 'queued') && (
                    <div className="rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-[11px] text-accent-ink">
                      {patternJob.message || '索引服务正在扫描全部字幕…'}
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink/10">
                        <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${patternJob.progress ?? 0}%` }} />
                      </div>
                    </div>
                  )}
                  {patternJob?.status === 'done' && (
                    <div className="text-[11px] text-ok">{patternJob.message || '句式索引已更新'}</div>
                  )}
                </div>
              )}
            </>
          ) : (
            /* 抓取 Tab */
            <div className="space-y-4">
              <form
                onSubmit={handleCreateDownload}
                className="space-y-3 rounded-xl border border-line bg-ink/5 p-4"
              >
                <div className="flex items-center gap-2 text-xs font-medium text-ink">
                  <Download className="h-4 w-4 text-accent-ink" />
                  <span>B站 / YouTube 自动抓取入库</span>
                </div>
                <p className="text-[11px] leading-relaxed text-ink-2">
                  自动落盘 <span className="font-mono text-accent-ink">40-import/&lt;平台&gt;/&lt;作者&gt;/</span>
                  （纯音频进 <span className="font-mono text-accent-ink">20-audio/&lt;平台&gt;/&lt;作者&gt;/</span>），
                  同时抓取原生与 AI 双语字幕并转 VTT，完成后自动刷新资源库。
                </p>

                <input
                  type="url"
                  value={dlUrl}
                  onChange={(e) => setDlUrl(e.target.value)}
                  placeholder="粘贴 B站（https://www.bilibili.com/video/BV...）或 YouTube 链接"
                  required
                  className="w-full rounded-lg border border-line-strong bg-ink/10 px-3.5 py-2 font-mono text-xs text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
                />

                <div className="flex flex-col gap-1">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-ink-2">
                    <input
                      type="checkbox"
                      checked={dlSubtitles}
                      onChange={(e) => setDlSubtitles(e.target.checked)}
                      className="accent-accent"
                    />
                    <span>提取双语字幕并合并成精读字幕（.vtt）</span>
                  </label>
                  <label
                    className={`ml-5 inline-flex cursor-pointer items-center gap-1.5 text-xs ${
                      dlSubtitles ? 'text-ink-2' : 'text-ink-3'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={dlTranslate}
                      disabled={!dlSubtitles}
                      onChange={(e) => setDlTranslate(e.target.checked)}
                      className="accent-accent"
                    />
                    <span>无中文字幕时用 AI 自动翻译（英文主字幕 + 中文对照）</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-ink-2">
                    <input
                      type="checkbox"
                      checked={dlExtractAudio}
                      onChange={(e) => setDlExtractAudio(e.target.checked)}
                      className="accent-accent"
                    />
                    <span>仅提取纯音频 MP3（进 20-audio，磨耳朵）</span>
                  </label>
                  <label
                    className={`ml-5 inline-flex cursor-pointer items-center gap-1.5 text-xs ${
                      dlSubtitles ? 'text-ink-2' : 'text-ink-3'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={dlAsr}
                      disabled={!dlSubtitles}
                      onChange={(e) => setDlAsr(e.target.checked)}
                      className="accent-accent"
                    />
                    <span>平台无字幕时用本地 ASR 生成（SenseVoice，无需登录）</span>
                  </label>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={submittingDl || !dlUrl.trim()}
                    className="flex items-center gap-2 rounded-lg bg-accent px-5 py-2 text-xs font-medium text-white shadow-md hover:bg-accent/90 disabled:opacity-40"
                  >
                    {submittingDl ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5 fill-current" />
                    )}
                    <span>开始抓取</span>
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-ink-2">
                  <span>抓取任务 ({downloadTasks.length})</span>
                  <button
                    type="button"
                    onClick={() => void loadTasks()}
                    className="flex items-center gap-1 text-[11px] text-accent-ink hover:underline"
                  >
                    <RefreshCw className="h-3 w-3" /> 刷新
                  </button>
                </div>

                {downloadTasks.length === 0 ? (
                  <div className="rounded-xl border border-line bg-ink/5 py-8 text-center text-xs text-ink-3">
                    暂无任务，粘贴链接即可开始
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {downloadTasks.map((t) => (
                      <div
                        key={t.id}
                        className="space-y-2 rounded-xl border border-line bg-ink/10 p-3.5"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                  t.status === 'completed'
                                    ? 'bg-ok/15 text-ok'
                                    : t.status === 'downloading'
                                      ? 'animate-pulse bg-accent/20 text-accent-ink'
                                      : t.status === 'processing'
                                        ? 'bg-purple-500/20 text-purple-300'
                                        : t.status === 'error'
                                          ? 'bg-red-500/20 text-red-500'
                                          : 'bg-ink/10 text-ink-2'
                                }`}
                              >
                                {t.status === 'completed'
                                  ? '已完成'
                                  : t.status === 'downloading'
                                    ? '下载中'
                                    : t.status === 'processing'
                                      ? '转码字幕'
                                      : t.status === 'error'
                                        ? '错误'
                                        : t.status === 'cancelled'
                                          ? '已取消'
                                          : '排队中'}
                              </span>
                              <span className="truncate text-xs font-medium text-ink">
                                {t.title}
                              </span>
                            </div>
                            <div className="mt-1 truncate font-mono text-[11px] text-ink-2">
                              → {t.targetDir}
                            </div>
                          </div>
                          {t.status === 'downloading' && (
                            <button
                              type="button"
                              onClick={() => void handleCancelDownload(t.id)}
                              className="shrink-0 rounded px-2 py-1 text-xs text-red-400 hover:bg-red-500/10"
                            >
                              取消
                            </button>
                          )}
                        </div>

                        {t.status === 'downloading' && (
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[11px] text-ink-2">
                              <span>
                                {t.progress.toFixed(1)}% {t.filesize ? `of ${t.filesize}` : ''}
                              </span>
                              <span>
                                {t.speed} {t.eta ? `· 剩余 ${t.eta}` : ''}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink/10">
                              <div
                                className="h-full bg-gradient-to-r from-accent to-accent-ink transition-[width] duration-300"
                                style={{ width: `${Math.max(3, t.progress)}%` }}
                              />
                            </div>
                          </div>
                        )}

                        {t.errorMsg && (
                          <div className="rounded bg-red-500/10 px-2.5 py-1 text-[11px] text-red-500">
                            {t.errorMsg}
                          </div>
                        )}

                        {t.subtitleNote && (
                          <div
                            className={`rounded px-2.5 py-1 text-[11px] ${
                              t.subtitleNote.startsWith('字幕')
                                ? 'bg-ok/10 text-ok'
                                : 'bg-accent/10 text-accent-ink'
                            }`}
                          >
                            {t.subtitleNote}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-start gap-1.5 rounded-lg border border-line bg-ink/5 px-3 py-2 text-[11px] text-ink-2">
                <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-accent-ink" />
                <span>
                  抓取完成后无需手工移动：文件已按平台与作者归档，扫描器会自动识别入库并生成字幕精读。
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
