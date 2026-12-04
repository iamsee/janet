import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

/**
 * 本地磁盘对象存储。
 *
 * 落盘位置：`${DATA_DIR}/objects/<key>`；`DATA_DIR` 与站点其它缓存一致
 * （compose 里是 `/data` 挂载卷）。
 *
 * 安全约束：
 *  - key 一律先做 posix 规范化，任何 `..` 段直接拒绝（不靠上层路由兜底）；
 *  - 规范化后的绝对路径必须仍在 objects 根目录下，防符号链接/拼接绕过；
 *  - 对外地址是 `/api/objects/<encoded>`，配置了 `STORAGE_SIGNING_SECRET`
 *    时附带 `exp` + HMAC `sig`，避免裸 key 被枚举。
 */

export const OBJECTS_DIR_NAME = 'objects';
export const OBJECTS_URL_PREFIX = '/api/objects/';

export function objectsRoot(): string {
  return path.resolve(process.env.DATA_DIR || '/data', OBJECTS_DIR_NAME);
}

/**
 * 校验并规范化对象 key。
 * 返回 null 表示非法（绝对路径 / 目录穿越 / 空 key / NUL）。
 */
export function normalizeObjectKey(key: string): string | null {
  if (typeof key !== 'string') return null;
  if (!key || key.includes('\0')) return null;

  // 统一分隔符；Windows 反斜杠不能当转义绕过
  const raw = key.trim().replace(/\\/g, '/');
  if (!raw || raw.startsWith('/')) return null;
  // 任意一段是 `..` 即拒绝（normalize 之后再判一次，双保险）
  if (raw.split('/').some((seg) => seg === '..')) return null;

  const normalized = path.posix.normalize(raw);
  if (!normalized || normalized === '.' || normalized === '..') return null;
  if (normalized.startsWith('../') || normalized.includes('/../')) return null;
  if (path.posix.isAbsolute(normalized)) return null;

  const root = objectsRoot();
  const resolved = path.resolve(root, normalized);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;

  return normalized;
}

/** key → 绝对路径；非法返回 null */
export function resolveObjectPath(key: string): { key: string; absolutePath: string } | null {
  const normalized = normalizeObjectKey(key);
  if (!normalized) return null;
  return { key: normalized, absolutePath: path.resolve(objectsRoot(), normalized) };
}

function signingSecret(): string {
  return process.env.STORAGE_SIGNING_SECRET || '';
}

function signKey(key: string, expiresAt: number): string {
  return crypto
    .createHmac('sha256', signingSecret())
    .update(`${key}\n${expiresAt}`)
    .digest('base64url');
}

/** 浏览器可直接用的对象地址；配置签名密钥时带 exp/sig */
export function localObjectUrl(key: string, ttlSeconds = 7200): string {
  const normalized = normalizeObjectKey(key);
  if (!normalized) throw new Error(`非法对象 key: ${key}`);
  const pathname =
    OBJECTS_URL_PREFIX + normalized.split('/').map((seg) => encodeURIComponent(seg)).join('/');
  if (!signingSecret()) return pathname;

  const ttl = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? Math.floor(ttlSeconds) : 7200;
  const expiresAt = Math.floor(Date.now() / 1000) + ttl;
  const sig = signKey(normalized, expiresAt);
  return `${pathname}?exp=${expiresAt}&sig=${encodeURIComponent(sig)}`;
}

/** 校验 `exp` + `sig`；未配置密钥时始终返回 false（由 session 兜底） */
export function verifyLocalObjectSignature(
  key: string,
  expiresAtRaw: string | number | null,
  sig: string | null
): boolean {
  const secret = signingSecret();
  if (!secret || !sig) return false;
  const expiresAt = Number(expiresAtRaw);
  if (!Number.isFinite(expiresAt) || expiresAt < Math.floor(Date.now() / 1000)) return false;
  const normalized = normalizeObjectKey(key);
  if (!normalized) return false;

  const expected = Buffer.from(signKey(normalized, expiresAt));
  const actual = Buffer.from(sig);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export type LocalReadResult =
  | {
      kind: 'ok';
      status: 200 | 206;
      stream: fs.ReadStream;
      totalBytes: number;
      contentLength: number;
      range: { start: number; end: number } | null;
    }
  | { kind: 'invalid_key' }
  | { kind: 'not_found' }
  | { kind: 'range_not_satisfiable'; totalBytes: number };

/**
 * 读取对象的核心逻辑（路由与冒烟测试共用），支持单段 Range。
 * 目录穿越在这里被拦成 `invalid_key`，路由映射 400。
 */
export async function readLocalObject(
  key: string,
  rangeHeader?: string | null
): Promise<LocalReadResult> {
  const resolved = resolveObjectPath(key);
  if (!resolved) return { kind: 'invalid_key' };

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(resolved.absolutePath);
  } catch {
    return { kind: 'not_found' };
  }
  if (!stat.isFile()) return { kind: 'not_found' };

  const total = stat.size;
  if (!rangeHeader) {
    return {
      kind: 'ok',
      status: 200,
      stream: fs.createReadStream(resolved.absolutePath),
      totalBytes: total,
      contentLength: total,
      range: null,
    };
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) return { kind: 'range_not_satisfiable', totalBytes: total };

  const [, startRaw, endRaw] = match;
  let start: number;
  let end: number;
  if (!startRaw && !endRaw) return { kind: 'range_not_satisfiable', totalBytes: total };
  if (!startRaw) {
    // bytes=-N：最后 N 字节
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) {
      return { kind: 'range_not_satisfiable', totalBytes: total };
    }
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(startRaw);
    end = endRaw ? Number(endRaw) : total - 1;
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= total ||
    start > end
  ) {
    return { kind: 'range_not_satisfiable', totalBytes: total };
  }
  end = Math.min(end, total - 1);

  return {
    kind: 'ok',
    status: 206,
    stream: fs.createReadStream(resolved.absolutePath, { start, end }),
    totalBytes: total,
    contentLength: end - start + 1,
    range: { start, end },
  };
}

export function createLocalDriver(): import('./driver').StorageDriver {
  return {
    name: 'local',

    async put(key, body, _contentType, _size) {
      const resolved = resolveObjectPath(key);
      if (!resolved) throw new Error(`非法对象 key: ${key}`);
      await fs.promises.mkdir(path.dirname(resolved.absolutePath), { recursive: true });

      if (typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array) {
        await fs.promises.writeFile(resolved.absolutePath, body);
        return;
      }
      await pipeline(body as Readable, fs.createWriteStream(resolved.absolutePath));
    },

    async get(key) {
      const resolved = resolveObjectPath(key);
      if (!resolved) return null;
      try {
        const stat = await fs.promises.stat(resolved.absolutePath);
        if (!stat.isFile()) return null;
        return {
          stream: fs.createReadStream(resolved.absolutePath),
          size: stat.size,
        };
      } catch {
        return null;
      }
    },

    async head(key) {
      const resolved = resolveObjectPath(key);
      if (!resolved) return null;
      try {
        const stat = await fs.promises.stat(resolved.absolutePath);
        if (!stat.isFile()) return null;
        return { size: stat.size };
      } catch {
        return null;
      }
    },

    async delete(key) {
      const resolved = resolveObjectPath(key);
      if (!resolved) return;
      try {
        await fs.promises.unlink(resolved.absolutePath);
      } catch {
        // 删除失败不阻塞主流程
      }
    },

    async publicUrl(key) {
      return localObjectUrl(key, 7200);
    },

    async presignGet(key, ttlSeconds = 7200) {
      return localObjectUrl(key, ttlSeconds);
    },
  };
}
