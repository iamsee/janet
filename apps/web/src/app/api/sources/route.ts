import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getLibraryRoot, invalidateCatalogCache, isAllowedHostOrContainerPath, resolveHostPath } from '@/lib/media';
import { describeConvention, ensureLibrarySkeleton, organizeLooseFiles } from '@/lib/library';
import { requireAdmin } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const root = await getLibraryRoot();
  return NextResponse.json({
    root,
    convention: describeConvention(),
    looseCount: root.exists ? organizeLooseFiles(root.resolvedPath, true).count : 0,
  });
}

export async function PATCH(request: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as {
    path?: string;
    rebuildSkeleton?: boolean;
  };

  const root = await getLibraryRoot();

  // 仅重建目录骨架
  if (body.rebuildSkeleton) {
    const created = root.exists ? ensureLibrarySkeleton(root.resolvedPath) : [];
    invalidateCatalogCache();
    return NextResponse.json({
      ok: true,
      created,
      root,
      convention: describeConvention(),
    });
  }

  const nextPath = (body.path || '').trim();
  if (!nextPath) {
    return NextResponse.json({ error: '请提供库根目录路径' }, { status: 400 });
  }
  if (!isAllowedHostOrContainerPath(nextPath)) {
    return NextResponse.json(
      { error: '根目录必须位于 LIBRARY_ROOT、EXTRA_ROOTS 或 /data 之下' },
      { status: 400 }
    );
  }

  const resolved = resolveHostPath(nextPath);
  try {
    fs.mkdirSync(resolved, { recursive: true });
  } catch {
    return NextResponse.json({ error: `无法创建或访问目录：${nextPath}` }, { status: 400 });
  }

  const created = ensureLibrarySkeleton(resolved);

  const { query } = await import('@/lib/db');
  await query('UPDATE resource_sources SET path = $2, name = $3, enabled = TRUE WHERE id = $1', [
    root.id,
    nextPath,
    path.posix.basename(nextPath) || '学习资源库',
  ]);

  invalidateCatalogCache();
  const updated = await getLibraryRoot();
  return NextResponse.json({
    ok: true,
    created,
    root: updated,
    convention: describeConvention(),
  });
}

export async function POST() {
  return NextResponse.json(
    { error: '全库只允许一个根目录：请使用 PATCH 修改根目录路径，或直接在上传/抓取时选择规范子目录。' },
    { status: 400 }
  );
}

export async function DELETE() {
  return NextResponse.json(
    { error: '学习资源库根目录不可删除；如需换盘，请用 PATCH 修改为新的根目录。' },
    { status: 400 }
  );
}
