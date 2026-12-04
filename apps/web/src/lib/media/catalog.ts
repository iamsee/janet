import { query } from '../db';
import { computeMediaVocabForIds, computeMissingVocab } from '../media-vocab-compute';
import { ADMIN_USER_IDS, isAdminId } from '../roles';
import type { ResourceKind } from '../types';

export interface MediaItem {
  id: string;
  kind: ResourceKind;
  title: string;
  series: string;
  seriesSlug: string;
  sourceId: string;
  sourceName: string;
  episodeNumber: number | null;
  filename: string;
  relativePath: string;
  absolutePath: string;
  ext: string;
  sizeBytes: number;
  durationSec: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number | null;
  height: number | null;
  needsRemux: boolean;
  subtitlePath: string | null;
  subtitleFormat: string | null;
  subtitleFilename: string | null;
  cueCount: number | null;
  /** S3 对象键：system/<相对路径> 或 tenants/<sub>/<相对路径> */
  s3Key: string | null;
  subtitleS3Key: string | null;
  ownerId: string | null;
  ownerName: string | null;
  visibility: 'private' | 'public';
  /** 字幕词汇统计（media_vocab 离线算好；没有字幕/未计算为 null） */
  vocab?: MediaVocab | null;
}

export interface MediaVocab {
  tokens: number;
  uniqueWords: number;
  core3000: number;
  core5000: number;
  levels: Record<string, number>;
  tokenLevels?: Record<string, number> | null;
  /** 内容词（剔除功能词/专名/语气词）的 CEFR 分布与总数 */
  contentLevels?: Record<string, number> | null;
  contentTokens?: number;
  /** 非考纲实词 token / 专有名词 token / 语气词 token / 非考纲去重词数 */
  offLexical?: number;
  offProper?: number;
  offFiller?: number;
  offTypes?: number;
  statsVersion?: number;
}

export interface MediaViewer {
  userId?: string | null;
  admin?: boolean;
}

interface UserAssetRow {
  id: string;
  owner_id: string;
  visibility: string;
  kind: string;
  s3_key: string;
  title: string;
  series: string;
  series_slug: string;
  episode_number: number | null;
  filename: string | null;
  ext: string | null;
  size_bytes: string;
  duration_sec: number | null;
  subtitle_s3_key: string | null;
  subtitle_format: string | null;
  created_at: string;
  payload?: Partial<MediaItem> | null;
  owner_name?: string | null;
  vocab_tokens?: number | null;
  vocab_unique?: number | null;
  vocab_core3000?: number | null;
  vocab_core5000?: number | null;
  vocab_levels?: Record<string, number> | null;
  vocab_token_levels?: Record<string, number> | null;
  vocab_content_levels?: Record<string, number> | null;
  vocab_content_tokens?: number | null;
  vocab_off_lexical?: number | null;
  vocab_off_proper?: number | null;
  vocab_off_filler?: number | null;
  vocab_off_types?: number | null;
  vocab_stats_version?: number | null;
}

/** 资产行 + 归属人 + 词汇画像的标准投影（列表/详情/剧集共用） */
const ASSET_SELECT = `SELECT ma.*, au.name AS owner_name,
        mv.tokens AS vocab_tokens, mv.unique_words AS vocab_unique,
        mv.core3000 AS vocab_core3000, mv.core5000 AS vocab_core5000,
        mv.levels AS vocab_levels, mv.token_levels AS vocab_token_levels,
        mv.content_levels AS vocab_content_levels, mv.content_tokens AS vocab_content_tokens,
        mv.off_lexical AS vocab_off_lexical, mv.off_proper AS vocab_off_proper,
        mv.off_filler AS vocab_off_filler, mv.off_types AS vocab_off_types,
        mv.stats_version AS vocab_stats_version
   FROM media_assets ma
   LEFT JOIN app_users au ON au.user_id = ma.owner_id
   LEFT JOIN media_vocab mv ON mv.media_id = ma.id`;

/** 词汇巡检节流窗口 */
const VOCAB_SWEEP_INTERVAL_MS = 30_000;
const VOCAB_SWEEP_BATCH = 400;

function rowToItem(row: UserAssetRow): MediaItem {
  const ext = (row.ext || '').replace(/^\./, '');
  const base = (row.payload || {}) as Partial<MediaItem>;
  const vocab: MediaVocab | null =
    row.vocab_unique == null
      ? base.vocab ?? null
      : {
          tokens: Number(row.vocab_tokens || 0),
          uniqueWords: Number(row.vocab_unique || 0),
          core3000: Number(row.vocab_core3000 || 0),
          core5000: Number(row.vocab_core5000 || 0),
          levels: row.vocab_levels || {},
          tokenLevels: row.vocab_token_levels || null,
          contentLevels: row.vocab_content_levels || null,
          contentTokens: Number(row.vocab_content_tokens || 0),
          offLexical: Number(row.vocab_off_lexical || 0),
          offProper: Number(row.vocab_off_proper || 0),
          offFiller: Number(row.vocab_off_filler || 0),
          offTypes: Number(row.vocab_off_types || 0),
          statsVersion: Number(row.vocab_stats_version || 0),
        };
  return {
    ...base,
    vocab,
    id: row.id,
    kind: row.kind as ResourceKind,
    title: row.title,
    series: row.series || base.series || '我的上传',
    seriesSlug: row.series_slug || base.seriesSlug || 'user-uploads',
    sourceId: base.sourceId || 'user-assets',
    sourceName: base.sourceName || '我的空间',
    episodeNumber: row.episode_number ?? base.episodeNumber ?? null,
    filename: row.filename || row.title,
    relativePath: row.s3_key,
    absolutePath: base.absolutePath || '',
    ext,
    sizeBytes: Number(row.size_bytes || 0),
    durationSec: row.duration_sec ?? base.durationSec ?? null,
    needsRemux: base.needsRemux ?? ext === 'mkv',
    subtitleFormat: row.subtitle_format || base.subtitleFormat || null,
    subtitleFilename: row.subtitle_s3_key ? row.subtitle_s3_key.split('/').pop() || null : base.subtitleFilename || null,
    s3Key: row.s3_key,
    subtitleS3Key: row.subtitle_s3_key || base.subtitleS3Key || null,
    ownerId: row.owner_id,
    ownerName: row.owner_name || null,
    visibility: row.visibility === 'public' ? 'public' : 'private',
  } as MediaItem;
}

export function canReadMedia(item: MediaItem, viewer?: MediaViewer | null): boolean {
  if (item.visibility === 'public') return true;
  const uid = viewer?.userId;
  if (!uid) return false;
  if (viewer?.admin || isAdminId(uid)) return true;
  return item.ownerId === uid;
}

export function canEditMedia(item: MediaItem, viewer?: MediaViewer | null): boolean {
  const uid = viewer?.userId;
  if (!uid) return false;
  if (viewer?.admin || isAdminId(uid)) return true;
  return item.ownerId === uid;
}

/**
 * 目录 = 全部个人资产：公开的 + 自己的（管理员可看全部用于巡查）。
 * 不再有「官方库」概念——原系统库已归属管理员、默认公开。
 */
export async function listVisibleAssets(viewer?: MediaViewer | null): Promise<MediaItem[]> {
  const admin = Boolean(viewer?.admin || (viewer?.userId && isAdminId(viewer.userId)));
  const uid = viewer?.userId || null;
  const rows = admin
    ? await query<UserAssetRow>(`${ASSET_SELECT} ORDER BY ma.created_at DESC`)
    : uid
      ? await query<UserAssetRow>(
          `${ASSET_SELECT}
            WHERE ma.visibility = 'public' OR ma.owner_id = $1
            ORDER BY ma.created_at DESC`,
          [uid]
        )
      : await query<UserAssetRow>(
          `${ASSET_SELECT}
            WHERE ma.visibility = 'public'
            ORDER BY ma.created_at DESC`
        );
  return rows.map(rowToItem);
}

/**
 * 词汇统计巡检（节流）：新视频 / 口径升级 / 字幕替换都会在这里被自动补齐，
 * 不需要人工跑批。单部 4–12ms，一轮最多 400 部，后台执行不阻塞请求。
 */
let vocabSweepAt = 0;
function maybeSweepVocab() {
  const now = Date.now();
  if (now - vocabSweepAt < VOCAB_SWEEP_INTERVAL_MS) return;
  vocabSweepAt = now;
  void computeMissingVocab(VOCAB_SWEEP_BATCH).catch(() => undefined);
}

export async function getMediaCatalog(
  _includeProbe = true,
  viewer?: MediaViewer | null
): Promise<MediaItem[]> {
  maybeSweepVocab();
  return listVisibleAssets(viewer);
}

/**
 * 只取某系列的可见剧集（供播放页选集器使用）。
 * 可见性与 getMediaCatalog 完全一致：管理员看全部，登录用户看「公开 + 自己的」，游客只看公开。
 * 排序：episode_number 升序（NULL 置末），再按 title 保证稳定。
 */
export async function getEpisodesBySeries(
  seriesSlug: string,
  viewer?: MediaViewer | null
): Promise<MediaItem[]> {
  const admin = Boolean(viewer?.admin || (viewer?.userId && isAdminId(viewer.userId)));
  const uid = viewer?.userId || null;
  const sql = `SELECT ma.*, au.name AS owner_name FROM media_assets ma
     LEFT JOIN app_users au ON au.user_id = ma.owner_id
     WHERE ma.series_slug = $1`;
  const rows = admin
    ? await query<UserAssetRow>(
        // 管理员的 SQL 里同样有 $1（series_slug），之前漏传参数 → 42P02，播放页直接 500
        `${sql} ORDER BY ma.episode_number ASC NULLS LAST, ma.title ASC`,
        [seriesSlug]
      )
    : uid
      ? await query<UserAssetRow>(
          `${sql} AND (ma.visibility = 'public' OR ma.owner_id = $2) ORDER BY ma.episode_number ASC NULLS LAST, ma.title ASC`,
          [seriesSlug, uid]
        )
      : await query<UserAssetRow>(
          `${sql} AND ma.visibility = 'public' ORDER BY ma.episode_number ASC NULLS LAST, ma.title ASC`,
          [seriesSlug]
        );
  return rows.map(rowToItem);
}

export async function createUserAsset(input: {
  id: string;
  ownerId: string;
  s3Key: string;
  kind: ResourceKind;
  title: string;
  series?: string;
  seriesSlug?: string;
  episodeNumber?: number | null;
  filename: string;
  ext: string;
  sizeBytes: number;
  durationSec?: number | null;
  subtitleS3Key?: string | null;
  subtitleFormat?: string | null;
  visibility?: 'private' | 'public';
}): Promise<MediaItem> {
  const rows = await query<UserAssetRow>(
    `INSERT INTO media_assets
       (id, owner_id, visibility, kind, s3_key, title, series, series_slug, episode_number,
        filename, ext, size_bytes, duration_sec, subtitle_s3_key, subtitle_format)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     ON CONFLICT (id) DO UPDATE SET
       title = EXCLUDED.title,
       size_bytes = EXCLUDED.size_bytes,
       subtitle_s3_key = COALESCE(EXCLUDED.subtitle_s3_key, media_assets.subtitle_s3_key)
     RETURNING *`,
    [
      input.id,
      input.ownerId,
      input.visibility || 'private',
      input.kind,
      input.s3Key,
      input.title,
      input.series || '我的上传',
      input.seriesSlug || 'user-uploads',
      input.episodeNumber ?? null,
      input.filename,
      input.ext,
      input.sizeBytes,
      input.durationSec ?? null,
      input.subtitleS3Key ?? null,
      input.subtitleFormat ?? null,
    ]
  );
  // 新资产带字幕时异步补算词汇画像（单部 4–12ms，失败不影响上传）
  if (input.subtitleS3Key) {
    void computeMediaVocabForIds([input.id]).catch(() => undefined);
  }
  return rowToItem(rows[0]);
}

export async function setMediaVisibility(
  id: string,
  ownerId: string,
  visibility: 'private' | 'public'
): Promise<boolean> {
  const rows = await query<{ id: string }>(
    `UPDATE media_assets
     SET visibility = $3, published_at = CASE WHEN $3 = 'public' THEN NOW() ELSE NULL END
     WHERE id = $1 AND owner_id = $2
     RETURNING id`,
    [id, ownerId, visibility]
  );
  return rows.length > 0;
}

export async function deleteUserAsset(id: string, ownerId: string): Promise<{ s3Key: string } | null> {
  const rows = await query<{ s3_key: string; subtitle_s3_key: string | null }>(
    'DELETE FROM media_assets WHERE id = $1 AND owner_id = $2 RETURNING s3_key, subtitle_s3_key',
    [id, ownerId]
  );
  return rows[0] ? { s3Key: rows[0].s3_key } : null;
}

export async function getMediaById(id: string): Promise<MediaItem | null> {
  const rows = await query<UserAssetRow>(`${ASSET_SELECT} WHERE ma.id = $1`, [id]);
  return rows[0] ? rowToItem(rows[0]) : null;
}

/** 带 ACL 的取单条：无权/不存在都返回 null（不暴露存在性） */
export async function getMediaForViewer(
  id: string,
  viewer?: MediaViewer | null
): Promise<MediaItem | null> {
  const item = await getMediaById(id);
  if (!item) return null;
  return canReadMedia(item, viewer) ? item : null;
}

/** 管理员收到的本机资产默认归属（供扫描器使用） */
export function defaultAdminOwnerId(): string | null {
  return ADMIN_USER_IDS[0] || null;
}
