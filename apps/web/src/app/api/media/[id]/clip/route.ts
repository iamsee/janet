import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { NextRequest, NextResponse } from 'next/server';
import { ensurePlayableMp4, getDataDir, getMediaForViewer } from '@/lib/media';
import { getSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';
import { s3DownloadToFile } from '@/lib/s3';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const execFileP = promisify(execFile);

/**
 * 句子音频片段：给跟读模式的「句内拖动」用。
 *
 * 为什么需要它：HTML5 <video> 的 currentTime 是异步 seek，连续跳转时浏览器会合并请求、
 * seek 期间还会静音，做不到「拖到哪就听到哪」。所以这里由服务端把当前句切出来，
 * 前端用 WebAudio 实时拖动播放（AudioBufferSourceNode 可以精确控制 offset）。
 *
 * GET /api/media/:id/clip?start=12345&end=23456
 * - start/end 单位 ms，服务端会向两侧各留 300ms 余量
 * - 输出 16kHz 单声道 mp3（体积小、decodeAudioData 通用）
 * - 结果按 (id,start,end) 缓存在 <DATA_DIR>/clips 下
 */
function ffmpegPath() {
  return process.env.FFMPEG_PATH || path.join(getDataDir(), 'bin/ffmpeg');
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const url = new URL(request.url);
  const startMs = Math.max(0, Number(url.searchParams.get('start') || 0));
  const endMs = Math.max(startMs + 250, Number(url.searchParams.get('end') || startMs + 8000));

  const user = await getSessionUser();
  const item = await getMediaForViewer(id, { userId: user.userId, admin: isAdminId(user.userId) });
  if (!item) {
    return NextResponse.json({ error: 'media not found' }, { status: 404 });
  }

  // 纯 S3 资产：先把原文件拉到本地缓存，ffmpeg 才能切片
  if (!item.absolutePath || !fs.existsSync(item.absolutePath)) {
    if (!item.s3Key) return NextResponse.json({ error: 'media not found' }, { status: 404 });
    const cacheDir = path.join(getDataDir(), 's3-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const local = path.join(cacheDir, `${item.id}.${item.ext || 'mp4'}`);
    if (!fs.existsSync(local)) {
      try {
        await s3DownloadToFile(item.s3Key, local);
      } catch {
        return NextResponse.json({ error: 'media not found' }, { status: 404 });
      }
    }
    item.absolutePath = local;
  }

  // 两侧各留 300ms，拖动到句子边界时也能听到上下文
  const padMs = 300;
  const from = Math.max(0, startMs - padMs);
  const to = endMs + padMs;
  const durationSec = Math.max(0.2, (to - from) / 1000);

  const src = await ensurePlayableMp4(item);
  const cacheDir = path.join(getDataDir(), 'clips');
  fs.mkdirSync(cacheDir, { recursive: true });
  const stat = fs.statSync(src);
  const key = crypto
    .createHash('sha1')
    .update(`${id}|${stat.size}|${Math.round(stat.mtimeMs)}|${from}|${to}`)
    .digest('hex');
  const out = path.join(cacheDir, `${key}.mp3`);

  if (!fs.existsSync(out)) {
    const ffmpeg = ffmpegPath();
    if (!fs.existsSync(ffmpeg)) {
      return NextResponse.json({ error: 'ffmpeg missing' }, { status: 500 });
    }
    await execFileP(ffmpeg, [
      '-v', 'error', '-y',
      '-ss', (from / 1000).toFixed(3),
      '-t', durationSec.toFixed(3),
      '-i', src,
      '-vn', '-ac', '1', '-ar', '16000', '-b:a', '64k',
      out,
    ], { timeout: 60_000 });
    if (!fs.existsSync(out)) {
      return NextResponse.json({ error: 'extract failed' }, { status: 500 });
    }
  }

  const data = fs.readFileSync(out);
  return new NextResponse(new Uint8Array(data), {
    status: 200,
    headers: {
      'content-type': 'audio/mpeg',
      'content-length': String(data.length),
      'cache-control': 'public, max-age=3600, immutable',
      'x-clip-from-ms': String(Math.round(from)),
      'x-clip-duration-ms': String(Math.round(durationSec * 1000)),
    },
  });
}
