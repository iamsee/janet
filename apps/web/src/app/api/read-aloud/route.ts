import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getDataDir } from '@/lib/media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 朗读代理（方案 A，不设兜底）：
 *  - 英文（单词/句子）→ 本地 Xinference Kokoro-82M（低延迟，单词首选）
 *  - 中文 / 中英混说 → polly-edge-tts（Edge 在线，按语种切段拼接；更自然、中文 CER 1.1%）
 *
 * 为什么不做兜底：显存有限，CosyVoice/Ming 与 Kokoro 抢卡；中文/混说用 Edge，
 * 本地只保留 Kokoro（单词）与 Qwen3-ASR。失败就返回 502，由调用方决定重试。
 */

const XINF_URL = process.env.XINFERENCE_URL || '';
const XINF_MODEL = process.env.XINFERENCE_TTS_MODEL || 'kokoro-en';
const XINF_USER = process.env.XINFERENCE_ADMIN_USER || '';
const XINF_PASS = process.env.XINFERENCE_ADMIN_PASSWORD || '';
const EDGE_URL = process.env.EDGE_TTS_URL || '';

/** 允许的 Kokoro 英文音色 */
const VOICES = new Set([
  'af_heart',
  'af_bella',
  'af_nicole',
  'af_sarah',
  'am_michael',
  'am_adam',
  'bf_emma',
  'bm_george',
]);

let tokenCache: { token: string; at: number } | null = null;

async function getToken(force = false): Promise<string> {
  if (!force && tokenCache && Date.now() - tokenCache.at < 20 * 60 * 1000) return tokenCache.token;
  const resp = await fetch(`${XINF_URL}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: XINF_USER, password: XINF_PASS }),
  });
  if (!resp.ok) throw new Error(`xinference auth failed: ${resp.status}`);
  const data = (await resp.json()) as { access_token?: string };
  if (!data.access_token) throw new Error('xinference auth: no token');
  tokenCache = { token: data.access_token, at: Date.now() };
  return data.access_token;
}

async function synthKokoro(text: string, voice: string, speed: number, fmt: 'wav' | 'mp3' = 'wav') {
  const call = async (force: boolean) => {
    const token = await getToken(force);
    return fetch(`${XINF_URL}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: XINF_MODEL,
        voice,
        input: text,
        response_format: fmt,
        speed,
      }),
    });
  };
  let resp = await call(false);
  if (resp.status === 401) resp = await call(true);
  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`kokoro ${resp.status}: ${detail.slice(0, 160)}`);
  }
  return Buffer.from(await resp.arrayBuffer());
}

/** 中文释义可选音色（与 polly-edge-tts 的白名单保持一致） */
const ZH_VOICES = new Set([
  'zh-CN-XiaoxiaoNeural',
  'zh-CN-XiaoyiNeural',
  'zh-CN-YunxiNeural',
  'zh-CN-YunyangNeural',
]);

async function synthEdge(text: string, speed: number, zhVoice?: string) {
  const resp = await fetch(`${EDGE_URL}/speak`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, speed, ...(zhVoice ? { voice: zhVoice } : {}) }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`edge ${resp.status}: ${detail.slice(0, 160)}`);
  }
  return Buffer.from(await resp.arrayBuffer());
}

export async function POST(request: NextRequest) {
  let body: { text?: string; voice?: string; speed?: number; lang?: 'zh' | 'en' | 'auto' };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const text = (body.text || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 600) {
    return NextResponse.json({ error: 'text must be 1..600 chars' }, { status: 400 });
  }

  const hasCJK = /[\u3400-\u9fff]/.test(text);
  const isZh = body.lang === 'zh' || (body.lang !== 'en' && hasCJK);
  const speed = Math.min(1.5, Math.max(0.6, Number(body.speed) || 1));

  const provider = isZh ? 'edge' : 'kokoro';
  const requested = body.voice || '';
  const zhVoice = isZh && ZH_VOICES.has(requested) ? requested : '';
  const voice = isZh ? zhVoice || 'multi' : VOICES.has(requested) ? requested : 'af_heart';
  // 单词音频默认 mp3（体积约为 wav 的 1/8，公网/弱网下复读更稳）；可用 ?fmt=wav 回退
  const wantFmt = new URL(request.url).searchParams.get('fmt');
  const fmt: 'wav' | 'mp3' = isZh ? 'mp3' : wantFmt === 'wav' ? 'wav' : 'mp3';
  const mime = fmt === 'mp3' ? 'audio/mpeg' : 'audio/wav';

  const cacheKey = crypto
    .createHash('sha1')
    .update(`${provider}|${XINF_MODEL}|${voice}|${speed}|${fmt}|${text}`)
    .digest('hex');
  const cacheDir = path.join(getDataDir(), 'tts-cache', 'read');
  const cached = path.join(cacheDir, `${cacheKey}.${fmt}`);
  if (fs.existsSync(cached) && fs.statSync(cached).size > 500) {
    const buf = fs.readFileSync(cached);
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': mime,
        'Content-Length': String(buf.length),
        'Cache-Control': 'public, max-age=2592000',
        'X-TTS-Cache': 'hit',
        'X-TTS-Provider': provider,
      },
    });
  }

  let buf: Buffer;
  try {
    buf = isZh ? await synthEdge(text, speed, zhVoice || undefined) : await synthKokoro(text, voice, speed, fmt);
  } catch (e) {
    console.warn('[tts] failed', provider, e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: `tts unavailable (${provider})`, detail: e instanceof Error ? e.message : String(e) },
      { status: 502 },
    );
  }
  if (!buf || buf.length < 500) {
    return NextResponse.json({ error: `tts empty audio (${provider})` }, { status: 502 });
  }

  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, `${cacheKey}.${fmt}`), buf);
  } catch {
    /* 缓存失败不影响返回 */
  }

  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': mime,
      'Content-Length': String(buf.length),
      'Cache-Control': 'public, max-age=2592000',
      'X-TTS-Cache': 'miss',
      'X-TTS-Provider': provider,
    },
  });
}
