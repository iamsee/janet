import { NextResponse } from 'next/server';
import { getCounts, touchClient } from '@/lib/presence';
import { getSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 在线人数短轮询（公网默认通道）。
 * 客户端每 ~12s 调一次；服务端用 lastSeen 30s 内视为在线。
 *
 * 身份：从 Logto 会话里取 name/avatar（不返回邮箱）；未登录只显示「访客」。
 * 返回的 users 最多 12 个，用于点击/悬停展开「谁在线」。
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const clientId = (url.searchParams.get('cid') || '').slice(0, 64);
  const mediaId = (url.searchParams.get('mid') || '').slice(0, 128) || null;
  if (!clientId) return NextResponse.json({ error: 'missing cid' }, { status: 400 });

  const user = await getSessionUser().catch(() => null);
  touchClient(clientId, mediaId, {
    userId: user?.userId ?? null,
    name: user?.name ?? user?.username ?? null,
    avatar: user?.avatar ?? null,
  });

  const counts = getCounts(mediaId);
  return NextResponse.json(
    {
      type: 'presence',
      total: counts.total,
      media: counts.media,
      users: counts.users,
      at: Date.now(),
    },
    { headers: { 'cache-control': 'no-store' } }
  );
}
