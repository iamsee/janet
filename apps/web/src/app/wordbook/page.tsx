import type { UserWordRecord } from '@/app/api/words/route';
import { WordbookView } from '@/components/WordbookView';
import { query } from '@/lib/db';
import { getSessionUser } from '@/lib/logto';
import { computeExposure, type ExposureResult } from '@/lib/media-vocab';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function WordbookPage() {
  const user = await getSessionUser();
  let words: UserWordRecord[] = [];
  let knownWords: string[] = [];
  let exposure: ExposureResult | null = null;

  if (user.userId) {
    const rows = await query<{
      id: number;
      word: string;
      uk_phonetic: string | null;
      us_phonetic: string | null;
      explains: string[];
      exam_types: string[];
      media_id: string | null;
      media_title: string | null;
      cue_index: number | null;
      cue_start_ms: number | null;
      cue_text: string | null;
      cue_trans: string | null;
      note: string | null;
      mastery: number;
      review_count: number;
      created_at: string;
    }>(
      `SELECT id, word, uk_phonetic, us_phonetic, explains, exam_types, media_id, media_title,
              cue_index, cue_start_ms, cue_text, cue_trans, note, mastery, review_count, created_at
       FROM user_words
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [user.userId]
    );

    words = rows.map((r) => ({
      id: r.id,
      word: r.word,
      ukPhonetic: r.uk_phonetic,
      usPhonetic: r.us_phonetic,
      explains: Array.isArray(r.explains) ? r.explains : [],
      examTypes: r.exam_types || [],
      mediaId: r.media_id,
      mediaTitle: r.media_title,
      cueIndex: r.cue_index,
      cueStartMs: r.cue_start_ms,
      cueText: r.cue_text,
      cueTrans: r.cue_trans,
      note: r.note,
      mastery: r.mastery,
      reviewCount: r.review_count,
      createdAt: String(r.created_at),
    }));
  }

  if (user.userId) {
    exposure = await computeExposure(user.userId);
    const knownRows = await query<{ word: string }>(
      `SELECT word FROM user_known_words WHERE user_id = $1 ORDER BY created_at DESC`,
      [user.userId]
    );
    knownWords = knownRows.map((r) => r.word);
  }

  return (
    <WordbookView
      user={user}
      initialWords={words}
      initialKnownWords={knownWords}
      initialExposure={exposure}
    />
  );
}
