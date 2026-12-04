import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { getStorageDriver, storageDriverName } from './storage';

/**
 * 对象存储门面（保持历史导出名与签名不变）。
 *
 * 实际实现由 `STORAGE_DRIVER` 决定：
 *  - `local`（默认）：`${DATA_DIR}/objects/<key>` + `/api/objects/...`
 *  - `s3`：MinIO / 任意 S3 兼容服务
 *
 * 业务代码不需要感知驱动差异；`presignGetUrl` 在 local 下返回站点内相对路径，
 * 可以直接用于 302 Redirect / <video src>。
 */

export { S3_BUCKET } from './storage/s3-driver';
export { contentTypeFor } from './storage/driver';
export { storageDriverName };

export const SYSTEM_PREFIX = 'system/';

export function systemKey(relativePath: string): string {
  return SYSTEM_PREFIX + relativePath.replace(/^\/+/, '').split('\\').join('/');
}

export function tenantKey(userId: string, relativePath: string): string {
  return `tenants/${userId.replace(/[^a-zA-Z0-9_-]/g, '_')}/` + relativePath.replace(/^\/+/, '').split('\\').join('/');
}

/** 浏览器可直接使用的临时下载地址（默认 2 小时） */
export async function presignGetUrl(key: string, expiresSec = 7200): Promise<string> {
  return getStorageDriver().presignGet(key, expiresSec);
}

export async function s3Head(key: string): Promise<{ size: number; contentType?: string } | null> {
  return getStorageDriver().head(key);
}

export async function s3GetText(key: string, maxBytes = 8 * 1024 * 1024): Promise<string | null> {
  const object = await getStorageDriver().get(key);
  if (!object) return null;
  if (object.size > maxBytes) {
    object.stream.destroy();
    return null;
  }

  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of object.stream as AsyncIterable<Uint8Array>) {
      total += chunk.length;
      if (total > maxBytes) {
        object.stream.destroy();
        return null;
      }
      chunks.push(Buffer.from(chunk));
    }
  } catch {
    object.stream.destroy();
    return null;
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function s3PutFile(
  key: string,
  filePath: string,
  contentType = 'application/octet-stream'
): Promise<void> {
  const size = fs.statSync(filePath).size;
  await getStorageDriver().put(key, fs.createReadStream(filePath), contentType, size);
}

export async function s3PutBuffer(
  key: string,
  body: Buffer,
  contentType = 'application/octet-stream'
): Promise<void> {
  await getStorageDriver().put(key, body, contentType, body.length);
}

export async function s3Delete(key: string): Promise<void> {
  try {
    await getStorageDriver().delete(key);
  } catch {
    // 删除失败不阻塞主流程
  }
}

/** 把对象落到本地临时文件（给 ffmpeg / OCR 用），返回路径；调用方负责删除 */
export async function s3DownloadToFile(key: string, destPath: string): Promise<string> {
  const object = await getStorageDriver().get(key);
  if (!object) throw new Error('empty body');
  await pipeline(object.stream as Readable, fs.createWriteStream(destPath));
  return destPath;
}
