import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser, requireSessionUser } from '@/lib/logto';
import { getMediaForViewer } from '@/lib/media';
import { isAdminId } from '@/lib/roles';
import type { SubtitleUpsertInput } from '@/server/services/media-subtitles';
import { getMediaSubtitles, upsertMediaSubtitles } from '@/server/services/media-subtitles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const user = await getSessionUser();
  const payload = await getMediaSubtitles(id, {
    userId: user.userId,
    admin: isAdminId(user.userId),
  });
  if (!payload) return NextResponse.json({ error: 'Media not found' }, { status: 404 });
  return NextResponse.json(payload);
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const user = await getSessionUser();
  const item = await getMediaForViewer(id, { userId: user.userId, admin: isAdminId(user.userId) });
  if (!item) return NextResponse.json({ error: 'Media not found' }, { status: 404 });

  const body = (await request.json()) as SubtitleUpsertInput;
  const result = await upsertMediaSubtitles(
    id,
    { userId: auth.user.userId, admin: isAdminId(auth.user.userId) },
    item,
    body
  );
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({
    ok: true,
    total: result.total,
    cues: result.cues,
    filename: result.filename,
  });
}
