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
    positionMs?: number;
    durationMs?: number;
    playbackRate?: number;
    subtitleOffsetMs?: number;
  };

  await query(
    `INSERT INTO watch_progress (user_id, media_id, position_ms, duration_ms, playback_rate, subtitle_offset_ms, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (user_id, media_id) DO UPDATE SET
       position_ms = EXCLUDED.position_ms,
       duration_ms = GREATEST(watch_progress.duration_ms, EXCLUDED.duration_ms),
       playback_rate = EXCLUDED.playback_rate,
       subtitle_offset_ms = EXCLUDED.subtitle_offset_ms,
       updated_at = NOW()`,
    [
      auth.user.userId,
      mediaId,
      Math.max(0, Math.round(body.positionMs || 0)),
      Math.max(0, Math.round(body.durationMs || 0)),
      Number(body.playbackRate) || 1.0,
      Math.round(body.subtitleOffsetMs || 0),
    ]
  );

  return NextResponse.json({ ok: true });
}

// PUT 与 POST 等价（POST 供 navigator.sendBeacon 使用）
export { POST as PUT };
