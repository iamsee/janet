/**
 * 离线数据层：把原生 `JanetOffline` 插件返回的索引，映射成主站同款
 * `LibraryResourceItem` / `PlayerMediaDetail`，让共用组件零改动直接渲染。
 */

import type { LibraryResourceItem } from '@/lib/types';
import type { SubtitleCue } from '@/lib/subtitle';

export interface OfflineMeta {
  durationSec?: number | null;
  filename?: string;
  ext?: string;
  kind?: string;
  seriesSlug?: string;
  episodeNumber?: number | null;
  vocab?: LibraryResourceItem['vocab'];
}

export interface OfflineRaw {
  id: string;
  title?: string;
  series?: string;
  sizeBytes?: number;
  status?: string;
  progress?: number;
  hasSubtitle?: boolean;
  positionMs?: number;
  subtitleOffsetMs?: number;
  speed?: number;
  updatedAt?: number;
  /** 下载时由网页带下来的补充信息（JSON 字符串，见 MediaLibraryView.offlineDownload） */
  meta?: string | OfflineMeta;
}

interface JanetOfflinePluginLike {
  listOffline: (options?: unknown) => Promise<{ items?: OfflineRaw[] }>;
  getSubtitles: (options: { mediaId: string }) => Promise<{ json?: string }>;
  getVideoPath: (options: { mediaId: string }) => Promise<{ path?: string }>;
  saveProgress: (options: {
    mediaId: string;
    positionMs?: number;
    subtitleOffsetMs?: number;
    subtitleEnabled?: boolean;
    speed?: number;
  }) => Promise<void>;
}

type CapacitorGlobal = {
  isNativePlatform?: unknown;
  convertFileSrc?: (path: string) => string;
  Plugins?: Record<string, JanetOfflinePluginLike | undefined>;
};

export function capacitor(): CapacitorGlobal | null {
  if (typeof window === 'undefined') return null;
  return ((window as unknown as Record<string, unknown>).Capacitor as CapacitorGlobal) || null;
}

export function offlinePlugin(): JanetOfflinePluginLike | null {
  const cap = capacitor();
  if (!cap) return null;
  return cap.Plugins?.JanetOffline ?? null;
}

export function isApp(): boolean {
  return offlinePlugin() != null;
}

function parseMeta(raw: OfflineRaw): OfflineMeta {
  const meta = raw.meta;
  if (!meta) return {};
  if (typeof meta === 'object') return meta;
  try {
    const parsed = JSON.parse(meta) as OfflineMeta;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function listOffline(): Promise<OfflineRaw[]> {
  const plugin = offlinePlugin();
  if (!plugin) return [];
  try {
    const res = await plugin.listOffline();
    return (res?.items ?? []).filter((it) => it && it.id);
  } catch {
    return [];
  }
}

/** 已下载完成的条目（下载中的不该出现在离线库里） */
export async function listDone(): Promise<OfflineRaw[]> {
  const items = await listOffline();
  return items.filter((it) => it.status === 'done');
}

export function toLibraryItem(raw: OfflineRaw): LibraryResourceItem {
  const meta = parseMeta(raw);
  const durationSec = typeof meta.durationSec === 'number' ? meta.durationSec : null;
  return {
    id: raw.id,
    kind: 'video',
    title: raw.title || raw.id,
    series: raw.series || '',
    seriesSlug: meta.seriesSlug || raw.series || 'offline',
    sourceId: 'offline',
    sourceName: '本机离线',
    episodeNumber: meta.episodeNumber ?? null,
    filename: meta.filename || `${raw.id}.mp4`,
    relativePath: '',
    ext: meta.ext || 'mp4',
    sizeBytes: raw.sizeBytes || 0,
    durationSec,
    videoCodec: 'h264',
    audioCodec: 'aac',
    width: null,
    height: 480,
    hasSubtitle: Boolean(raw.hasSubtitle),
    subtitleFormat: 'json',
    visibility: 'private',
    ownerName: null,
    ownerId: null,
    canEdit: false,
    rendition480: { status: 'done', progress: 100 },
    subtitleRegen: null,
    docStatus: null,
    pageCount: null,
    isScanned: false,
    ocrEngine: null,
    segmentCount: null,
    progress:
      typeof raw.positionMs === 'number' && raw.positionMs > 0
        ? {
            positionMs: raw.positionMs,
            durationMs: (durationSec || 0) * 1000,
            updatedAt: new Date(raw.updatedAt || Date.now()).toISOString(),
          }
        : null,
    markCount: 0,
    vocab: meta.vocab ?? null,
  };
}

export async function readCues(mediaId: string): Promise<SubtitleCue[]> {
  const plugin = offlinePlugin();
  if (!plugin) return [];
  try {
    const res = await plugin.getSubtitles({ mediaId });
    if (!res?.json) return [];
    const parsed = JSON.parse(res.json) as { cues?: SubtitleCue[] };
    return Array.isArray(parsed.cues) ? parsed.cues : [];
  } catch {
    return [];
  }
}

export function saveProgress(
  mediaId: string,
  patch: { positionMs?: number; subtitleOffsetMs?: number; subtitleEnabled?: boolean; speed?: number }
): void {
  const plugin = offlinePlugin();
  if (!plugin) return;
  try {
    void plugin.saveProgress({ mediaId, ...patch }).catch(() => undefined);
  } catch {
    /* 老版本壳没有该方法时静默降级 */
  }
}

/** 同一系列的其他已下载集（离线选集） */
export function episodesOf(items: OfflineRaw[], raw: OfflineRaw) {
  const meta = parseMeta(raw);
  const slug = meta.seriesSlug || raw.series || '';
  const same = items.filter((it) => {
    const m = parseMeta(it);
    return (m.seriesSlug || it.series || '') === slug;
  });
  const pool = same.length > 0 ? same : [raw];
  return pool
    .map((it) => {
      const m = parseMeta(it);
      return {
        id: it.id,
        title: it.title || it.id,
        episodeNumber: m.episodeNumber ?? null,
        durationSec: typeof m.durationSec === 'number' ? m.durationSec : null,
        hasSubtitle: Boolean(it.hasSubtitle),
      };
    })
    .sort((a, b) => (a.episodeNumber ?? 9999) - (b.episodeNumber ?? 9999));
}
