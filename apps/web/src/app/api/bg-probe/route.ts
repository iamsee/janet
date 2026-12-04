import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 播放器「切后台/回前台」探针：App 内拿不到 WebView console，前端用 keepalive GET
 * 打一个空端点，确认页面仍然活着。这里不记录任何参数，避免日志噪音与隐私泄漏。
 */
export async function GET() {
  return NextResponse.json({ ok: true });
}
