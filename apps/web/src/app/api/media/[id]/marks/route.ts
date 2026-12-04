import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { requireSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const { id: mediaId } = await context.params;
  const body = (await request.json()) as {
    cueIndex: number;
    startMs: number;
    endMs: number;
    primaryText: string;
    secondaryText?: string;
    isMarked?: boolean;
    noteText?: string | null;
  };

  if (typeof body.cueIndex !== 'number' || !body.primaryText) {
    return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
  }

  const isMarked = Boolean(body.isMarked);
  const noteText = body.noteText === undefined ? null : (body.noteText || '').trim() || null;

  await query(
    `INSERT INTO subtitle_marks (user_id, media_id, cue_index, start_ms, end_ms, primary_text, secondary_text, is_marked, note_text, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
     ON CONFLICT (user_id, media_id, cue_index) DO UPDATE SET
       start_ms = EXCLUDED.start_ms,
       end_ms = EXCLUDED.end_ms,
       primary_text = EXCLUDED.primary_text,
       secondary_text = EXCLUDED.secondary_text,
       is_marked = EXCLUDED.is_marked,
       note_text = EXCLUDED.note_text,
       updated_at = NOW()`,
    [
      auth.user.userId,
      mediaId,
      body.cueIndex,
      Math.round(body.startMs || 0),
      Math.round(body.endMs || 0),
      body.primaryText,
      body.secondaryText || '',
      isMarked,
      noteText,
    ]
  );

  return NextResponse.json({
    ok: true,
    cueIndex: body.cueIndex,
    isMarked,
    noteText,
  });
}
