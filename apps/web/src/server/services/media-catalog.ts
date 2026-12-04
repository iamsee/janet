import { query } from '@/lib/db';
import { computeGains } from '@/lib/media-gain';
import { getMediaCatalog, getResourceSources } from '@/lib/media';
import { isAdminId } from '@/lib/roles';
import type { SessionUser } from '@/lib/logto';
import type { LibraryResourceItem, ResourceSourceConfig } from '@/lib/types';

export interface MediaLibraryPayload {
  items: LibraryResourceItem[];
  sources: ResourceSourceConfig[];
  user: SessionUser;
}

/** 目录页的可见性筛选参数；非法值视为「不筛选」 */
export function parseVisibilityFilter(raw: string | null): 'public' | 'private' | null {
  return raw === 'public' || raw === 'private' ? raw : null;
}

/**
 * 组装资源库列表：资产本体 + 文档解析状态 + 480p/字幕重生成进度 +
 * 播放进度 + 个人字幕/标注 + 词汇增益。
 * 可见性由 getMediaCatalog 统一裁决，这里只做可选收窄。
 */
export async function buildMediaLibrary(
  user: SessionUser,
  visibilityFilter: 'public' | 'private' | null
): Promise<MediaLibraryPayload> {
  const viewer = { userId: user.userId, admin: isAdminId(user.userId) };
  const [items, sources, docRows, renditionRows, regenRows] = await Promise.all([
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
      'SELECT DISTINCT ON (media_id) media_id, status, progress FROM subtitle_regen_jobs ORDER BY media_id, id DESC'
    ),
  ]);
  const renditionMap = new Map(
    renditionRows.map((r) => [r.media_id, { status: r.status, progress: r.progress }])
  );
  const subtitleRegenMap = new Map(
    regenRows.map((r) => [r.media_id, { status: r.status, progress: r.progress }])
  );

  const docMap = new Map(docRows.map((d) => [d.resource_id, d]));

  const progressMap = new Map<
    string,
    { positionMs: number; durationMs: number; playbackRate: number; updatedAt: string }
  >();
  const customSubSet = new Set<string>();
  const markCountMap = new Map<string, number>();

  if (user.userId) {
    const [progRows, customRows, markRows] = await Promise.all([
      query<{
        media_id: string;
        position_ms: number;
        duration_ms: number;
        playback_rate: number;
        updated_at: string;
      }>(
        'SELECT media_id, position_ms, duration_ms, playback_rate, updated_at FROM watch_progress WHERE user_id = $1',
        [user.userId]
      ),
      query<{ media_id: string }>(
        "SELECT media_id FROM custom_subtitles WHERE user_id = $1 OR user_id = '__global__'",
        [user.userId]
      ),
      query<{ media_id: string; cnt: number }>(
        "SELECT media_id, COUNT(*)::int AS cnt FROM subtitle_marks WHERE user_id = $1 AND (is_marked = TRUE OR (note_text IS NOT NULL AND note_text <> '')) GROUP BY media_id",
        [user.userId]
      ),
    ]);
    for (const r of progRows) {
      progressMap.set(r.media_id, {
        positionMs: r.position_ms,
        durationMs: r.duration_ms,
        playbackRate: r.playback_rate,
        updatedAt: r.updated_at,
      });
    }
    for (const r of customRows) customSubSet.add(r.media_id);
    for (const r of markRows) markCountMap.set(r.media_id, r.cnt);
  } else {
    const customRows = await query<{ media_id: string }>(
      "SELECT media_id FROM custom_subtitles WHERE user_id = '__global__'"
    );
    for (const r of customRows) customSubSet.add(r.media_id);
  }

  const gains = user.userId
    ? await computeGains(
        user.userId,
        items.map((m) => m.id)
      )
    : null;

  const enriched: LibraryResourceItem[] = items
    .filter((m) => !visibilityFilter || m.visibility === visibilityFilter)
    .map((m) => {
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

  return { items: enriched, sources, user };
}
