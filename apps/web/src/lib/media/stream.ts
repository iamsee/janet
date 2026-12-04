import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { s3DownloadToFile } from '../s3';
import { getDataDir, getFfmpegPath } from './paths';
import type { MediaItem } from './catalog';

const execFileAsync = promisify(execFile);

/** remux 产物小于 1KB 视为上次失败留下的空文件 */
const MIN_VALID_MP4_BYTES = 1024;
const REMUX_TIMEOUT_MS = 120_000;

/** 纯 S3 资产落到本地缓存（给 ffmpeg / PDF 解析 / OCR 用），返回本地路径 */
export async function ensureLocalFilePath(item: MediaItem): Promise<string | null> {
  if (item.absolutePath && fs.existsSync(item.absolutePath)) return item.absolutePath;
  if (!item.s3Key) return null;
  const dir = path.join(getDataDir(), 's3-cache');
  fs.mkdirSync(dir, { recursive: true });
  const local = path.join(dir, `${item.id}.${item.ext || 'bin'}`);
  if (!fs.existsSync(local)) {
    try {
      await s3DownloadToFile(item.s3Key, local);
    } catch {
      return null;
    }
  }
  return local;
}

const inFlightRemux = new Map<string, Promise<string>>();

/**
 * Ensures an MKV file is remuxed (zero-transcode `-c copy -movflags +faststart`)
 * into a browser/iPad Safari compatible MP4 cache file.
 */
export async function ensurePlayableMp4(item: MediaItem): Promise<string> {
  if (!item.needsRemux) {
    return item.absolutePath;
  }

  const cacheDir = path.join(getDataDir(), 'remux-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  const targetMp4 = path.join(cacheDir, `${item.id}.mp4`);

  if (fs.existsSync(targetMp4) && fs.statSync(targetMp4).size > MIN_VALID_MP4_BYTES) {
    return targetMp4;
  }

  const existingJob = inFlightRemux.get(item.id);
  if (existingJob) return existingJob;

  const ffmpeg = getFfmpegPath();
  if (!fs.existsSync(ffmpeg)) {
    return item.absolutePath;
  }

  const job = (async () => {
    const tmpMp4 = path.join(cacheDir, `${item.id}.${Date.now()}.tmp.mp4`);
    try {
      await execFileAsync(
        ffmpeg,
        [
          '-v',
          'error',
          '-y',
          '-i',
          item.absolutePath,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          tmpMp4,
        ],
        { timeout: REMUX_TIMEOUT_MS }
      );
      fs.renameSync(tmpMp4, targetMp4);
      return targetMp4;
    } catch (err) {
      if (fs.existsSync(tmpMp4)) fs.unlinkSync(tmpMp4);
      console.error('[media] remux failed, falling back to raw file:', err);
      return item.absolutePath;
    } finally {
      inFlightRemux.delete(item.id);
    }
  })();

  inFlightRemux.set(item.id, job);
  return job;
}

/** Node 可读流 → Web ReadableStream（Range 请求与整段下发共用） */
export function nodeStreamToWeb(
  nodeStream: fs.ReadStream,
  signal?: AbortSignal
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const onData = (chunk: string | Buffer) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      };
      const onEnd = () => {
        try {
          controller.close();
        } catch {
          // ignore already closed
        }
      };
      const onError = (err: Error) => {
        try {
          controller.error(err);
        } catch {
          // ignore
        }
      };
      nodeStream.on('data', onData);
      nodeStream.on('end', onEnd);
      nodeStream.on('error', onError);
      signal?.addEventListener('abort', () => {
        nodeStream.destroy();
      });
    },
    cancel() {
      nodeStream.destroy();
    },
  });
}
