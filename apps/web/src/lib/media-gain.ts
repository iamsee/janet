import { query } from './db';
import {
  OXFORD_BIT_BYTES,
  oxfordListMask,
  oxfordListTotal,
  oxfordLookup,
  packLemmaBits,
  type OxfordListId,
} from './oxford';

/**
 * 「学完这部片，总进度能涨多少」。
 *
 * 之前的「本片核心词占比」几乎每部都是 66–80%，没有对比意义——
 * 真正有决策价值的是：**这部片里还有多少核心词是你没覆盖过的**。
 *
 * 覆盖集合 = 看过的视频（接触面）∪ 生词本 ∪ 手动「我认识」，
 * 于是「学完可提升 = 本片核心词 − 已覆盖」，
 * 一个片子看过了它自然就变成 +0%，也不会重复计数。
 */

const BIT_BYTES = OXFORD_BIT_BYTES;

function popcountAndNot(a: Uint8Array, b: Uint8Array, mask?: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < a.length; i += 1) {
    let v = a[i] & ~(b[i] ?? 0);
    if (mask) v &= mask[i] ?? 0;
    while (v) {
      total += v & 1;
      v >>= 1;
    }
  }
  return total;
}

function orInto(target: Uint8Array, src: Uint8Array | null | undefined) {
  if (!src) return;
  const n = Math.min(target.length, src.length);
  for (let i = 0; i < n; i += 1) target[i] |= src[i];
}

export interface GainStats {
  /** 本片里还没覆盖的核心词数（按 3000 计） */
  new3000: number;
  /** 学完能涨的百分点（3000 口径） */
  gain3000: number;
  /** 5000 口径 */
  new5000: number;
  gain5000: number;
}

/**
 * 用户覆盖位图的短缓存（60s）。
 * 覆盖率是「参考数字」，容忍 1 分钟延迟，换掉每次 /api/media 的重复查询。
 */
const coverageCache = new Map<string, { bits: Uint8Array; at: number }>();

/**
 * 视频位图缓存（整表 781 部 = 484KB）。
 * 列表页每次都要算 781 部「可提升」，走缓存后省掉一次 484KB 的 DB 传输。
 */
let mediaBitsCache: { at: number; map: Map<string, Uint8Array> } | null = null;
const MEDIA_BITS_TTL_MS = 120_000;

export function invalidateMediaBits(): void {
  mediaBitsCache = null;
}

async function getMediaBits(ids: string[]): Promise<Map<string, Uint8Array>> {
  const now = Date.now();
  const fresh = mediaBitsCache && now - mediaBitsCache.at < MEDIA_BITS_TTL_MS;
  if (fresh && ids.every((id) => mediaBitsCache!.map.has(id))) return mediaBitsCache!.map;

  const rows = await query<{ media_id: string; core_bits: Buffer | null }>(
    `SELECT media_id, core_bits FROM media_vocab WHERE core_bits IS NOT NULL`
  );
  const map = new Map<string, Uint8Array>();
  for (const row of rows) if (row.core_bits) map.set(row.media_id, new Uint8Array(row.core_bits));
  mediaBitsCache = { at: now, map };
  return map;
}
const COVERAGE_TTL_MS = 60_000;

export function invalidateCoverageCache(userId?: string): void {
  if (userId) coverageCache.delete(userId);
  else coverageCache.clear();
}

/** 用户当前已覆盖的位图（接触面 ∪ 生词本 ∪ 已知词） */
export async function buildUserCoverageBits(userId: string): Promise<Uint8Array> {
  const hit = coverageCache.get(userId);
  if (hit && Date.now() - hit.at < COVERAGE_TTL_MS) return hit.bits;
  const bits = new Uint8Array(BIT_BYTES);

  // 1) 看过的视频（接触面）
  const watched = await query<{ core_bits: Buffer | null }>(
    `SELECT mv.core_bits
       FROM watch_progress wp
       JOIN media_vocab mv ON mv.media_id = wp.media_id
      WHERE wp.user_id = $1
        AND wp.duration_ms >= 60000
        AND wp.position_ms::float / NULLIF(wp.duration_ms, 0) >= 0.8`,
    [userId]
  );
  for (const row of watched) if (row.core_bits) orInto(bits, new Uint8Array(row.core_bits));

  // 2) 生词本 + 已知词
  const [saved, known] = await Promise.all([
    query<{ word: string }>('SELECT word FROM user_words WHERE user_id = $1', [userId]),
    query<{ word: string }>('SELECT word FROM user_known_words WHERE user_id = $1', [userId]),
  ]);
  const lemmas = new Set<string>();
  for (const row of [...saved, ...known]) {
    const info = oxfordLookup(row.word);
    if (info) lemmas.add(info.lemma);
    else lemmas.add(row.word.toLowerCase());
  }
  orInto(bits, packLemmaBits(lemmas));

  coverageCache.set(userId, { bits, at: Date.now() });
  if (coverageCache.size > 500) {
    const cutoff = Date.now() - COVERAGE_TTL_MS;
    for (const [key, entry] of coverageCache) if (entry.at < cutoff) coverageCache.delete(key);
  }
  return bits;
}

/** 给一批视频算「学完可提升」，一次查询 + 位运算 */
export async function computeGains(
  userId: string,
  mediaIds: string[]
): Promise<Map<string, GainStats>> {
  const map = new Map<string, GainStats>();
  if (mediaIds.length === 0) return map;

  const [userBits, bitsMap] = await Promise.all([
    buildUserCoverageBits(userId),
    getMediaBits(mediaIds),
  ]);

  const mask3 = oxfordListMask('ox3000');
  const mask5 = oxfordListMask('ox5000');
  const total3 = oxfordListTotal('ox3000');
  const total5 = oxfordListTotal('ox5000');

  for (const mediaId of mediaIds) {
    const videoBits = bitsMap.get(mediaId);
    if (!videoBits) continue;
    const new3000 = popcountAndNot(videoBits, userBits, mask3);
    const new5000 = popcountAndNot(videoBits, userBits, mask5);
    map.set(mediaId, {
      new3000,
      gain3000: (new3000 / total3) * 100,
      new5000,
      gain5000: (new5000 / total5) * 100,
    });
  }
  return map;
}

export type { OxfordListId };
