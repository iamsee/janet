import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { analyzeSubtitleVocabulary } from '@/lib/dictionary';
import { getSessionUser } from '@/lib/logto';
import { loadMediaSubtitles } from '@/lib/subtitles-loader';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const mediaId = request.nextUrl.searchParams.get('mediaId') || '';
  if (!mediaId) {
    return NextResponse.json({ error: 'mediaId is required' }, { status: 400 });
  }

  const user = await getSessionUser();
  const { cues } = await loadMediaSubtitles(mediaId, user.userId);
  let targetCues = cues.map((c) => ({ index: c.index, startMs: c.startMs, primaryText: c.primaryText }));

  if (targetCues.length === 0) {
    const docRows = await query<{ segments: Array<{ index: number; page: number; text: string }> }>(
      "SELECT segments FROM document_extracts WHERE resource_id = $1 AND status = 'ready'",
      [mediaId]
    );
    if (docRows[0]?.segments) {
      targetCues = docRows[0].segments.map((s) => ({
        index: s.index,
        startMs: s.page,
        primaryText: s.text,
      }));
    }
  }

  const analysis = await analyzeSubtitleVocabulary(targetCues);

  let savedSet = new Set<string>();
  if (user.userId) {
    const rows = await query<{ word: string }>('SELECT word FROM user_words WHERE user_id = $1', [
      user.userId,
    ]);
    savedSet = new Set(rows.map((r) => r.word.toLowerCase()));
  }

  return NextResponse.json({
    mediaId,
    totalUnique: analysis.words.length,
    examCounts: analysis.examCounts,
    words: analysis.words.map((w) => ({
      ...w,
      inWordbook: savedSet.has(w.word.toLowerCase()),
    })),
  });
}
