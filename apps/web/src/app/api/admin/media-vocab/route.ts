import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { requireAdmin } from '@/lib/roles';
import { computeMediaVocabForIds, computeMissingVocab } from '@/lib/media-vocab-compute';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * 维护接口：为视频算字幕词汇统计（media_vocab）。
 *
 * 正常情况**不需要手动调用**：
 * - 新上传/索引的资产在 `createUserAsset` / `rebuildSystemCatalog` 里会自动补算；
 * - 这里只用于历史回填与巡检（`onlyMissing`）。
 * 成本：单部 4–12ms（S3 读 + 分词 + 620B 写入），781 部全量 < 10s。
 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as {
    offset?: number;
    limit?: number;
    onlyMissing?: boolean;
    mediaIds?: string[];
  };
  const offset = Math.max(0, Number(body.offset) || 0);
  const limit = Math.min(60, Math.max(1, Number(body.limit) || 20));
  const explicitIds = Array.isArray(body.mediaIds) ? body.mediaIds.filter(Boolean).slice(0, 60) : null;

  let result;
  if (explicitIds && explicitIds.length > 0) {
    result = await computeMediaVocabForIds(explicitIds);
  } else if (body.onlyMissing === false) {
    // 显式全量重算一片（按 offset 翻页）
    const rows = await query<{ id: string }>(
      `SELECT id FROM media_assets WHERE subtitle_s3_key IS NOT NULL ORDER BY id LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    result = await computeMediaVocabForIds(rows.map((r) => r.id));
  } else {
    result = await computeMissingVocab(limit);
  }

  const [{ remaining }] = await query<{ remaining: number }>(
    `SELECT COUNT(*)::int AS remaining
       FROM media_assets ma
       LEFT JOIN media_vocab mv ON mv.media_id = ma.id
      WHERE ma.subtitle_s3_key IS NOT NULL AND mv.media_id IS NULL`
  );

  return NextResponse.json({
    ok: true,
    offset,
    processed: result.processed,
    remaining,
    totalMs: result.totalMs ?? null,
    results: result.results.slice(0, 8),
  });
}
