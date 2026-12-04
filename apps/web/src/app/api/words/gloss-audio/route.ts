import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 预生成释义音频清单（同源代理）。
 *
 * 为什么不让浏览器直接拉 静态站：跨域 + 公网多一跳；
 * 这里由 Pod 从集群内的 static-web 取（LAN，~毫秒），再交给浏览器缓存，
 * 顺带把「离线也能用」的解析结果留在内存里。
 *
 * 清单结构：
 *   { version, default, voices:[{id,label,file}], words:{word:[gloss, hash, mask]} }
 * mask 是音色位图，客户端按需挑「首选音色 → 默认音色 → 任一可用音色」。
 */
const STATIC_BASE = process.env.STATIC_INTERNAL_URL || '';
const MANIFEST_PATH = '/audio/gloss/manifest.json';
const TTL_MS = 5 * 60 * 1000;

let cached: { text: string; at: number } | null = null;

/**
 * 注意：Next 会剥掉手动设置的 Content-Encoding（实测 gzip 头被丢弃、body 仍是压缩字节），
 * 所以这里只做「原样透传」。真正的 gzip 由静态站 nginx 负责（客户端优先直连静态站），
 * 本路由只在静态站不可达（PNA/跨域/断网）时兜底。
 */
function respond(text: string, source: string) {
  return new NextResponse(text, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=600',
      'X-Gloss-Manifest': source,
    },
  });
}

export async function GET() {
  const now = Date.now();
  if (cached && now - cached.at < TTL_MS) {
    return respond(cached.text, 'memory');
  }

  try {
    const resp = await fetch(`${STATIC_BASE}${MANIFEST_PATH}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok) throw new Error(`static ${resp.status}`);
    const text = await resp.text();
    cached = { text, at: now };
    return respond(text, 'upstream');
  } catch (e) {
    // 清单拿不到不算错误：客户端会自动回落「实时 Edge TTS」
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'manifest unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
