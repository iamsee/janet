import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { query } from '../db';
import { computeMissingVocab } from '../media-vocab-compute';
import { getDataDir, getFfprobePath, getResourceSources, classifyExtension } from './paths';
import { defaultAdminOwnerId, listVisibleAssets, type MediaItem } from './catalog';
import {
  deriveSeries,
  exactSidecarCandidates,
  makeMediaId,
  parseEpisodeInfo,
  rankLanguageSidecars,
  sidecarFormatFromName,
} from './pairing';

const execFileAsync = promisify(execFile);

/** 文件树扫描的最大深度（防止误挂载整块磁盘时无限递归） */
const MAX_SCAN_DEPTH = 8;
/** 列表缓存有效期：短到能感知新文件，长到能挡掉连续刷新 */
const CATALOG_CACHE_TTL_MS = 8_000;
/** 冷缓存时全库 ffprobe 的并发上限（400+ 并发会把容器打到 OOM） */
const PROBE_CONCURRENCY = 4;
/** 重扫后补算词汇画像：最多 20 轮 × 200 部 */
const VOCAB_BACKFILL_ROUNDS = 20;
const VOCAB_BACKFILL_BATCH = 200;
const VOCAB_BACKFILL_DELAY_MS = 300;

interface ProbeMeta {
  durationSec: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number | null;
  height: number | null;
  /** 缓存校验用：文件被替换（同名）时必须重新探测，否则分辨率/时长永远是旧的 */
  sizeBytes?: number;
  mtimeMs?: number;
}

const probeCache = new Map<string, ProbeMeta>();

function loadDiskProbeCache(): void {
  try {
    const cacheFile = path.join(getDataDir(), 'probe-cache.json');
    if (fs.existsSync(cacheFile)) {
      const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Record<string, ProbeMeta>;
      for (const [k, v] of Object.entries(raw)) {
        probeCache.set(k, v);
      }
    }
  } catch {
    // ignore corrupt cache
  }
}

function saveDiskProbeCache(): void {
  try {
    const dir = getDataDir();
    fs.mkdirSync(dir, { recursive: true });
    const cacheFile = path.join(dir, 'probe-cache.json');
    const obj: Record<string, ProbeMeta> = {};
    for (const [k, v] of probeCache.entries()) obj[k] = v;
    fs.writeFileSync(cacheFile, JSON.stringify(obj, null, 2));
  } catch {
    // ignore
  }
}

export async function probeMediaFile(absPath: string): Promise<ProbeMeta> {
  if (probeCache.size === 0) loadDiskProbeCache();
  let stat: fs.Stats | null = null;
  try {
    stat = fs.statSync(absPath);
  } catch {
    // ignore
  }
  const cached = probeCache.get(absPath);
  // 旧缓存条目没有校验字段 → 继续信任（否则一次发布就把全库重探一遍，400+ 并发 ffprobe 会 OOM）
  // 同路径文件被替换（升级/重下）时，size 或 mtime 会变 → 视为未缓存
  if (
    cached &&
    (cached.sizeBytes == null ||
      cached.mtimeMs == null ||
      !stat ||
      (cached.sizeBytes === stat.size && cached.mtimeMs === Math.round(stat.mtimeMs)))
  ) {
    return cached;
  }

  const ffprobe = getFfprobePath();
  if (!fs.existsSync(ffprobe)) {
    return { durationSec: null, videoCodec: null, audioCodec: null, width: null, height: null };
  }
  try {
    const { stdout } = await execFileAsync(ffprobe, [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      absPath,
    ]);
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
      }>;
    };
    const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
    const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');
    const meta: ProbeMeta = {
      durationSec: parsed.format?.duration ? Number(parsed.format.duration) : null,
      videoCodec: vStream?.codec_name || null,
      audioCodec: aStream?.codec_name || null,
      width: vStream?.width || null,
      height: vStream?.height || null,
      sizeBytes: stat?.size,
      mtimeMs: stat ? Math.round(stat.mtimeMs) : undefined,
    };
    probeCache.set(absPath, meta);
    saveDiskProbeCache();
    return meta;
  } catch {
    return { durationSec: null, videoCodec: null, audioCodec: null, width: null, height: null };
  }
}

/** 找出视频/音频的侧车字幕：先精确同名，再语言后缀（同格式优先中文轨） */
function findSidecarSubtitle(
  dir: string,
  fullPath: string,
  ext: string
): { path: string; format: string; filename: string } | null {
  const stem = fullPath.slice(0, fullPath.length - ext.length);

  for (const candidate of exactSidecarCandidates(stem)) {
    if (fs.existsSync(candidate.path)) {
      return {
        path: candidate.path,
        format: candidate.format,
        filename: path.basename(candidate.path),
      };
    }
  }

  let siblings: string[] = [];
  try {
    siblings = fs.readdirSync(dir);
  } catch {
    siblings = [];
  }
  const [best] = rankLanguageSidecars(path.basename(stem), siblings);
  if (!best) return null;
  return {
    path: path.join(dir, best),
    format: sidecarFormatFromName(best),
    filename: best,
  };
}

let catalogCache: { ts: number; probed: boolean; items: MediaItem[] } | null = null;

export function invalidateCatalogCache(): void {
  catalogCache = null;
}

async function scanSystemCatalog(includeProbe = true): Promise<MediaItem[]> {
  if (
    catalogCache &&
    Date.now() - catalogCache.ts < CATALOG_CACHE_TTL_MS &&
    (!includeProbe || catalogCache.probed)
  ) {
    return catalogCache.items;
  }

  if (probeCache.size === 0) loadDiskProbeCache();

  const sources = await getResourceSources();
  const enabledSources = sources.filter((s) => s.enabled && s.exists);
  const found: MediaItem[] = [];
  const seenAbsPaths = new Set<string>();

  for (const source of enabledSources) {
    const root = source.resolvedPath;
    const allowedKinds = new Set(source.includeTypes);
    let sourceCount = 0;

    function walk(dir: string, depth: number) {
      if (depth > MAX_SCAN_DEPTH) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name.startsWith('@')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        const kind = classifyExtension(ext);
        if (!kind || !allowedKinds.has(kind)) continue;

        const realFull = fs.realpathSync(full);
        if (seenAbsPaths.has(realFull)) continue;
        seenAbsPaths.add(realFull);

        const stat = fs.statSync(full);
        const rel = path.relative(root, full);
        const dirRel = path.dirname(rel).split(path.sep).join('/');
        const { series, seriesSlug } = deriveSeries(dirRel, kind);
        const { title, episodeNumber } = parseEpisodeInfo(entry.name, kind);

        const sidecar =
          kind === 'video' || kind === 'audio' ? findSidecarSubtitle(dir, full, ext) : null;
        const cachedMeta = probeCache.get(full);

        found.push({
          id: makeMediaId(rel, source.id),
          kind,
          title,
          series,
          seriesSlug,
          sourceId: source.id,
          sourceName: source.name,
          episodeNumber,
          filename: entry.name,
          relativePath: rel,
          absolutePath: full,
          ext: ext.slice(1),
          sizeBytes: stat.size,
          durationSec: cachedMeta?.durationSec ?? null,
          videoCodec: cachedMeta?.videoCodec ?? null,
          audioCodec: cachedMeta?.audioCodec ?? null,
          width: cachedMeta?.width ?? null,
          height: cachedMeta?.height ?? null,
          needsRemux: ext === '.mkv',
          subtitlePath: sidecar?.path ?? null,
          subtitleFormat: sidecar?.format ?? null,
          subtitleFilename: sidecar?.filename ?? null,
          cueCount: null,
          s3Key: `system/${rel.split(path.sep).join('/')}`,
          subtitleS3Key: sidecar
            ? `system/${path.relative(root, sidecar.path).split(path.sep).join('/')}`
            : null,
          ownerId: defaultAdminOwnerId(),
          ownerName: null,
          visibility: 'public',
        });
        sourceCount += 1;
      }
    }

    walk(root, 0);

    // Update scanned item count asynchronously
    void query(
      'UPDATE resource_sources SET item_count = $2, last_scanned_at = NOW() WHERE id = $1',
      [source.id, sourceCount]
    ).catch(() => {});
  }

  if (includeProbe) {
    const avItems = found.filter((item) => item.kind === 'video' || item.kind === 'audio');
    // 有限并发：冷缓存时全库 400+ 文件，一次性起 400 个 ffprobe 会把容器打到 OOM
    let cursor = 0;
    const worker = async () => {
      while (cursor < avItems.length) {
        const item = avItems[cursor++];
        const meta = await probeMediaFile(item.absolutePath);
        item.durationSec = meta.durationSec;
        item.videoCodec = meta.videoCodec;
        item.audioCodec = meta.audioCodec;
        item.width = meta.width;
        item.height = meta.height;
      }
    };
    await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, avItems.length) }, worker));
  }

  found.sort((a, b) => {
    const aIsDoc = a.kind === 'pdf' || a.kind === 'document' || a.kind === 'text' ? 1 : 0;
    const bIsDoc = b.kind === 'pdf' || b.kind === 'document' || b.kind === 'text' ? 1 : 0;
    if (aIsDoc !== bIsDoc) {
      // Keep subtitled videos first, then docs/PDFs, then unsubtitled videos
      const aScore = a.subtitlePath ? 0 : aIsDoc ? 1 : 2;
      const bScore = b.subtitlePath ? 0 : bIsDoc ? 1 : 2;
      if (aScore !== bScore) return aScore - bScore;
    } else {
      const aHasSub = a.subtitlePath ? 0 : 1;
      const bHasSub = b.subtitlePath ? 0 : 1;
      if (aHasSub !== bHasSub) return aHasSub - bHasSub;
    }
    if (a.series !== b.series) return a.series.localeCompare(b.series);
    if (a.episodeNumber !== null && b.episodeNumber !== null) {
      return a.episodeNumber - b.episodeNumber;
    }
    return a.filename.localeCompare(b.filename);
  });

  catalogCache = { ts: Date.now(), probed: includeProbe, items: found };
  return found;
}

/** 显式重扫本地库并写入 media_assets（归属管理员、默认公开）；本地为空时返回现有资产 */
export async function rebuildSystemCatalog(includeProbe = true): Promise<MediaItem[]> {
  const items = await scanSystemCatalog(includeProbe);
  const adminId = defaultAdminOwnerId();
  if (items.length === 0 || !adminId) {
    return listVisibleAssets({ admin: true });
  }
  await query(
    `INSERT INTO media_assets
       (id, owner_id, visibility, kind, s3_key, title, series, series_slug, episode_number,
        filename, ext, size_bytes, duration_sec, subtitle_s3_key, subtitle_format, payload)
     SELECT x->>'id', $2, 'public', x->>'kind', x->>'s3Key', x->>'title',
            COALESCE(x->>'series',''), COALESCE(x->>'seriesSlug',''),
            CASE WHEN x->>'episodeNumber' ~ '^[0-9.]+$' THEN (x->>'episodeNumber')::numeric::int ELSE NULL END,
            x->>'filename', x->>'ext',
            COALESCE(CASE WHEN x->>'sizeBytes' ~ '^[0-9.]+$' THEN (x->>'sizeBytes')::numeric::bigint ELSE 0 END, 0),
            CASE WHEN x->>'durationSec' ~ '^[0-9.]+$' THEN (x->>'durationSec')::numeric::int ELSE NULL END,
            x->>'subtitleS3Key', x->>'subtitleFormat', x
     FROM jsonb_array_elements($1::jsonb) AS x
     ON CONFLICT (id) DO UPDATE SET
       s3_key = EXCLUDED.s3_key,
       size_bytes = EXCLUDED.size_bytes,
       subtitle_s3_key = COALESCE(EXCLUDED.subtitle_s3_key, media_assets.subtitle_s3_key),
       payload = EXCLUDED.payload`,
    [JSON.stringify(items), adminId]
  );
  catalogCache = null;
  // 全量重新索引后补齐新增资产的词汇画像（只算缺失的，4–12ms/部，后台分批）
  void (async () => {
    for (let round = 0; round < VOCAB_BACKFILL_ROUNDS; round += 1) {
      const { processed } = await computeMissingVocab(VOCAB_BACKFILL_BATCH);
      if (processed === 0) break;
      await new Promise((resolve) => setTimeout(resolve, VOCAB_BACKFILL_DELAY_MS));
    }
  })().catch(() => undefined);
  return listVisibleAssets({ admin: true });
}
