import { subscribe, updateSubscriber } from '@/lib/presence';
import { getSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 单条流的生存期：到点由服务端主动结束，客户端立刻续连。
 *  这样做比「无限流」更能扛进程重建、NAT 超时与移动网络切换；
 *  因为帧里带的是「当前快照」，续连不需要回放历史事件。 */
const STREAM_TTL_MS = 120_000;

/**
 * 在线状态流：NDJSON 长连接（不是 SSE，不用 EventSource），也是页面唯一的主通道。
 *
 * 客户端：
 *   fetch('/api/presence/stream?cid=...&mid=...')
 *   → res.body.getReader() → 按行 JSON.parse
 *
 * 帧格式：
 *   { type:'hello', pad }                                  首帧，触发反代立即 flush
 *   { type:'presence', seq, total, media, at, rev, users? } 名单仅在 rev 变化时下发
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const clientId = (url.searchParams.get('cid') || '').slice(0, 64);
  const mediaId = (url.searchParams.get('mid') || '').slice(0, 128) || null;
  if (!clientId) {
    return new Response('missing cid', { status: 400 });
  }

  // 身份解析不阻塞首帧：先以匿名身份订阅，拿到会话后再补一条广播。
  const hasSession = Boolean(request.headers.get('cookie'));

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let closed = false;
  let ttl: ReturnType<typeof setTimeout> | null = null;
  /** 心跳：防止 NAT/反代把空闲连接回收（也让隧道连接更少、更稳） */
  let beat: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const closeOnce = () => {
        if (closed) return;
        closed = true;
        if (ttl) {
          clearTimeout(ttl);
          ttl = null;
        }
        if (beat) {
          clearInterval(beat);
          beat = null;
        }
        try {
          unsubscribe?.();
        } catch {
          /* ignore */
        }
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      };

      // 部分反代/压缩层会攒够一定字节才下发；先补一条 1KB 的 hello 行触发立即 flush。
      try {
        controller.enqueue(
          encoder.encode(`${JSON.stringify({ type: 'hello', pad: ' '.repeat(1024), ttl: STREAM_TTL_MS })}\n`)
        );
      } catch {
        /* ignore */
      }

      unsubscribe = subscribe({
        id: clientId,
        mediaId,
        identity: {},
        write: (chunk) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closeOnce();
          }
        },
      });

      if (hasSession) {
        void getSessionUser()
          .then((user) => {
            if (!user || closed) return;
            updateSubscriber(clientId, {
              identity: {
                userId: user.userId ?? null,
                name: user.name ?? user.username ?? null,
                avatar: user.avatar ?? null,
              },
            });
          })
          .catch(() => {
            /* 匿名即可 */
          });
      }

      beat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode('{"type":"ping"}\n'));
        } catch {
          closeOnce();
        }
      }, 25_000);
      ttl = setTimeout(closeOnce, STREAM_TTL_MS);
      if (typeof ttl === 'object' && ttl && 'unref' in ttl) {
        (ttl as unknown as { unref: () => void }).unref();
      }

      request.signal.addEventListener('abort', closeOnce);
    },
    cancel() {
      closed = true;
      if (ttl) {
        clearTimeout(ttl);
        ttl = null;
      }
      if (beat) {
        clearInterval(beat);
        beat = null;
      }
      try {
        unsubscribe?.();
      } catch {
        /* ignore */
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    },
  });
}
