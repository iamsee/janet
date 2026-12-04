import { NextRequest, NextResponse } from 'next/server';
import { getMediaForViewer } from '@/lib/media';
import { getSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';
import { getPageWords } from '@/lib/pdf-words';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/docs/<id>/words?page=1
 *
 * 返回该页的**设备无关词框几何**（单位 = pdf.js scale=1 的 viewport 坐标）：
 *   { width, height, words: [{ t, x, y, w, h }] }
 *
 * 客户端用它做高亮与点击命中，不再依赖浏览器文本层（文本层用系统字体排版，
 * 不同手机算出来的词宽不同 → 高亮横移 / 点击命中错词）。
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const pageNum = Math.max(1, Number(req.nextUrl.searchParams.get('page') || '1'));

  const user = await getSessionUser();
  const item = await getMediaForViewer(id, { userId: user.userId, admin: isAdminId(user.userId) });
  if (!item) {
    return NextResponse.json({ error: 'Document not found' }, { status: 404 });
  }
  if (!/\.pdf$/i.test(item.absolutePath)) {
    return NextResponse.json({ error: 'Not a PDF' }, { status: 400 });
  }

  const page = await getPageWords(item.absolutePath, pageNum);
  if (!page) {
    return NextResponse.json({ error: 'Page out of range' }, { status: 404 });
  }

  return NextResponse.json(
    { page: pageNum, width: page.width, height: page.height, words: page.words },
    { headers: { 'Cache-Control': 'private, max-age=86400' } }
  );
}
