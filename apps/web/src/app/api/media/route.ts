import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/logto';
import { buildMediaLibrary, parseVisibilityFilter } from '@/server/services/media-catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const user = await getSessionUser();
  const visibilityFilter = parseVisibilityFilter(request.nextUrl.searchParams.get('visibility'));
  const payload = await buildMediaLibrary(user, visibilityFilter);
  return NextResponse.json(payload);
}
