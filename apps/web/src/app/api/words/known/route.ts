import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { requireSessionUser } from '@/lib/logto';
import { oxfordLookup } from '@/lib/oxford';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 「我认识」标记（核心词表口径修正）。
 *
 * 只用生词本估覆盖率会系统性偏低：the / go / make 这类简单词用户根本不会收进生词本。
 * 所以允许在字幕点词、词表抽屉里一键标记「我认识」：
 * - 该词已在生词本 → 直接把 mastery 升到 2（变成「已掌握」，不新增噪音）；
 * - 否则写入 user_known_words，只参与覆盖度统计，不进生词本列表。
 */

export async function GET() {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const rows = await query<{ word: string }>(
    `SELECT word FROM user_known_words WHERE user_id = $1 ORDER BY created_at DESC`,
    [auth.user.userId]
  );
  return NextResponse.json({ ok: true, words: rows.map((r) => r.word) });
}

export async function POST(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as { word?: string; known?: boolean };
  const raw = String(body.word || '').trim();
  const known = body.known !== false;
  if (!raw) {
    return NextResponse.json({ error: 'word required' }, { status: 400 });
  }

  const info = oxfordLookup(raw);
  const lemma = info?.lemma || raw.toLowerCase();

  if (!known) {
    await query(`DELETE FROM user_known_words WHERE user_id = $1 AND word = $2`, [
      auth.user.userId,
      lemma,
    ]);
    return NextResponse.json({ ok: true, known: false, lemma });
  }

  // 已在生词本：提升为「已掌握」，不再重复记录
  const updated = await query<{ id: number }>(
    `UPDATE user_words SET mastery = 2, updated_at = NOW()
     WHERE user_id = $1 AND lower(word) = $2
     RETURNING id`,
    [auth.user.userId, lemma]
  );

  if (updated.length === 0) {
    await query(
      `INSERT INTO user_known_words (user_id, word, lemma, source)
       VALUES ($1, $2, $3, 'manual')
       ON CONFLICT (user_id, word) DO NOTHING`,
      [auth.user.userId, lemma, lemma]
    );
  }

  return NextResponse.json({
    ok: true,
    known: true,
    lemma,
    inWordbook: updated.length > 0,
    level3000: info?.level3000 ?? null,
    level5000: info?.level5000 ?? null,
  });
}
