import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { QueueDriver, QueueSubmitInput, QueueSubmitResult } from './driver';
import { QueueUnsupportedError, isInlineTranscodeKind } from './driver';
import { s3DownloadToFile, s3PutFile } from '../s3';
import {
  markRenditionDone,
  markRenditionError,
  markRenditionProgress,
  markRenditionRunning,
  renditionOutKey,
} from '../rendition';

/**
 * 进程内任务队列（默认驱动）。
 *
 * - 并发上限 2（单容器单进程内生效；多副本部署时每个副本各自排队）
 * - 目前只实现 480p 转码：下载源对象 → ffmpeg 生成 480p → 写回对象存储 →
 *   回写 media_renditions（status/progress/s3_key/size_bytes）
 * - 进度通过 `-progress pipe:1` 解析，最多每 1.5s 写一次库
 * - 队列状态挂在 globalThis，dev 热更新不会重复建队列
 *
 * 其它 kind（字幕重生成 / 频道同步等）仍需要 `QUEUE_DRIVER=duty`。
 */

const MAX_CONCURRENCY = 2;
const PROGRESS_INTERVAL_MS = 1500;

interface InlineJob {
  id: string;
  kind: string;
  mediaId: string;
  s3Key: string;
  outKey: string;
  title: string;
}

interface InlineQueueState {
  pending: InlineJob[];
  active: Set<string>;
  activeMedia: Set<string>;
  seq: number;
  pumpTimer: NodeJS.Timeout | null;
}

const globalForInlineQueue = globalThis as unknown as {
  janetInlineQueue?: InlineQueueState;
};

function state(): InlineQueueState {
  if (!globalForInlineQueue.janetInlineQueue) {
    globalForInlineQueue.janetInlineQueue = {
      pending: [],
      active: new Set(),
      activeMedia: new Set(),
      seq: 0,
      pumpTimer: null,
    };
  }
  return globalForInlineQueue.janetInlineQueue;
}

function dataDir(): string {
  return process.env.DATA_DIR || '/data';
}

function ffmpegBin(): string {
  return process.env.FFMPEG_PATH || 'ffmpeg';
}

function ffprobeBin(): string {
  return process.env.FFPROBE_PATH || 'ffprobe';
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readJobPayload(input: QueueSubmitInput): {
  mediaId: string;
  s3Key: string;
  outKey: string;
  title: string;
} {
  // submitDutyItem 传进来的是完整 DutySubmitInput；直接调用队列时也可以只传 payload
  const nested =
    input.payload && typeof input.payload === 'object'
      ? (input.payload as Record<string, unknown>)
      : ({} as Record<string, unknown>);
  const flat = input as unknown as Record<string, unknown>;
  const mediaId = asString(nested.mediaId) || asString(flat.mediaId);
  const s3Key = asString(nested.s3Key) || asString(flat.s3Key);
  const outKey =
    asString(nested.outKey) || asString(flat.outKey) || (mediaId ? renditionOutKey(mediaId) : '');
  const title = asString(nested.title) || asString(flat.title) || mediaId;
  return { mediaId, s3Key, outKey, title };
}

function schedulePump(delayMs = 0): void {
  const s = state();
  if (s.pumpTimer) return;
  s.pumpTimer = setTimeout(() => {
    s.pumpTimer = null;
    pump();
  }, delayMs);
  s.pumpTimer.unref?.();
}

function pump(): void {
  const s = state();
  while (s.active.size < MAX_CONCURRENCY && s.pending.length > 0) {
    const job = s.pending.shift();
    if (!job) break;
    s.active.add(job.id);
    void runJob(job).finally(() => {
      s.active.delete(job.id);
      s.activeMedia.delete(job.mediaId);
      schedulePump();
    });
  }
}

/** 解析 ffprobe 时长；拿不到返回 0（进度退化为不确定态） */
function probeDuration(file: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(ffprobeBin(), [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=nw=1:nk=1',
      file,
    ]);
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.on('error', () => resolve(0));
    child.on('close', () => {
      const value = Number.parseFloat(out.trim());
      resolve(Number.isFinite(value) && value > 0 ? value : 0);
    });
  });
}

/** ffmpeg 生成 480p，进度回调为 0-100 */
function transcode(
  src: string,
  dest: string,
  durationSec: number,
  onProgress: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      '-v',
      'error',
      '-y',
      '-i',
      src,
      '-vf',
      'scale=-2:480',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      '-progress',
      'pipe:1',
      '-nostats',
      dest,
    ];

    const child = spawn(ffmpegBin(), args);
    let stderr = '';
    let stdoutBuffer = '';
    let lastPercent = -1;

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() || '';
      for (const line of lines) {
        const eq = line.indexOf('=');
        if (eq < 0) continue;
        const key = line.slice(0, eq).trim();
        if (key !== 'out_time_us' && key !== 'out_time_ms') continue;
        const micros = Number(line.slice(eq + 1).trim());
        if (!Number.isFinite(micros) || durationSec <= 0) continue;
        const percent = Math.max(0, Math.min(99, Math.round(micros / 1_000_000 / durationSec * 100)));
        if (percent !== lastPercent) {
          lastPercent = percent;
          onProgress(percent);
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg 退出码 ${code}: ${stderr.trim().slice(-300) || '无输出'}`));
    });
  });
}

async function runJob(job: InlineJob): Promise<void> {
  const tmpDir = path.join(dataDir(), 'tmp');
  const token = crypto
    .createHash('sha1')
    .update(`${job.mediaId}:${job.s3Key}:${Date.now()}`)
    .digest('hex')
    .slice(0, 10);
  const srcExt = path.extname(job.s3Key) || '.bin';
  const srcPath = path.join(tmpDir, `janet-inline-${token}-src${srcExt}`);
  const outPath = path.join(tmpDir, `janet-inline-${token}-480p.mp4`);

  let lastWrite = 0;
  const report = (percent: number) => {
    const now = Date.now();
    if (now - lastWrite < PROGRESS_INTERVAL_MS) return;
    lastWrite = now;
    void markRenditionProgress(job.mediaId, percent, `转码中 ${percent}%`).catch(() => {});
  };

  try {
    await fs.promises.mkdir(tmpDir, { recursive: true });
    await markRenditionRunning(job.mediaId, '正在准备 480p…');

    try {
      await s3DownloadToFile(job.s3Key, srcPath);
    } catch (err) {
      throw new Error(
        `源对象读取失败（${job.s3Key}）：${err instanceof Error ? err.message : String(err)}`
      );
    }

    const duration = await probeDuration(srcPath);
    await markRenditionProgress(job.mediaId, 1, '转码中 1%');
    await transcode(srcPath, outPath, duration, report);

    const stat = await fs.promises.stat(outPath);
    if (stat.size < 1024) throw new Error('转码产物为空');

    await s3PutFile(job.outKey, outPath, 'video/mp4');
    await markRenditionDone(job.mediaId, {
      s3Key: job.outKey,
      sizeBytes: stat.size,
      message: '480p 已就绪',
    });
    console.log(
      `[inline-queue] 480p done media=${job.mediaId} size=${stat.size} out=${job.outKey}`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[inline-queue] 480p failed media=${job.mediaId}:`, message.slice(0, 300));
    await markRenditionError(job.mediaId, `转码失败：${message}`).catch(() => {});
  } finally {
    await fs.promises.rm(srcPath, { force: true }).catch(() => {});
    await fs.promises.rm(outPath, { force: true }).catch(() => {});
  }
}

export function createInlineDriver(): QueueDriver {
  return {
    name: 'inline',

    async submit(kind, input): Promise<QueueSubmitResult> {
      if (!isInlineTranscodeKind(kind)) throw new QueueUnsupportedError(kind);

      const data = readJobPayload(input);
      if (!data.mediaId) throw new Error('inline 转码缺少 mediaId');
      if (!data.s3Key) throw new Error('inline 转码缺少 s3Key');
      if (!data.outKey) throw new Error('inline 转码缺少 outKey');

      const s = state();
      const id = `inline-${Date.now().toString(36)}-${++s.seq}`;

      // 同一个媒体已经有任务在排队/执行：不重复入队，复用同一份产物
      if (!s.activeMedia.has(data.mediaId)) {
        s.activeMedia.add(data.mediaId);
        s.pending.push({ id, kind, ...data });
        // 让路由先把 dispatched 状态写库，再开始跑（避免状态被覆盖成 queued）
        schedulePump(100);
      }

      return { state: 'matched', itemId: 0, itemKey: id, ruleId: null };
    },
  };
}
