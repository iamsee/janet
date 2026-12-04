import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/roles';
import {
  getBrowseRoots,
  isAllowedHostOrContainerPath,
  listBrowseDirectories,
  testPathReachability,
} from '@/lib/media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const dir = (request.nextUrl.searchParams.get('path') || '').trim();
  const roots = getBrowseRoots();

  if (!dir) {
    return NextResponse.json({
      path: '',
      roots,
      breadcrumbs: [],
      parentPath: null,
      test: null,
      directories: [],
    });
  }

  try {
    const test = testPathReachability(dir);
    const directories = test.exists && test.isDirectory ? listBrowseDirectories(dir) : [];

    // Compute parent path
    const parent = path.posix.dirname(dir);
    const parentPath = parent !== dir && isAllowedHostOrContainerPath(parent) ? parent : null;

    // Compute breadcrumbs
    const parts = dir.split('/').filter(Boolean);
    const breadcrumbs: Array<{ name: string; path: string }> = [];
    let cur = '';
    for (const part of parts) {
      cur += '/' + part;
      breadcrumbs.push({ name: part, path: cur });
    }

    return NextResponse.json({
      path: dir,
      roots,
      breadcrumbs,
      parentPath,
      test,
      directories,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Browse failed' },
      { status: 400 }
    );
  }
}
