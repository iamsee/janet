import { NextRequest, NextResponse } from 'next/server';
import { organizeLooseFiles } from '@/lib/library';
import { getLibraryRoot, invalidateCatalogCache, rebuildSystemCatalog } from '@/lib/media';
import { requireAdmin } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET: 预览根目录下散落文件将按规范归入何处 */
export async function GET() {
  const root = await getLibraryRoot();
  if (!root.exists) {
    return NextResponse.json({ root, loose: [], count: 0, note: '根目录不存在或未挂载' });
  }
  const { moved } = organizeLooseFiles(root.resolvedPath, true);
  return NextResponse.json({
    root,
    count: moved.length,
    loose: moved.map((m) => ({
      filename: m.from.split('/').pop(),
      from: m.from,
      to: m.to,
    })),
  });
}

/** POST: 真正执行归档整理 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as { apply?: boolean };
  const root = await getLibraryRoot();
  if (!root.exists) {
    return NextResponse.json({ error: '根目录不存在或未挂载' }, { status: 400 });
  }

  if (!body.apply) {
    const preview = organizeLooseFiles(root.resolvedPath, true);
    return NextResponse.json({ ok: true, preview: true, count: preview.moved.length });
  }

  const result = organizeLooseFiles(root.resolvedPath, false);
  invalidateCatalogCache();
  await rebuildSystemCatalog(true);

  return NextResponse.json({
    ok: true,
    moved: result.count,
    items: result.moved.map((m) => ({
      filename: m.from.split('/').pop(),
      to: m.to,
    })),
  });
}
