import { NextRequest, NextResponse } from 'next/server';
import { recordLearnEvents } from '@/lib/learn';
import { requireSessionUser } from '@/lib/logto';
import type { LearnCollectPayload } from '@/lib/learn-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 学习事件批量上报。
 * 客户端每 30 秒 / 20 条 flush 一次；pagehide 走 sendBeacon。
 * 服务端只做入库 + 重算，不信任客户端汇总值。
 */
export async function POST(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  let body: LearnCollectPayload;
  try {
    body = (await request.json()) as LearnCollectPayload;
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 });
  }

  if (!body || typeof body.sessionId !== 'string' || !Array.isArray(body.events)) {
    return NextResponse.json({ error: 'invalid payload' }, { status: 400 });
  }
  if (body.events.length > 50) {
    return NextResponse.json({ error: 'too many events (max 50)' }, { status: 413 });
  }

  const { accepted, sessionId } = await recordLearnEvents(auth.user.userId, body);
  return NextResponse.json({ ok: true, accepted, sessionId, serverTime: Date.now() });
}
