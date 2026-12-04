import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { getSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/patterns —— 句式本列表 */
export async function GET() {
  const user = await getSessionUser();
  if (!user.userId) return NextResponse.json({ authenticated: false, patterns: [] });

  const rows = await query<{
    id: number;
    pattern: string;
    media_id: string | null;
    media_title: string | null;
    cue_index: number | null;
    cue_start_ms: number | null;
    cue_text: string | null;
    cue_trans: string | null;
    note: string | null;
    created_at: string;
  }>(
    `SELECT id, pattern, media_id, media_title, cue_index, cue_start_ms, cue_text, cue_trans, note, created_at
     FROM user_patterns WHERE user_id = $1 ORDER BY created_at DESC`,
    [user.userId]
  );

  return NextResponse.json({
    authenticated: true,
    patterns: rows.map((r) => ({
      id: r.id,
      pattern: r.pattern,
      mediaId: r.media_id,
      mediaTitle: r.media_title,
      cueIndex: r.cue_index,
      cueStartMs: r.cue_start_ms,
      cueText: r.cue_text,
      cueTrans: r.cue_trans,
      note: r.note,
      createdAt: r.created_at,
    })),
  });
}

/** POST /api/patterns —— 收进句式本（同一 pattern 覆盖来源） */
export async function POST(request: NextRequest) {
  const user = await getSessionUser();
  if (!user.userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const body = (await request.json()) as {
    pattern?: string;
    mediaId?: string | null;
    mediaTitle?: string | null;
    cueIndex?: number | null;
    cueStartMs?: number | null;
    cueText?: string | null;
    cueTrans?: string | null;
    note?: string | null;
  };
  const pattern = (body.pattern || '').trim().toLowerCase();
  if (!pattern) return NextResponse.json({ error: 'pattern required' }, { status: 400 });

  const rows = await query<{ id: number }>(
    `INSERT INTO user_patterns (user_id, pattern, media_id, media_title, cue_index, cue_start_ms, cue_text, cue_trans, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (user_id, pattern) DO UPDATE
       SET media_id = COALESCE(EXCLUDED.media_id, user_patterns.media_id),
           media_title = COALESCE(EXCLUDED.media_title, user_patterns.media_title),
           cue_index = COALESCE(EXCLUDED.cue_index, user_patterns.cue_index),
           cue_start_ms = COALESCE(EXCLUDED.cue_start_ms, user_patterns.cue_start_ms),
           cue_text = COALESCE(EXCLUDED.cue_text, user_patterns.cue_text),
           cue_trans = COALESCE(EXCLUDED.cue_trans, user_patterns.cue_trans),
           note = COALESCE(EXCLUDED.note, user_patterns.note),
           updated_at = NOW()
     RETURNING id`,
    [
      user.userId, pattern, body.mediaId ?? null, body.mediaTitle ?? null,
      body.cueIndex ?? null, body.cueStartMs ?? null, body.cueText ?? null,
      body.cueTrans ?? null, body.note ?? null,
    ]
  );
  return NextResponse.json({ ok: true, id: rows[0]?.id ?? null });
}

/** DELETE /api/patterns?id= 或 ?pattern= */
export async function DELETE(request: NextRequest) {
  const user = await getSessionUser();
  if (!user.userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const idRaw = request.nextUrl.searchParams.get('id');
  const pattern = (request.nextUrl.searchParams.get('pattern') || '').trim().toLowerCase();

  if (idRaw) {
    await query('DELETE FROM user_patterns WHERE user_id = $1 AND id = $2', [user.userId, Number(idRaw)]);
    return NextResponse.json({ ok: true });
  }
  if (pattern) {
    await query('DELETE FROM user_patterns WHERE user_id = $1 AND pattern = $2', [user.userId, pattern]);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: 'need id or pattern' }, { status: 400 });
}
