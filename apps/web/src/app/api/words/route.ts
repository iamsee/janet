import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { lookupWord } from '@/lib/dictionary';
import { getSessionUser, requireSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export interface UserWordRecord {
  id: number;
  word: string;
  ukPhonetic: string | null;
  usPhonetic: string | null;
  explains: string[];
  examTypes: string[];
  mediaId: string | null;
  mediaTitle: string | null;
  cueIndex: number | null;
  cueStartMs: number | null;
  cueText: string | null;
  cueTrans: string | null;
  note: string | null;
  mastery: number;
  reviewCount: number;
  createdAt: string;
}

export async function GET(request: NextRequest) {
  const user = await getSessionUser();
  if (!user.userId) {
    return NextResponse.json({ authenticated: false, words: [] });
  }

  const q = (request.nextUrl.searchParams.get('q') || '').trim().toLowerCase();
  const exam = (request.nextUrl.searchParams.get('exam') || '').trim();
  const mediaId = (request.nextUrl.searchParams.get('mediaId') || '').trim();
  const masteryParam = request.nextUrl.searchParams.get('mastery');

  const conditions: string[] = ['user_id = $1'];
  const params: unknown[] = [user.userId];

  if (q) {
    params.push(`%${q}%`);
    conditions.push(`(LOWER(word) LIKE $${params.length} OR explains::text ILIKE $${params.length})`);
  }
  if (exam) {
    params.push(exam);
    conditions.push(`$${params.length} = ANY(exam_types)`);
  }
  if (mediaId) {
    params.push(mediaId);
    conditions.push(`media_id = $${params.length}`);
  }
  if (masteryParam !== null && masteryParam !== '') {
    params.push(Number(masteryParam));
    conditions.push(`mastery = $${params.length}`);
  }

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
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC`,
    params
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
    createdAt: r.created_at,
  }));

  return NextResponse.json({
    authenticated: true,
    words,
  });
}

export async function POST(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const body = (await request.json()) as {
    word: string;
    ukPhonetic?: string | null;
    usPhonetic?: string | null;
    explains?: string[];
    examTypes?: string[];
    mediaId?: string | null;
    mediaTitle?: string | null;
    cueIndex?: number | null;
    cueStartMs?: number | null;
    cueText?: string | null;
    cueTrans?: string | null;
    note?: string | null;
  };

  const rawWord = (body.word || '').trim().toLowerCase();
  if (!rawWord) {
    return NextResponse.json({ error: 'word is required' }, { status: 400 });
  }

  let ukPhonetic = body.ukPhonetic ?? null;
  let usPhonetic = body.usPhonetic ?? null;
  let explains = Array.isArray(body.explains) ? body.explains : [];
  let examTypes = Array.isArray(body.examTypes) ? body.examTypes : [];
  let finalWord = rawWord;

  if (explains.length === 0) {
    const looked = await lookupWord(rawWord);
    if (looked.entry) {
      finalWord = looked.entry.word;
      ukPhonetic = looked.entry.ukPhonetic;
      usPhonetic = looked.entry.usPhonetic;
      explains = looked.entry.explains;
      examTypes = looked.entry.examTypes;
    }
  }

  const rows = await query<{ id: number; word: string }>(
    `INSERT INTO user_words (
       user_id, word, uk_phonetic, us_phonetic, explains, exam_types,
       media_id, media_title, cue_index, cue_start_ms, cue_text, cue_trans, note
     )
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::text[], $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT (user_id, word) DO UPDATE SET
       uk_phonetic = COALESCE(EXCLUDED.uk_phonetic, user_words.uk_phonetic),
       us_phonetic = COALESCE(EXCLUDED.us_phonetic, user_words.us_phonetic),
       explains = CASE WHEN jsonb_array_length(EXCLUDED.explains) > 0 THEN EXCLUDED.explains ELSE user_words.explains END,
       exam_types = CASE WHEN cardinality(EXCLUDED.exam_types) > 0 THEN EXCLUDED.exam_types ELSE user_words.exam_types END,
       media_id = COALESCE(EXCLUDED.media_id, user_words.media_id),
       media_title = COALESCE(EXCLUDED.media_title, user_words.media_title),
       cue_index = COALESCE(EXCLUDED.cue_index, user_words.cue_index),
       cue_start_ms = COALESCE(EXCLUDED.cue_start_ms, user_words.cue_start_ms),
       cue_text = COALESCE(EXCLUDED.cue_text, user_words.cue_text),
       cue_trans = COALESCE(EXCLUDED.cue_trans, user_words.cue_trans),
       note = COALESCE(EXCLUDED.note, user_words.note),
       updated_at = NOW()
     RETURNING id, word`,
    [
      auth.user.userId,
      finalWord,
      ukPhonetic,
      usPhonetic,
      JSON.stringify(explains),
      examTypes,
      body.mediaId ?? null,
      body.mediaTitle ?? null,
      body.cueIndex ?? null,
      body.cueStartMs ?? null,
      body.cueText ?? null,
      body.cueTrans ?? null,
      body.note ?? null,
    ]
  );

  return NextResponse.json({
    ok: true,
    id: rows[0]?.id,
    word: rows[0]?.word || finalWord,
  });
}
