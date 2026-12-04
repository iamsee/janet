import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getLibraryRoot, invalidateCatalogCache, rebuildSystemCatalog } from './media';
import { finalizeDownloadedSubtitles } from './subtitle-pipeline';
import { transcribeVideoToBilingualCues } from './asr';
import { serializeToVtt } from './subtitle';

export interface DownloadTask {
  id: string;
  url: string;
  title: string;
  targetDir: string;
  /**
   * 入队者的 Logto sub。进程内任务只在内存里，重启即消失；
   * 老任务（本字段引入前入队）没有 owner，按「只有管理员看得到」处理。
   */
  ownerId?: string | null;
  status: 'queued' | 'downloading' | 'processing' | 'completed' | 'error' | 'cancelled';
  progress: number; // 0 - 100
  speed: string;
  eta: string;
  filesize: string;
  filename: string | null;
  errorMsg: string | null;
  subtitleNote: string | null;
  createdAt: string;
  updatedAt: string;
  logs: string[];
}

export interface EnqueueDownloadOptions {
  url: string;
  targetDir?: string;
  /** 入队者 Logto sub（/api/download 从登录会话写入，用于「我的 · 任务」归属过滤） */
  ownerId?: string | null;
  extractAudio?: boolean;
  subtitles?: boolean;
  /** 只有英文字幕时，用 LLM 自动生成中文对照（默认开启） */
  translateSubtitles?: boolean;
  /** 平台完全没有字幕时，用 ASR 自动生成（默认开启） */
  asrFallback?: boolean;
}

type TaskListener = (task: DownloadTask) => void;

class DownloadManager {
  private tasks = new Map<string, DownloadTask>();
  private processes = new Map<string, ChildProcess>();
  private listeners = new Set<TaskListener>();

  public getTasks(): DownloadTask[] {
    return Array.from(this.tasks.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  public getTask(id: string): DownloadTask | undefined {
    return this.tasks.get(id);
  }

  public subscribe(listener: TaskListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(task: DownloadTask) {
    task.updatedAt = new Date().toISOString();
    for (const listener of this.listeners) {
      try {
        listener(task);
      } catch {
        // ignore
      }
    }
  }

  public getYtDlpPath(): string {
    const candidates = [
      process.env.YT_DLP_PATH,
      '/data/bin/yt-dlp',
      'yt-dlp',
    ].filter(Boolean) as string[];

    for (const c of candidates) {
      if (fs.existsSync(c)) {
        try {
          fs.accessSync(c, fs.constants.X_OK);
          return c;
        } catch {
          // ignore
        }
      }
    }
    return 'yt-dlp';
  }

  public getFfmpegPath(): string {
    const candidates = [
      process.env.FFMPEG_PATH,
      '/data/bin/ffmpeg',
      '/usr/bin/ffmpeg',
    ].filter(Boolean) as string[];

    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return 'ffmpeg';
  }

  public async enqueue(options: EnqueueDownloadOptions): Promise<DownloadTask> {
    const url = options.url.trim();
    if (!url) throw new Error('URL 不能为空');

    const platform = /bilibili\.com|b23\.tv/i.test(url) ? 'bilibili' : 'youtube';
    const root = await getLibraryRoot();
    if (!root.exists) {
      // S3-only 模式下本地库已删除：下载需要落盘做转码/字幕，按需重建空目录，
      // 下载完成后再由 rebuildSystemCatalog 增量入库并同步到 S3。
      try {
        fs.mkdirSync(root.resolvedPath, { recursive: true });
      } catch {
        throw new Error(`库根目录不可用：${root.path}`);
      }
    }

    // 规范落点：视频 -> 40-import/<平台>/<作者>；纯音频 -> 20-audio/<平台>/<作者>
    // 作者目录由 yt-dlp 的 uploader 字段自动创建，用户无需手工分类
    const baseDirRel = options.extractAudio
      ? path.posix.join('20-audio', platform)
      : path.posix.join('40-import', platform);

    const resolvedTarget = path.join(root.resolvedPath, baseDirRel);
    fs.mkdirSync(resolvedTarget, { recursive: true });

    const taskId = 'dl-' + crypto.randomBytes(6).toString('hex');
    const task: DownloadTask = {
      id: taskId,
      url,
      title: '正在解析媒体信息...',
      targetDir: path.posix.join(root.path, baseDirRel),
      ownerId: options.ownerId ?? null,
      status: 'queued',
      progress: 0,
      speed: '',
      eta: '',
      filesize: '',
      filename: null,
      errorMsg: null,
      subtitleNote: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      logs: [],
    };

    this.tasks.set(taskId, task);
    this.notify(task);

    // Run async in background
    setTimeout(() => {
      void this.executeDownload(task, resolvedTarget, options);
    }, 50);

    return task;
  }

  public cancel(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task) return false;
    const proc = this.processes.get(id);
    if (proc) {
      proc.kill('SIGTERM');
      this.processes.delete(id);
    }
    task.status = 'cancelled';
    this.notify(task);
    return true;
  }

  /**
   * 从队列里移除一条记录（只丢内存里的任务对象，**不动已落盘的文件**）。
   * 「我的 · 任务」删除任务时走这里：产出文件仍在媒体库里，能正常播放。
   */
  public remove(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task) return false;
    const proc = this.processes.get(id);
    if (proc) {
      proc.kill('SIGTERM');
      this.processes.delete(id);
    }
    return this.tasks.delete(id);
  }

  private findNewestOutput(destDir: string): string | null {
    let best: { file: string; mtime: number } | null = null;
    const walk = (dir: string, depth: number) => {
      if (depth > 3) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(full, depth + 1);
          continue;
        }
        if (!/\.(mp4|mkv|webm|mov|m4v|mp3|m4a|opus|flac|wav)$/i.test(e.name)) continue;
        try {
          const mtime = fs.statSync(full).mtimeMs;
          if (!best || mtime > best.mtime) best = { file: full, mtime };
        } catch {
          // ignore
        }
      }
    };
    walk(destDir, 0);
    return best ? (best as { file: string; mtime: number }).file : null;
  }

  private async executeDownload(
    task: DownloadTask,
    destDir: string,
    options: EnqueueDownloadOptions
  ) {
    const ytdlp = this.getYtDlpPath();
    const ffmpeg = this.getFfmpegPath();
    const ffmpegDir = path.dirname(ffmpeg);

    const isYoutube = /youtube\.com|youtu\.be/i.test(task.url);

    const args: string[] = [
      '--no-colors',
      '--newline',
      '--ffmpeg-location',
      ffmpegDir,
      // 规范落点：按上传者自动建子目录，统一文件名 [标题] [视频ID].扩展名
      '--output',
      path.join(destDir, '%(uploader,channel,creator).80B/%(title).120B [%(id)s].%(ext)s'),
      '--trim-filenames',
      '150',
      '--no-overwrites',
    ];

    // 需要走代理时由 YT_PROXY 指定（例如 http://127.0.0.1:7890）
    if (isYoutube && process.env.YT_PROXY) {
      args.push('--proxy', process.env.YT_PROXY);
    }

    // 字幕：抓原生字幕 + 平台 AI 字幕（B站 ai-zh / YouTube auto-caption）
    if (options.subtitles !== false) {
      args.push(
        '--write-subs',
        '--write-auto-subs',
        '--sub-langs',
        'en,en-US,en-orig,en-GB,ai-en,zh,zh-Hans,zh-Hant,zh-CN,zh-TW,ai-zh',
        '--sub-format',
        'vtt/best',
        '--convert-subs',
        'vtt',
        '--sleep-subtitles',
        '1'
      );
    }

    // B站 AI 字幕与高码率需要登录态：存在 cookies 文件时自动带上
    const cookiesPath =
      process.env.YTDLP_COOKIES_PATH || path.join(process.env.DATA_DIR || '/data', 'yt-dlp-cookies.txt');
    if (fs.existsSync(cookiesPath)) {
      args.push('--cookies', cookiesPath);
    }

    // 记录最终视频路径，供下载后字幕收尾使用
    const pathFile = path.join('/tmp', `janet-dl-${task.id}.path`);
    args.push('--print-to-file', 'after_move:filepath', pathFile);

    if (options.extractAudio) {
      args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
    } else {
      // Prefer standard 1080p/720p H.264 + AAC mp4 for instant browser compatibility
      args.push(
        '-f',
        'bv*[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b',
        '--merge-output-format',
        'mp4'
      );
    }

    args.push(task.url);

    task.status = 'downloading';
    this.notify(task);

    try {
      const child = spawn(ytdlp, args);
      this.processes.set(task.id, child);

      child.stdout.on('data', (chunk: Buffer) => {
        const lines = chunk.toString('utf8').split('\n');
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          if (task.logs.length > 200) task.logs.shift();
          task.logs.push(line);

          // Detect title
          const titleMatch = line.match(/\[(?:youtube|bilibili)\]\s+Extracting URL:\s+(.+)/i) ||
                             line.match(/\[download\]\s+Destination:\s+(.+)/i);
          if (titleMatch && task.title === '正在解析媒体信息...') {
            const base = path.basename(titleMatch[1]);
            task.title = base.replace(/\[[^\]]+\]\.[^.]+$/, '').trim() || base;
          }

          // Detect filename
          const destMatch = line.match(/\[download\]\s+Destination:\s+(.+)/i) ||
                            line.match(/\[Merger\]\s+Merging formats into "(.+)"/i);
          if (destMatch) {
            task.filename = path.basename(destMatch[1]);
            if (task.title === '正在解析媒体信息...') {
              task.title = task.filename.replace(/\[[^\]]+\]\.[^.]+$/, '').trim() || task.filename;
            }
          }

          // Progress parsing: [download]  45.2% of ~120.00MiB at  4.50MiB/s ETA 00:15
          const progMatch = line.match(
            /\[download\]\s+([\d.]+)%\s+of\s+~?([\d.]+\w+)(?:\s+at\s+([\d.]+\w+\/s))?(?:\s+ETA\s+([\d:]+))?/i
          );
          if (progMatch) {
            task.progress = parseFloat(progMatch[1]);
            task.filesize = progMatch[2] || task.filesize;
            task.speed = progMatch[3] || task.speed;
            task.eta = progMatch[4] || task.eta;
            this.notify(task);
          }

          // Processing phase
          if (line.includes('[Merger]') || line.includes('[ExtractAudio]') || line.includes('[Subtitles]')) {
            task.status = 'processing';
            this.notify(task);
          }
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8').trim();
        if (text) {
          if (task.logs.length > 200) task.logs.shift();
          task.logs.push(`[stderr] ${text}`);
          this.notify(task);
        }
      });

      await new Promise<void>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) => {
          this.processes.delete(task.id);
          if (code === 0) {
            resolve();
          } else if ((task.status as string) === 'cancelled') {
            resolve();
          } else {
            reject(new Error(`yt-dlp 退出异常，退出代码: ${code}`));
          }
        });
      });

      if ((task.status as string) !== 'cancelled') {
        // ---- 字幕收尾：合并双语 / 自动补中文 ----
        task.status = 'processing';
        task.subtitleNote = '正在收尾字幕...';
        this.notify(task);

        let videoPath: string | null = null;
        try {
          const raw = fs.readFileSync(pathFile, 'utf8').trim().split('\n').filter(Boolean).pop();
          if (raw && fs.existsSync(raw)) videoPath = raw;
        } catch {
          // ignore
        }
        try {
          fs.unlinkSync(pathFile);
        } catch {
          // ignore
        }

        if (!videoPath) {
          videoPath = this.findNewestOutput(destDir);
        }

        // 产出文件名：yt-dlp 跳过已存在文件时不会打 Destination 行，只能靠落盘路径兜底
        if (videoPath) task.filename = path.basename(videoPath);

        if (videoPath && !options.extractAudio) {
          // 标题兜底：优先用真实落盘文件名（避免标题变成带 query 的 URL）
          {
            const base = path.basename(videoPath).replace(/\.[^.]+$/, '');
            const cleanedTitle = base.replace(/\s*\[[^\]]+\]$/, '').trim();
            if (cleanedTitle) task.title = cleanedTitle;
          }

          try {
            const sub = await finalizeDownloadedSubtitles(videoPath, {
              translate: options.translateSubtitles !== false,
            });
            if (sub.written) {
              task.subtitleNote =
                `字幕就绪：${sub.cueCount} 句` +
                (sub.bilingual ? (sub.translated ? '（AI 双语）' : '（双语）') : '（单语）');
            } else if (options.asrFallback !== false) {
              // 平台本身没有字幕（例如 UP 未上传/未生成 AI 字幕）→ 本地 ASR 兜底
              task.status = 'processing';
              task.subtitleNote = '该视频平台无字幕轨，正在用本地 ASR 生成双语字幕（耗时取决于视频时长）';
              this.notify(task);

              const cues = await transcribeVideoToBilingualCues(videoPath, (p) => {
                task.subtitleNote = `ASR ${p.stage}：${p.message || ''} ${
                  p.total > 1 ? `${p.done}/${p.total}` : ''
                }`.trim();
                this.notify(task);
              });

              if (cues.length > 0) {
                const ext = path.extname(videoPath);
                const target = videoPath.slice(0, videoPath.length - ext.length) + '.vtt';
                fs.writeFileSync(target, serializeToVtt(cues), 'utf8');
                const bilingual = cues.some((c) => c.secondaryText);
                task.subtitleNote = `ASR 字幕就绪：${cues.length} 句${bilingual ? '（英中对照）' : ''}`;
              } else {
                task.subtitleNote = '该视频无字幕轨，ASR 也未识别到语音';
              }
            } else {
              task.subtitleNote = '该视频平台无字幕轨（平台字幕可能需要登录 Cookie），已关闭 ASR 兜底';
            }
            if (task.logs.length > 200) task.logs.shift();
            task.logs.push(`[subtitles] ${task.subtitleNote}`);
          } catch (e) {
            task.subtitleNote = `字幕处理失败：${e instanceof Error ? e.message : String(e)}`;
          }
        }

        task.status = 'completed';
        task.progress = 100;
        this.notify(task);

        // Auto rescan & trigger media index refresh
        invalidateCatalogCache();
        void rebuildSystemCatalog(true);
      }
    } catch (err) {
      if ((task.status as string) !== 'cancelled') {
        task.status = 'error';
        task.errorMsg = err instanceof Error ? err.message : String(err);
        this.notify(task);
      }
    }
  }
}

const globalForDownloader = globalThis as unknown as {
  janetDownloadManager?: DownloadManager;
};

export const downloadManager =
  globalForDownloader.janetDownloadManager || new DownloadManager();

if (process.env.NODE_ENV !== 'production') {
  globalForDownloader.janetDownloadManager = downloadManager;
}
