import { query } from '@/lib/db';

export interface UserWordPatch {
  mastery?: number;
  note?: string | null;
  explains?: string[];
  mediaId?: string | null;
  mediaTitle?: string | null;
  incrementReview?: boolean;
}

/** 生词本词条后缀：decodeURIComponent + 小写，兼容前端把词直接拼进路径 */
export function normalizeWordParam(raw: string): string {
  return decodeURIComponent(raw).toLowerCase();
}

/**
 * 局部更新一个词条：只有显式出现的字段才覆盖（note=null 表示清空）。
 * explains 整体替换；media 绑定按「任一 media 字段出现」触发。
 */
export async function updateUserWord(
  userId: string,
  word: string,
  body: UserWordPatch
): Promise<void> {
  await query(
    `UPDATE user_words
     SET mastery = COALESCE($3, mastery),
         note = CASE WHEN $4::boolean THEN $5 ELSE note END,
         explains = CASE WHEN $6::boolean THEN $7::jsonb ELSE explains END,
         media_id = CASE WHEN $8::boolean THEN $9 ELSE media_id END,
         media_title = CASE WHEN $8::boolean THEN $10 ELSE media_title END,
         review_count = CASE WHEN $11::boolean THEN review_count + 1 ELSE review_count END,
         updated_at = NOW()
     WHERE user_id = $1 AND word = $2`,
    [
      userId,
      word,
      typeof body.mastery === 'number' ? body.mastery : null,
      body.note !== undefined,
      body.note ?? null,
      Array.isArray(body.explains),
      JSON.stringify(body.explains ?? []),
      body.mediaId !== undefined || body.mediaTitle !== undefined,
      body.mediaId ?? null,
      body.mediaTitle ?? null,
      Boolean(body.incrementReview),
    ]
  );
}

export async function removeUserWord(userId: string, word: string): Promise<void> {
  await query('DELETE FROM user_words WHERE user_id = $1 AND word = $2', [userId, word]);
}
