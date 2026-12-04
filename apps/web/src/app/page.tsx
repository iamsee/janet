import { MediaLibraryView } from '@/components/MediaLibraryView';
import { query } from '@/lib/db';
import { getSessionUser } from '@/lib/logto';
import { getMediaCatalog, getResourceSources } from '@/lib/media';
import { isAdminId } from '@/lib/roles';
import type { LibraryResourceItem } from '@/lib/types';
import { computeExposure } from '@/lib/media-vocab';
import { computeGains } from '@/lib/media-gain';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 首屏只把这么多条送进 RSC payload；其余由客户端在浏览器空闲时拉 /api/media 补齐 */
const INITIAL_LIBRARY_LIMIT = 60;

/**
 * 首屏窗口按「每个系列轮流取一条」铺开。
 *
 * 为什么不能直接 slice(0, N)：目录按 created_at 倒序，最新一批往往集中在 1–2 个剧里，
 * 截断后首屏就只剩几个分类（用户反馈「一进资源页分类不全，往下滑到底就卡住」）。
 * 轮流取能保证 21 个分类一开始都在，每类先露 2–3 条，剩下的交给客户端补齐。
 */
function pickWindowBySeries<T extends { seriesSlug: string }>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const list = buckets.get(item.seriesSlug);
    if (list) list.push(item);
    else buckets.set(item.seriesSlug, [item]);
  }
  const keys = Array.from(buckets.keys());
  const out: T[] = [];
  for (let round = 0; out.length < limit; round += 1) {
    let added = 0;
    for (const key of keys) {
      const bucket = buckets.get(key)!;
      if (round < bucket.length && out.length < limit) {
        out.push(bucket[round]);
        added += 1;
      }
    }
    if (added === 0) break;
  }
  return out;
}

/** 与 MediaLibraryView 的 isDocKind 保持一致（客户端模块的函数不能在 RSC 里调用，这里镜像同一判据） */
const isDocKind = (kind: string) => kind === 'pdf' || kind === 'document' || kind === 'text';

export default async function HomePage() {
  const user = await getSessionUser();
  const viewer = { userId: user.userId, admin: isAdminId(user.userId) };
  const [catalog, sources, docRows, renditionRows, regenRows] = await Promise.all([
    getMediaCatalog(true, viewer),
    getResourceSources(),
    query<{
      resource_id: string;
      status: 'ready' | 'pending' | 'extracting' | 'error';
      page_count: number;
      is_scanned: boolean;
      ocr_engine: string | null;
      seg_count: number;
    }>(
      'SELECT resource_id, status, page_count, is_scanned, ocr_engine, jsonb_array_length(segments)::int AS seg_count FROM document_extracts'
    ),
    query<{ media_id: string; status: string; progress: number }>(
      "SELECT media_id, status, progress FROM media_renditions WHERE kind = '480p'"
    ),
    query<{ media_id: string; status: string; progress: number }>(
      "SELECT DISTINCT ON (media_id) media_id, status, progress FROM subtitle_regen_jobs ORDER BY media_id, id DESC"
    ),
  ]);
  const renditionMap = new Map(renditionRows.map((r) => [r.media_id, { status: r.status, progress: r.progress }]));
  const subtitleRegenMap = new Map(regenRows.map((r) => [r.media_id, { status: r.status, progress: r.progress }]));

  const docMap = new Map(docRows.map((d) => [d.resource_id, d]));

  const progressMap = new Map<
    string,
    { positionMs: number; durationMs: number; updatedAt: string }
  >();
  const customSubSet = new Set<string>();
  const markCountMap = new Map<string, number>();
  let wordCount = 0;
  let coreCoverage: { pct: number; learned: number; total: number } | null = null;
  let markTotal = 0;

  if (user.userId) {
    const [progRows, customRows, markRows, wordRows, savedRows, knownRows] = await Promise.all([
      query<{
        media_id: string;
        position_ms: number;
        duration_ms: number;
        updated_at: string;
      }>('SELECT media_id, position_ms, duration_ms, updated_at FROM watch_progress WHERE user_id = $1', [
        user.userId,
      ]),
      query<{ media_id: string }>(
        "SELECT media_id FROM custom_subtitles WHERE user_id = $1 OR user_id = '__global__'",
        [user.userId]
      ),
      query<{ media_id: string; cnt: number }>(
        "SELECT media_id, COUNT(*)::int AS cnt FROM subtitle_marks WHERE user_id = $1 AND (is_marked = TRUE OR (note_text IS NOT NULL AND note_text <> '')) GROUP BY media_id",
        [user.userId]
      ),
      query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM user_words WHERE user_id = $1', [
        user.userId,
      ]),
      query<{ word: string; mastery: number }>(
        'SELECT word, mastery FROM user_words WHERE user_id = $1',
        [user.userId]
      ),
      query<{ word: string }>('SELECT word FROM user_known_words WHERE user_id = $1', [user.userId]),
    ]);
    for (const r of progRows) {
      progressMap.set(r.media_id, {
        positionMs: r.position_ms,
        durationMs: r.duration_ms,
        updatedAt: r.updated_at,
      });
    }
    for (const r of customRows) customSubSet.add(r.media_id);
    for (const r of markRows) {
      markCountMap.set(r.media_id, r.cnt);
      markTotal += r.cnt;
    }
    wordCount = wordRows[0]?.cnt ?? 0;
    // 核心词进度用「自动接触面」：看过的视频里出现过的核心词，不需要人工校准
    const exposure = await computeExposure(user.userId);
    const ox3000 = exposure.lists.ox3000;
    coreCoverage = { pct: ox3000.pct, learned: ox3000.count, total: ox3000.total };
  } else {
    const customRows = await query<{ media_id: string }>(
      "SELECT media_id FROM custom_subtitles WHERE user_id = '__global__'"
    );
    for (const r of customRows) customSubSet.add(r.media_id);
  }

  // 首屏只映射前 INITIAL_LIBRARY_LIMIT 条（每项形状不变，只是不再全量塞进 RSC payload）
  const windowItems = pickWindowBySeries(catalog, INITIAL_LIBRARY_LIMIT);
  const gains = user.userId
    ? await computeGains(
        user.userId,
        windowItems.map((m) => m.id)
      )
    : null;

  const items: LibraryResourceItem[] = windowItems.map((m) => {
    const d = docMap.get(m.id);
    return {
      id: m.id,
      kind: m.kind,
      title: m.title,
      series: m.series,
      seriesSlug: m.seriesSlug,
      sourceId: m.sourceId,
      sourceName: m.sourceName,
      episodeNumber: m.episodeNumber,
      filename: m.filename,
      relativePath: m.relativePath,
      ext: m.ext,
      sizeBytes: m.sizeBytes,
      durationSec: m.durationSec,
      videoCodec: m.videoCodec,
      audioCodec: m.audioCodec,
      width: m.width,
      height: m.height,
      hasSubtitle: Boolean(m.subtitlePath || m.subtitleS3Key) || customSubSet.has(m.id),
      subtitleFormat: m.subtitleFormat || (customSubSet.has(m.id) ? 'custom' : null),
      visibility: m.visibility,
      ownerName: m.ownerName,
      ownerId: m.ownerId,
      canEdit: viewer.admin || (Boolean(user.userId) && m.ownerId === user.userId),
      rendition480: renditionMap.get(m.id) || null,
      subtitleRegen: subtitleRegenMap.get(m.id) || null,
      docStatus: d?.status ?? null,
      pageCount: d?.page_count ?? null,
      isScanned: d?.is_scanned ?? false,
      ocrEngine: d?.ocr_engine ?? null,
      segmentCount: d?.seg_count ?? null,
      progress: progressMap.get(m.id) || null,
      markCount: markCountMap.get(m.id) || 0,
      vocab: m.vocab
        ? {
            uniqueWords: m.vocab.uniqueWords,
            core3000: m.vocab.core3000,
            core5000: m.vocab.core5000,
            levels: m.vocab.levels,
            tokenLevels: m.vocab.tokenLevels ?? null,
            contentLevels: m.vocab.contentLevels ?? null,
            contentTokens: m.vocab.contentTokens ?? 0,
            offLexical: m.vocab.offLexical ?? 0,
            offProper: m.vocab.offProper ?? 0,
            offFiller: m.vocab.offFiller ?? 0,
            offTypes: m.vocab.offTypes ?? 0,
            statsVersion: m.vocab.statsVersion ?? 0,
            gain: gains?.get(m.id) ?? null,
          }
        : null,
    };
  });

  // 头部统计口径仍用全库：首屏只下发了前 60 条，不能拿子集冒充全量
  const totalSubtitled = catalog.filter(
    (m) => Boolean(m.subtitlePath || m.subtitleS3Key) || customSubSet.has(m.id)
  ).length;
  const totalDocs = catalog.filter((m) => isDocKind(m.kind)).length;

  return (
    <MediaLibraryView
      items={items}
      totalCount={catalog.length}
      initialLimit={INITIAL_LIBRARY_LIMIT}
      totalSubtitled={totalSubtitled}
      totalDocs={totalDocs}
      sources={sources}
      user={user}
      wordCount={wordCount}
      coreCoverage={coreCoverage}
      markTotal={markTotal}
      isAdmin={viewer.admin}
    />
  );
}
