import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { getSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';
import { getMediaCatalog } from '@/lib/media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const user = await getSessionUser();
  if (!user.userId) {
    return NextResponse.json({ authenticated: false, notes: [] });
  }

  const mediaId = (request.nextUrl.searchParams.get('mediaId') || '').trim();
  const filter = (request.nextUrl.searchParams.get('filter') || 'all').trim(); // all | marked | noted

  const conds = ['user_id = $1'];
  const params: unknown[] = [user.userId];
  if (mediaId) {
    params.push(mediaId);
    conds.push(`media_id = $${params.length}`);
  }
  if (filter === 'marked') {
    conds.push('is_marked = TRUE');
  } else if (filter === 'noted') {
    conds.push("(note_text IS NOT NULL AND note_text <> '')");
  } else {
    conds.push("(is_marked = TRUE OR (note_text IS NOT NULL AND note_text <> ''))");
  }

  const [rows, catalog] = await Promise.all([
    query<{
      id: number;
      media_id: string;
      cue_index: number;
      start_ms: number;
      end_ms: number;
      primary_text: string;
      secondary_text: string | null;
      is_marked: boolean;
      note_text: string | null;
      updated_at: string;
    }>(
      `SELECT id, media_id, cue_index, start_ms, end_ms, primary_text, secondary_text, is_marked, note_text, updated_at
       FROM subtitle_marks
       WHERE ${conds.join(' AND ')}
       ORDER BY updated_at DESC`,
      params
    ),
    getMediaCatalog(false, { userId: user.userId, admin: isAdminId(user.userId) }),
  ]);

  const mediaTitleMap = new Map(catalog.map((m) => [m.id, m.title]));

  return NextResponse.json({
    authenticated: true,
    notes: rows.map((r) => ({
      id: r.id,
      mediaId: r.media_id,
      mediaTitle: mediaTitleMap.get(r.media_id) || r.media_id,
      cueIndex: r.cue_index,
      startMs: r.start_ms,
      endMs: r.end_ms,
      primaryText: r.primary_text,
      secondaryText: r.secondary_text || '',
      isMarked: r.is_marked,
      noteText: r.note_text,
      updatedAt: r.updated_at,
    })),
  });
}

/**
 * 删除一条收藏/笔记。
 * 传 id 直接删；或传 mediaId + cueIndex（播放页没有 id 时用）。
 * 语义：整条 mark 记录 delete（不是把 is_marked 置 false），因为笔记可能同时存在。
 */
export async function DELETE(request: NextRequest) {
  const user = await getSessionUser();
  if (!user.userId) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const idRaw = request.nextUrl.searchParams.get('id');
  const mediaId = (request.nextUrl.searchParams.get('mediaId') || '').trim();
  const cueIndexRaw = request.nextUrl.searchParams.get('cueIndex');

  if (idRaw) {
    const id = Number(idRaw);
    if (!Number.isFinite(id)) return NextResponse.json({ error: 'bad id' }, { status: 400 });
    await query('DELETE FROM subtitle_marks WHERE user_id = $1 AND id = $2', [user.userId, id]);
    return NextResponse.json({ ok: true });
  }
  if (mediaId && cueIndexRaw !== null) {
    const cueIndex = Number(cueIndexRaw);
    if (!Number.isFinite(cueIndex)) return NextResponse.json({ error: 'bad cueIndex' }, { status: 400 });
    await query('DELETE FROM subtitle_marks WHERE user_id = $1 AND media_id = $2 AND cue_index = $3',
      [user.userId, mediaId, cueIndex]);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: 'need id or mediaId+cueIndex' }, { status: 400 });
}
