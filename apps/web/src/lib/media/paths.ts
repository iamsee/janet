import fs from 'node:fs';
import path from 'node:path';
import { query } from '../db';
import { LIBRARY_DIRS, ensureLibrarySkeleton } from '../library';
import type { ResourceKind, ResourceSourceConfig } from '../types';

/** 全库唯一根目录所用的 source id（历史命名保持不变以兼容既有进度/收藏链接） */
export const LIBRARY_SOURCE_ID = 'default-download';

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.m4v']);
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav', '.flac', '.ogg', '.aac']);
const PDF_EXTS = new Set(['.pdf']);
const DOC_EXTS = new Set(['.docx', '.pptx', '.xlsx', '.epub']);
const TEXT_EXTS = new Set(['.md', '.txt', '.csv', '.tsv']);

/** 目录浏览接口单次最多返回的条目数 */
const MAX_BROWSE_ENTRIES = 80;
/** 收编历史 source 时最多拷贝的文件数（防止误把整块磁盘搬进 inbox） */
const MAX_ADOPT_COPY_FILES = 5_000;

/** 按扩展名判断资源类型；不是学习资源返回 null */
export function classifyExtension(ext: string): ResourceKind | null {
  const lower = ext.toLowerCase();
  if (VIDEO_EXTS.has(lower)) return 'video';
  if (AUDIO_EXTS.has(lower)) return 'audio';
  if (PDF_EXTS.has(lower)) return 'pdf';
  if (DOC_EXTS.has(lower)) return 'document';
  if (TEXT_EXTS.has(lower)) return 'text';
  return null;
}

export function getMediaRoot(): string {
  return process.env.LIBRARY_ROOT || process.env.MEDIA_ROOT || '/library';
}

export function getDataDir(): string {
  return process.env.DATA_DIR || '/data';
}

export function getFfmpegPath(): string {
  return process.env.FFMPEG_PATH || path.join(getDataDir(), 'bin/ffmpeg');
}

export function getFfprobePath(): string {
  return process.env.FFPROBE_PATH || path.join(getDataDir(), 'bin/ffprobe');
}

/**
 * 把宿主机路径换算成容器内路径（Docker/K8s 挂载），宿主机运行则原样返回。
 */
export function resolveHostPath(inputPath: string): string {
  const clean = path.posix.normalize(inputPath.trim() || '/');
  const dataDir = getDataDir();

  const mappings: Array<[string, string]> = [
    [getMediaRoot(), getMediaRoot()],
    ['/data', dataDir],
  ];

  for (const [hostPrefix, targetPrefix] of mappings) {
    if (clean === hostPrefix) return targetPrefix;
    if (clean.startsWith(hostPrefix + '/')) {
      return path.posix.join(targetPrefix, clean.slice(hostPrefix.length + 1));
    }
  }
  return clean;
}

export function isAllowedHostOrContainerPath(inputPath: string): boolean {
  const resolved = resolveHostPath(inputPath);
  const dataDir = getDataDir();
  // 自托管：根目录由 LIBRARY_ROOT 决定（Docker 默认 /library）；
  // 其它可浏览目录用 EXTRA_ROOTS 显式声明（逗号分隔），不再内置任何 NAS 路径。
  const libraryRoot = getMediaRoot();
  const extraRoots = (process.env.EXTRA_ROOTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowedPrefixes = [
    libraryRoot,
    resolveHostPath(libraryRoot),
    ...extraRoots,
    path.posix.join(dataDir, 'uploads'),
    '/data/uploads',
  ];
  return allowedPrefixes.some(
    (prefix) => resolved === prefix || resolved.startsWith(prefix + '/')
  );
}

export function getBrowseRoots(): Array<{ label: string; hostPath: string; exists: boolean }> {
  const libraryRoot = getMediaRoot();
  const extraRoots = (process.env.EXTRA_ROOTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((root) => ({ label: root, hostPath: root }));
  const candidates = [
    { label: `媒体库 (${libraryRoot})`, hostPath: libraryRoot },
    ...extraRoots,
    { label: 'Web 上传目录 (/data/uploads)', hostPath: '/data/uploads' },
  ];
  return candidates.map((c) => ({
    ...c,
    exists: fs.existsSync(resolveHostPath(c.hostPath)),
  }));
}

export function testPathReachability(inputPath: string): {
  exists: boolean;
  isDirectory: boolean;
  readable: boolean;
  itemCount: number;
  error?: string;
} {
  try {
    if (!isAllowedHostOrContainerPath(inputPath)) {
      return {
        exists: false,
        isDirectory: false,
        readable: false,
        itemCount: 0,
        error: '路径不在允许范围内（需位于 LIBRARY_ROOT、EXTRA_ROOTS 或 /data/uploads 之下）',
      };
    }
    const resolved = resolveHostPath(inputPath);
    if (!fs.existsSync(resolved)) {
      return { exists: false, isDirectory: false, readable: false, itemCount: 0, error: '目录不存在或尚未挂载' };
    }
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return { exists: true, isDirectory: false, readable: true, itemCount: 0, error: '目标路径不是文件夹' };
    }
    const entries = fs.readdirSync(resolved);
    return {
      exists: true,
      isDirectory: true,
      readable: true,
      itemCount: entries.length,
    };
  } catch (err) {
    return {
      exists: false,
      isDirectory: false,
      readable: false,
      itemCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function listBrowseDirectories(inputPath: string): Array<{ name: string; hostPath: string }> {
  if (!isAllowedHostOrContainerPath(inputPath)) {
    throw new Error('路径不在允许的 NAS 挂载目录范围内');
  }
  const resolved = resolveHostPath(inputPath);
  if (!fs.existsSync(resolved)) return [];
  const entries = fs.readdirSync(resolved, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('@'))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_BROWSE_ENTRIES)
    .map((e) => ({
      name: e.name,
      hostPath: path.posix.join(inputPath.replace(/\/+$/, ''), e.name),
    }));
}

/**
 * 学习资源库根目录：全库唯一。首次访问时若不存在则按环境变量 LIBRARY_ROOT 建默认行，
 * 并顺手把历史遗留的额外 source（例如 /data/uploads）内容收编进 00-inbox 后删除。
 */
export async function getLibraryRoot(): Promise<ResourceSourceConfig> {
  const rows = await query<{
    id: string;
    name: string;
    path: string;
    source_type: 'local_dir' | 'upload';
    enabled: boolean;
    include_types: ResourceKind[];
    last_scanned_at: string | null;
    item_count: number;
  }>('SELECT * FROM resource_sources WHERE id = $1', [LIBRARY_SOURCE_ID]);

  let row = rows[0];
  if (!row) {
    const defaultRoot = getMediaRoot();
    await query(
      `INSERT INTO resource_sources (id, name, path, source_type, enabled, include_types)
       VALUES ($1, '学习资源库', $2, 'local_dir', TRUE, ARRAY['video','audio','pdf','document','text'])
       ON CONFLICT (id) DO UPDATE SET path = EXCLUDED.path`,
      [LIBRARY_SOURCE_ID, defaultRoot]
    );
    row = {
      id: LIBRARY_SOURCE_ID,
      name: '学习资源库',
      path: defaultRoot,
      source_type: 'local_dir',
      enabled: true,
      include_types: ['video', 'audio', 'pdf', 'document', 'text'],
      last_scanned_at: null,
      item_count: 0,
    };
  }

  const resolved = resolveHostPath(row.path);
  // 保证规范目录骨架存在（失败不阻塞：可能根目录尚未挂载）
  try {
    if (fs.existsSync(resolved)) ensureLibrarySkeleton(resolved);
  } catch {
    // ignore
  }

  // 一次性收编历史遗留 source
  try {
    await adoptLegacySources(resolved);
  } catch {
    // ignore
  }

  return {
    id: row.id,
    name: row.name,
    path: row.path,
    resolvedPath: resolved,
    exists: fs.existsSync(resolved),
    sourceType: row.source_type,
    enabled: row.enabled,
    includeTypes: ['video', 'audio', 'pdf', 'document', 'text'],
    lastScannedAt: row.last_scanned_at ? String(row.last_scanned_at) : null,
    itemCount: row.item_count || 0,
  };
}

/** 兼容旧调用：全库只有一个根目录，返回单元素数组 */
export async function getResourceSources(): Promise<ResourceSourceConfig[]> {
  const root = await getLibraryRoot();
  return [root];
}

function copyDirInto(srcDir: string, destDir: string, budget = { left: MAX_ADOPT_COPY_FILES }) {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (budget.left <= 0) return;
    if (entry.name.startsWith('.') || entry.name.startsWith('@')) continue;
    const from = path.join(srcDir, entry.name);
    const to = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirInto(from, to, budget);
      continue;
    }
    if (!entry.isFile() || fs.existsSync(to)) continue;
    try {
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(from, to);
      budget.left -= 1;
    } catch {
      // ignore
    }
  }
}

/** 把除根目录外的历史 source 内容收编进 <ROOT>/00-inbox，然后删除这些行 */
async function adoptLegacySources(rootResolved: string): Promise<void> {
  const legacy = await query<{ id: string; path: string }>(
    'SELECT id, path FROM resource_sources WHERE id <> $1',
    [LIBRARY_SOURCE_ID]
  );
  if (legacy.length === 0) return;

  const inbox = path.join(rootResolved, LIBRARY_DIRS.inbox);
  for (const row of legacy) {
    const srcResolved = resolveHostPath(row.path);
    if (
      fs.existsSync(srcResolved) &&
      path.resolve(srcResolved) !== path.resolve(rootResolved)
    ) {
      copyDirInto(srcResolved, inbox);
    }
    await query('DELETE FROM resource_sources WHERE id = $1', [row.id]);
  }
}
