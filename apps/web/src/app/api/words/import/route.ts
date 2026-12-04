import { NextRequest, NextResponse } from 'next/server';
import { query, withTx } from '@/lib/db';
import { lookupWordsBatch } from '@/lib/dictionary';
import { requireSessionUser } from '@/lib/logto';
import type { UserWordRecord } from '@/lib/types';
import { parseAndValidateWordImportText } from '@/lib/wordbook-import';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const body = (await request.json()) as {
    content?: string;
    filename?: string;
    mode?: 'preview' | 'commit';
    conflictPolicy?: 'skip' | 'overwrite';
  };

  const content = typeof body.content === 'string' ? body.content : '';
  const mode = body.mode === 'commit' ? 'commit' : 'preview';
  const conflictPolicy = body.conflictPolicy === 'overwrite' ? 'overwrite' : 'skip';
  const filename = (body.filename || '').trim();
  const sourceLabel = filename ? `导入: ${filename}` : '文本导入';

  const parsed = parseAndValidateWordImportText(content);

  if (!parsed.valid) {
    return NextResponse.json(
      {
        ok: false,
        mode,
        ...parsed,
      },
      { status: mode === 'commit' ? 400 : 200 }
    );
  }

  // Check existing words in user's wordbook
  const existingRows = await query<{ word: string }>(
    'SELECT word FROM user_words WHERE user_id = $1 AND word = ANY($2::text[])',
    [auth.user.userId, parsed.uniqueWords]
  );
  const existingSet = new Set(existingRows.map((r) => r.word.toLowerCase()));

  // Look up dictionary entries (preview uses local PG only for speed; commit also resolves missing words via Youdao)
  const dictMap = await lookupWordsBatch(parsed.uniqueWords, {
    allowOnlineFallback: mode === 'commit',
  });

  const unmatchedWords = parsed.uniqueWords.filter((w) => !dictMap.has(w));
  const alreadyExistedCount = parsed.uniqueWords.filter((w) => existingSet.has(w)).length;
  const newWordsCount = parsed.uniqueWords.length - alreadyExistedCount;

  if (mode === 'preview') {
    return NextResponse.json({
      ok: true,
      mode: 'preview',
      ...parsed,
      alreadyExistedCount,
      newWordsCount,
      dictMatchedCount: parsed.uniqueWords.length - unmatchedWords.length,
      unmatchedWords: unmatchedWords.slice(0, 30),
      unmatchedTotal: unmatchedWords.length,
    });
  }

  // Commit transaction
  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;

  await withTx(async (client) => {
    for (const rawWord of parsed.uniqueWords) {
      const dict = dictMap.get(rawWord);
      const targetWord = dict?.word || rawWord;
      const existed = existingSet.has(rawWord) || existingSet.has(targetWord);

      if (existed && conflictPolicy === 'skip') {
        skippedCount += 1;
        continue;
      }

      const ukPhonetic = dict?.ukPhonetic ?? null;
      const usPhonetic = dict?.usPhonetic ?? null;
      const explains = dict?.explains ?? [];
      const examTypes = dict?.examTypes ?? [];

      const res = await client.query(
        `INSERT INTO user_words (
           user_id, word, uk_phonetic, us_phonetic, explains, exam_types, media_title
         )
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::text[], $7)
         ON CONFLICT (user_id, word) DO UPDATE SET
           uk_phonetic = COALESCE(EXCLUDED.uk_phonetic, user_words.uk_phonetic),
           us_phonetic = COALESCE(EXCLUDED.us_phonetic, user_words.us_phonetic),
           explains = CASE WHEN jsonb_array_length(EXCLUDED.explains) > 0 THEN EXCLUDED.explains ELSE user_words.explains END,
           exam_types = CASE WHEN cardinality(EXCLUDED.exam_types) > 0 THEN EXCLUDED.exam_types ELSE user_words.exam_types END,
           media_title = COALESCE(user_words.media_title, EXCLUDED.media_title),
           updated_at = NOW()`,
        [
          auth.user.userId,
          targetWord,
          ukPhonetic,
          usPhonetic,
          JSON.stringify(explains),
          examTypes,
          sourceLabel,
        ]
      );

      if (res.rowCount && res.rowCount > 0) {
        if (existed) updatedCount += 1;
        else importedCount += 1;
        existingSet.add(targetWord);
      }
    }
  });

  // Return refreshed list for immediate UI update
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
    [auth.user.userId]
  );

  const words: UserWordRecord[] = rows.map((r) => ({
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

  return NextResponse.json({
    ok: true,
    mode: 'commit',
    ...parsed,
    importedCount,
    updatedCount,
    skippedCount,
    unmatchedWords: unmatchedWords.slice(0, 30),
    unmatchedTotal: unmatchedWords.length,
    words,
  });
}
