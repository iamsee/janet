import { NextRequest, NextResponse } from 'next/server';
import { getOrExtractDocument } from '@/lib/doc-extractor';
import { requireSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';
import { getMediaForViewer } from '@/lib/media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const item = await getMediaForViewer(id, { userId: auth.user.userId, admin: isAdminId(auth.user.userId) });
  if (!item) {
    return NextResponse.json({ error: 'Document not found' }, { status: 404 });
  }
  // 重新提取会覆盖缓存并消耗 OCR/解析资源，属于对资源的写操作
  if (item.ownerId !== auth.user.userId && !isAdminId(auth.user.userId)) {
    return NextResponse.json({ error: '只有资源所有者可以重新提取' }, { status: 403 });
  }

  const doc = await getOrExtractDocument(item.id, item.absolutePath, item.title, { force: true });
  return NextResponse.json({ ok: true, doc });
}
