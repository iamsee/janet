import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { lookupWord } from '@/lib/dictionary';
import { getSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const rawWord = request.nextUrl.searchParams.get('word') || '';
  if (!rawWord.trim()) {
    return NextResponse.json({ error: 'word parameter is required' }, { status: 400 });
  }

  const [{ queryWord, entry }, user] = await Promise.all([
    lookupWord(rawWord),
    getSessionUser(),
  ]);

  // 同源词形：找该词所属的 base，再取整组（单选题量小，一次查询足够）
  let family: Array<{ word: string; pos: string; uk: string | null; us: string | null; isBase: boolean }> = [];
  const probe = entry?.word || queryWord;
  if (probe) {
    const rows = await query<{ base: string; variant: string; pos: string | null; uk: string | null; us: string | null }>(
      `WITH b AS (SELECT base FROM word_family WHERE variant = $1 LIMIT 1)
       SELECT f.base, f.variant, f.pos, f.uk, f.us
         FROM word_family f
        WHERE f.base = COALESCE((SELECT base FROM b), $1)
        ORDER BY (f.variant <> f.base), length(f.variant)
        LIMIT 9`,
      [probe.toLowerCase()]
    );
    family = rows.map((r) => ({
      word: r.variant,
      pos: r.pos || '',
      uk: r.uk,
      us: r.us,
      isBase: r.variant === r.base,
    }));
  }

  let inWordbook = false;
  if (user.userId && entry) {
    const existing = await query<{ word: string }>(
      'SELECT word FROM user_words WHERE user_id = $1 AND word = ANY($2::text[]) LIMIT 1',
      [user.userId, [entry.word, queryWord]]
    );
    inWordbook = existing.length > 0;
  }

  return NextResponse.json({
    queryWord,
    entry: entry ? { ...entry, family } : entry,
    inWordbook,
  });
}
