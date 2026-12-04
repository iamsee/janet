import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 预生成释义音频的**同源**出口。
 *
 * 为什么不让浏览器直连 静态站：
 * 1. 分域部署下公网页面 + 内网域名会触发 Chrome 的 Private Network Access 拦截
 *    （实测 `Permission was denied for this request to access the local address space`）；
 * 2. 跨域音频在不同 WebView 上限制不一致。
 * 这里由 Pod 从集群内 static-web 取（LAN，几毫秒），浏览器只跟本站打交道。
 *
 * 文件按文本哈希命名（内容不可变），因此可以给浏览器缓存一年。
 */
const STATIC_BASE = process.env.STATIC_INTERNAL_URL || '';
const VOICES = new Set(['xiaoxiao', 'xiaoyi', 'yunxi', 'yunyang']);
const HASH_RE = /^[0-9a-f]{16}$/;
const MAX_CACHE = 400;

const memCache = new Map<string, Buffer>();

function remember(key: string, buf: Buffer) {
  if (memCache.size >= MAX_CACHE) {
    const oldest = memCache.keys().next().value;
    if (oldest) memCache.delete(oldest);
  }
  memCache.set(key, buf);
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ voice: string; hash: string }> },
) {
  const { voice, hash } = await context.params;
  if (!VOICES.has(voice) || !HASH_RE.test(hash)) {
    return NextResponse.json({ error: 'bad audio key' }, { status: 400 });
  }
  const key = `${voice}/${hash}`;
  const cached = memCache.get(key);
  if (cached) {
    return new NextResponse(new Uint8Array(cached), {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(cached.length),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Gloss-Audio': 'memory',
      },
    });
  }

  try {
    const resp = await fetch(`${STATIC_BASE}/audio/gloss/${key}.mp3`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) throw new Error(`static ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length < 500) throw new Error('empty audio');
    remember(key, buf);
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(buf.length),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Gloss-Audio': 'upstream',
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'audio unavailable' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
