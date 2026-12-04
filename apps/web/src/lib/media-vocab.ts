import { query } from './db';
import {
  difficultyFromTokens,
  OXFORD_ALL_LEMMAS,
  OXFORD_LEVELS,
  OXFORD_LEVEL_LABEL,
  oxfordLookup,
  type CefrLevel,
  type OxfordListId,
} from './oxford';

/**
 * 「看过的视频」→ 核心词接触面。
 *
 * 不做人工校准：以观看进度 ≥ 80% 且时长 ≥ 60s 为「看过」，
 * 把这些视频的 core_bits（4957 位，media_vocab 里离线算好）取并集，
 * 就得到「这些片子字幕里出现过的核心词」——比生词本更接近真实水平。
 */
export const WATCHED_RATIO = 0.8;
export const WATCHED_MIN_SECONDS = 60;

export interface ExposureListStats {
  total: number;
  count: number;
  pct: number;
  byLevel: Array<{ level: CefrLevel; label: string; total: number; count: number; pct: number }>;
}

export interface ExposureResult {
  /** 看过的视频数（有字幕统计的） */
  watchedVideos: number;
  /** 这些视频里去重词头合计（非并集，仅展示） */
  totalUnique: number;
  tokens: number;
  /** 按词表（牛津 3000 / 5000）统计的接触面 */
  lists: Record<OxfordListId, ExposureListStats>;
}

function emptyList(list: OxfordListId, total: number, levels: Record<string, number>): ExposureListStats {
  return {
    total,
    count: 0,
    pct: 0,
    byLevel: OXFORD_LEVELS.filter((l) => (levels[l] || 0) > 0).map((l) => ({
      level: l,
      label: OXFORD_LEVEL_LABEL[l],
      total: levels[l] || 0,
      count: 0,
      pct: 0,
    })),
  };
}

export async function computeExposure(userId: string): Promise<ExposureResult> {
  const rows = await query<{
    core_bits: Buffer | null;
    unique_words: number;
    tokens: number;
  }>(
    `SELECT mv.core_bits, mv.unique_words, mv.tokens
       FROM watch_progress wp
       JOIN media_vocab mv ON mv.media_id = wp.media_id
      WHERE wp.user_id = $1
        AND wp.duration_ms >= $2
        AND wp.position_ms::float / NULLIF(wp.duration_ms, 0) >= $3`,
    [userId, WATCHED_MIN_SECONDS * 1000, WATCHED_RATIO]
  );

  const { oxfordListMeta } = await import('./oxford');

  if (rows.length === 0) {
    const lists = {
      ox3000: emptyList('ox3000', oxfordListMeta('ox3000').total, oxfordListMeta('ox3000').levels),
      ox5000: emptyList('ox5000', oxfordListMeta('ox5000').total, oxfordListMeta('ox5000').levels),
    } as Record<OxfordListId, ExposureListStats>;
    return { watchedVideos: 0, totalUnique: 0, tokens: 0, lists };
  }

  let merged: Uint8Array | null = null;
  let totalUnique = 0;
  let tokens = 0;
  for (const row of rows) {
    totalUnique += row.unique_words;
    tokens += row.tokens;
    if (!row.core_bits) continue;
    const buf = new Uint8Array(row.core_bits);
    if (!merged) {
      merged = buf;
      continue;
    }
    const n = Math.min(buf.length, merged.length);
    for (let i = 0; i < n; i += 1) merged[i] |= buf[i];
  }

  // 位图 → 分表 / 分级统计（4957 位，很便宜）
  const lists = {} as Record<OxfordListId, ExposureListStats>;
  for (const list of ['ox3000', 'ox5000'] as OxfordListId[]) {
    const meta = oxfordListMeta(list);
    lists[list] = emptyList(list, meta.total, meta.levels);
  }

  if (merged) {
    for (let byte = 0; byte < merged.length; byte += 1) {
      const v = merged[byte];
      if (!v) continue;
      for (let bit = 0; bit < 8; bit += 1) {
        if (!(v & (1 << bit))) continue;
        const lemma = OXFORD_ALL_LEMMAS[byte * 8 + bit];
        if (!lemma) continue;
        const info = oxfordLookup(lemma);
        if (!info) continue;
        if (info.level3000) {
          lists.ox3000.count += 1;
          const row = lists.ox3000.byLevel.find((l) => l.level === info.level3000);
          if (row) row.count += 1;
        }
        if (info.level5000) {
          lists.ox5000.count += 1;
          const row = lists.ox5000.byLevel.find((l) => l.level === info.level5000);
          if (row) row.count += 1;
        }
      }
    }
  }

  for (const list of ['ox3000', 'ox5000'] as OxfordListId[]) {
    const stat = lists[list];
    stat.pct = stat.total > 0 ? (stat.count / stat.total) * 100 : 0;
    for (const row of stat.byLevel) {
      row.pct = row.total > 0 ? (row.count / row.total) * 100 : 0;
    }
  }

  return {
    watchedVideos: rows.length,
    totalUnique,
    tokens,
    lists,
  };
}
