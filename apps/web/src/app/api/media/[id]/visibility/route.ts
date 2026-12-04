import { NextRequest, NextResponse } from 'next/server';
import { getMediaById, setMediaVisibility } from '@/lib/media';
import { requireSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 公开/取消公开：只有 owner（或管理员）能改 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { visibility?: string };
  const visibility = body.visibility === 'public' ? 'public' : 'private';

  const item = await getMediaById(id);
  if (!item) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (item.ownerId !== auth.user.userId && !isAdminId(auth.user.userId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const ok = await setMediaVisibility(id, item.ownerId || auth.user.userId, visibility);
  if (!ok) return NextResponse.json({ error: 'update failed' }, { status: 400 });
  return NextResponse.json({ ok: true, id, visibility });
}
