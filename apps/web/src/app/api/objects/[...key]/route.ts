import path from 'node:path';
import fs from 'node:fs';
import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/logto';
import { contentTypeFor } from '@/lib/s3';
import {
  readLocalObject,
  verifyLocalObjectSignature,
  normalizeObjectKey,
} from '@/lib/storage/local-driver';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 本地对象读取（STORAGE_DRIVER=local）。
 *
 * - 路径：`/api/objects/<key>`（key 已按段编码）
 * - Range：单段 `bytes=start-end` / `bytes=start-` / `bytes=-suffix`
 * - Content-Type：按扩展名，未知回退 octet-stream
 * - 鉴权：站点 session；配置 `STORAGE_SIGNING_SECRET` 后 `exp`+`sig` 也可作为能力凭证
 * - 目录穿越：`..` / 绝对路径一律 400，规范化后越出 objects 根也 400
 * - 缓存：`private, max-age=3600`
 */

const CACHE_CONTROL = 'private, max-age=3600';

function nodeStreamToWeb(nodeStream: fs.ReadStream, signal?: AbortSignal): ReadableStream<Uint8Array> {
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

function joinKeyParam(raw: string | string[] | undefined): string {
  if (!raw) return '';
  const joined = Array.isArray(raw) ? raw.join('/') : raw;
  // 某些代理会把 %2F 还原后再交给 catch-all；再一次按段解码是安全的
  // （只解码一次，`%252F` 仍会保持字面量，不会二次穿越）。
  return joined
    .split('/')
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .join('/');
}

async function authorize(request: NextRequest, key: string): Promise<NextResponse | null> {
  const expiresAt = request.nextUrl.searchParams.get('exp');
  const sig = request.nextUrl.searchParams.get('sig');
  const signatureOk = verifyLocalObjectSignature(key, expiresAt, sig);
  if (signatureOk) return null;

  const user = await getSessionUser();
  if (!user.isAuthenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return null;
}

function baseHeaders(key: string, contentLength: number, contentType?: string): Record<string, string> {
  const ext = path.posix.extname(key);
  return {
    'Content-Type': contentType || contentTypeFor(ext),
    'Content-Length': String(contentLength),
    'Accept-Ranges': 'bytes',
    'Cache-Control': CACHE_CONTROL,
  };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ key: string | string[] }> }
) {
  const key = joinKeyParam((await context.params).key);
  const normalized = normalizeObjectKey(key);
  if (!normalized) {
    return NextResponse.json({ error: 'invalid object key' }, { status: 400 });
  }

  const denied = await authorize(request, normalized);
  if (denied) {
    denied.headers.set('Cache-Control', 'private, no-store, max-age=0');
    return denied;
  }

  const result = await readLocalObject(normalized, request.headers.get('range'));
  if (result.kind === 'invalid_key') {
    return NextResponse.json({ error: 'invalid object key' }, { status: 400 });
  }
  if (result.kind === 'not_found') {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }
  if (result.kind === 'range_not_satisfiable') {
    return new NextResponse(null, {
      status: 416,
      headers: {
        'Content-Range': `bytes */${result.totalBytes}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': CACHE_CONTROL,
      },
    });
  }

  const headers: Record<string, string> = baseHeaders(normalized, result.contentLength);
  if (result.range) {
    headers['Content-Range'] = `bytes ${result.range.start}-${result.range.end}/${result.totalBytes}`;
  }

  return new NextResponse(nodeStreamToWeb(result.stream, request.signal), {
    status: result.status,
    headers,
  });
}

export async function HEAD(
  request: NextRequest,
  context: { params: Promise<{ key: string | string[] }> }
) {
  const key = joinKeyParam((await context.params).key);
  const normalized = normalizeObjectKey(key);
  if (!normalized) {
    return new NextResponse(null, { status: 400 });
  }

  const denied = await authorize(request, normalized);
  if (denied) {
    return new NextResponse(null, { status: denied.status });
  }

  const result = await readLocalObject(normalized, null);
  if (result.kind === 'invalid_key') return new NextResponse(null, { status: 400 });
  if (result.kind === 'not_found') return new NextResponse(null, { status: 404 });
  if (result.kind === 'range_not_satisfiable') {
    return new NextResponse(null, { status: 416 });
  }

  result.stream.destroy();
  return new NextResponse(null, {
    status: 200,
    headers: baseHeaders(normalized, result.totalBytes),
  });
}
