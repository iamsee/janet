import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { getSessionUser } from '@/lib/logto';
import { getMediaCatalog, getMediaForViewer } from '@/lib/media';
import { isAdminId } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const user = await getSessionUser();
  const viewer = { userId: user.userId, admin: isAdminId(user.userId) };
  const [item, catalog] = await Promise.all([
    getMediaForViewer(id, viewer),
    getMediaCatalog(true, viewer),
  ]);
  if (!item) {
    return NextResponse.json({ error: 'Media not found' }, { status: 404 });
  }

  const episodes = catalog
    .filter((m) => m.seriesSlug === item.seriesSlug)
    .map((m) => ({
      id: m.id,
      title: m.title,
      episodeNumber: m.episodeNumber,
      durationSec: m.durationSec,
      hasSubtitle: Boolean(m.subtitlePath || m.subtitleS3Key),
    }));

  let progress: {
    positionMs: number;
    durationMs: number;
    playbackRate: number;
    subtitleOffsetMs: number;
  } | null = null;

  if (user.userId) {
    const rows = await query<{
      position_ms: number;
      duration_ms: number;
      playback_rate: number;
      subtitle_offset_ms: number;
    }>(
      'SELECT position_ms, duration_ms, playback_rate, subtitle_offset_ms FROM watch_progress WHERE user_id = $1 AND media_id = $2',
      [user.userId, id]
    );
    if (rows[0]) {
      progress = {
        positionMs: rows[0].position_ms,
        durationMs: rows[0].duration_ms,
        playbackRate: rows[0].playback_rate,
        subtitleOffsetMs: rows[0].subtitle_offset_ms,
      };
    }
  }

  return NextResponse.json({
    item: {
      id: item.id,
      title: item.title,
      series: item.series,
      seriesSlug: item.seriesSlug,
      episodeNumber: item.episodeNumber,
      filename: item.filename,
      ext: item.ext,
      sizeBytes: item.sizeBytes,
      durationSec: item.durationSec,
      videoCodec: item.videoCodec,
      audioCodec: item.audioCodec,
      width: item.width,
      height: item.height,
      hasSubtitle: Boolean(item.subtitlePath),
      subtitleFormat: item.subtitleFormat,
      subtitleFilename: item.subtitleFilename,
    },
    episodes,
    progress,
    user,
  });
}
