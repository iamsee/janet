import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getDataDir } from '@/lib/media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const raw = (request.nextUrl.searchParams.get('word') || '').trim();
  const accent = request.nextUrl.searchParams.get('accent') === 'uk' ? 'uk' : 'us';
  if (!raw || raw.length > 160 || !/^[A-Za-z0-9\s',.\-!?]+$/.test(raw)) {
    return NextResponse.json({ error: 'Invalid word/text' }, { status: 400 });
  }

  const normalized = raw.toLowerCase().replace(/\s+/g, ' ');
  const key = crypto.createHash('sha1').update(`${accent}:${normalized}`).digest('hex');
  const cacheDir = path.join(getDataDir(), 'tts-cache', accent);
  const cacheFile = path.join(cacheDir, `${key}.mp3`);

  if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).size > 100) {
    const buf = fs.readFileSync(cacheFile);
    return new NextResponse(buf, {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(buf.length),
        'Cache-Control': 'public, max-age=604800',
      },
    });
  }

  try {
    const typeCode = accent === 'uk' ? '1' : '2';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(
      `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(normalized)}&type=${typeCode}`,
      {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; JanetWeb/1.0)',
        },
      }
    );
    clearTimeout(timer);

    if (!resp.ok) {
      return NextResponse.json({ error: 'TTS upstream unavailable' }, { status: 502 });
    }
    const arr = await resp.arrayBuffer();
    const buf = Buffer.from(arr);
    if (buf.length < 100) {
      return NextResponse.json({ error: 'Empty TTS response' }, { status: 502 });
    }

    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, buf);

    return new NextResponse(buf, {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(buf.length),
        'Cache-Control': 'public, max-age=604800',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'TTS failed' },
      { status: 502 }
    );
  }
}
