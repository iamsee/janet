import fs from 'node:fs';
import { NextRequest, NextResponse } from 'next/server';
import { ensurePlayableMp4, getMediaForViewer, nodeStreamToWeb, type MediaItem } from '@/lib/media';
import { getSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';
import { presignGetUrl, s3Head } from '@/lib/s3';
import { getRenditionRow, isSourceSmall, renditionView } from '@/lib/rendition';

const NO_STORE = 'private, no-store, max-age=0';
/** presigned URL 有效期：2 小时足够看完一集，也限制 URL 外泄窗口 */
const PRESIGN_TTL_SEC = 7200;
/** 源文件直出时的浏览器缓存时长 */
const LOCAL_STREAM_CACHE_SEC = 3600;

function notFound() {
  return NextResponse.json({ error: 'Video not found' }, { status: 404 });
}

function redirectTo(key: string, url: string) {
  const res = NextResponse.redirect(url, 302);
  res.headers.set('Cache-Control', NO_STORE);
  return res;
}

/** ?q= 画质开关：original 仅管理员生效；480p 与缺省等价（公网只给 480p） */
function readQuality(request: NextRequest): 'original' | '480p' | null {
  const raw = (request.nextUrl.searchParams.get('q') || '').trim().toLowerCase();
  if (raw === 'original' || raw === 'orig' || raw === 'source') return 'original';
  if (raw === '480p' || raw === '480') return '480p';
  return null;
}

function contentTypeFor(filePath: string): string {
  if (filePath.endsWith('.mkv')) return 'video/x-matroska';
  if (filePath.endsWith('.webm')) return 'video/webm';
  return 'video/mp4';
}

/**
 * 源文件直出：S3 对象 302 到 MinIO presigned URL（Range 由 MinIO 处理），
 * 本地资产走 Node 流 + Range。
 *
 * 只在这三种情况下调用：源本身 ≤480p（不需要转码）、管理员显式 ?q=original、
 * 非视频资源（音频/文档）与没有 S3 源的本地资产（无法提交转码）。
 */
async function serveSource(item: MediaItem, request: NextRequest) {
  const hasLocalFile = Boolean(item.absolutePath && fs.existsSync(item.absolutePath));

  if (item.s3Key && !item.needsRemux) {
    const head = await s3Head(item.s3Key);
    if (head) {
      return redirectTo(item.s3Key, await presignGetUrl(item.s3Key, PRESIGN_TTL_SEC));
    }
    if (!hasLocalFile) return notFound();
  }

  if (item.needsRemux && item.s3Key && !hasLocalFile) {
    // 本地没有源文件（纯 S3 资产）：先按原格式播，浏览器不支持时前端会提示
    return redirectTo(item.s3Key, await presignGetUrl(item.s3Key, PRESIGN_TTL_SEC));
  }

  if (!hasLocalFile) return notFound();

  const playablePath = await ensurePlayableMp4(item);
  const stat = fs.statSync(playablePath);
  const total = stat.size;
  const contentType = contentTypeFor(playablePath);

  const rangeHeader = request.headers.get('range');
  if (rangeHeader) {
    const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
    if (!match) {
      return new NextResponse(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
      return new NextResponse(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }

    const chunkSize = end - start + 1;
    const stream = fs.createReadStream(playablePath, { start, end });
    return new NextResponse(nodeStreamToWeb(stream, request.signal), {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(chunkSize),
        'Content-Type': contentType,
        'Cache-Control': `private, max-age=${LOCAL_STREAM_CACHE_SEC}`,
      },
    });
  }

  const stream = fs.createReadStream(playablePath);
  return new NextResponse(nodeStreamToWeb(stream, request.signal), {
    status: 200,
    headers: {
      'Accept-Ranges': 'bytes',
      'Content-Length': String(total),
      'Content-Type': contentType,
      'Cache-Control': `private, max-age=${LOCAL_STREAM_CACHE_SEC}`,
    },
  });
}

/**
 * 视频流（公网只给 480p）。
 *
 * 策略（硬约束）：
 * 1. 源本身 ≤480p（宽或高 ≤480）→ 直接给源，不需要转码。
 * 2. 否则只有 `media_renditions.status='done' AND s3_key` 才 302 到 480p。
 * 3. 未就绪 → **绝不回落原片**，返回 409 + JSON（播放页据此进入「正在准备 480p」等待态）。
 * 4. `q=original` 仅管理员生效；非管理员忽略该参数并走 480p 规则（不 403，避免前端崩）。
 * 5. `?v=` 只是浏览器缓存破坏参数，与 q 共存。
 */
export async function respondWithMediaStream(id: string, request: NextRequest): Promise<NextResponse> {
  const user = await getSessionUser();
  const admin = isAdminId(user.userId);
  const item = await getMediaForViewer(id, { userId: user.userId, admin });
  if (!item) return notFound();

  const quality = readQuality(request);
  // 原画：管理员始终可以；资源所有者对自己的资源也可以（录屏成片需要真 1080p）
  const wantOriginal = quality === 'original' && (admin || item.ownerId === user.userId);

  // 非视频资源（音频等）、管理员显式原画、没有 S3 源的本地视频：直接给源
  if (item.kind !== 'video' || wantOriginal || !item.s3Key) {
    return serveSource(item, request);
  }

  // 源本身已经 ≤480p：不需要转码
  if (isSourceSmall({ width: item.width ?? null, height: item.height ?? null })) {
    return serveSource(item, request);
  }

  let row = null;
  try {
    row = await getRenditionRow(id);
  } catch (err) {
    console.error('[stream] 读取 480p 状态失败', err instanceof Error ? err.message : err);
  }

  if (row?.status === 'done' && row.s3Key) {
    return redirectTo(row.s3Key, await presignGetUrl(row.s3Key, PRESIGN_TTL_SEC));
  }

  // 未就绪：不回落原片，交给播放页排队并显示进度
  return NextResponse.json(
    {
      error: 'rendition_pending',
      ...renditionView(row),
    },
    { status: 409, headers: { 'Cache-Control': NO_STORE } }
  );
}
