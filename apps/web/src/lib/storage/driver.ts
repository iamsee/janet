import type { Readable } from 'node:stream';

/**
 * 对象存储抽象。
 *
 * 只有一个目标：让业务代码不再关心对象落在 MinIO/S3 还是本地磁盘。
 * 现有 `@/lib/s3` 是门面（保持导出名与签名不变），真正的实现由
 * `STORAGE_DRIVER` 选择：
 *
 *  - `local`（默认）：`${DATA_DIR}/objects/<key>` 落盘，走 `/api/objects/...`
 *  - `s3`：MinIO / 任意 S3 兼容服务，presigned URL 直连
 */

export type StoragePutBody = Buffer | Uint8Array | string | Readable;

export interface StorageObjectHead {
  size: number;
  contentType?: string;
}

export interface StorageObjectBody extends StorageObjectHead {
  /** 调用方负责消费/销毁 */
  stream: Readable;
}

export interface StorageDriver {
  readonly name: 'local' | 's3';

  /** body 为流时必须同时给 size（S3 需要 ContentLength） */
  put(key: string, body: StoragePutBody, contentType?: string, size?: number): Promise<void>;

  /** 不存在 / key 非法时返回 null，不抛错 */
  get(key: string): Promise<StorageObjectBody | null>;

  /** 不存在 / key 非法时返回 null，不抛错 */
  head(key: string): Promise<StorageObjectHead | null>;

  /** 删除失败不阻塞主流程 */
  delete(key: string): Promise<void>;

  /** 可直接交给浏览器的地址（local 为相对路径，s3 为 presigned 绝对 URL） */
  publicUrl(key: string): Promise<string>;

  /** 临时下载地址（local 带 HMAC，s3 为 presigned URL） */
  presignGet(key: string, ttlSeconds?: number): Promise<string>;
}

/** 扩展名 → Content-Type（原 s3.ts 中的实现，保持行为不变） */
export function contentTypeFor(ext: string): string {
  const e = ext.toLowerCase().replace(/^\./, '');
  if (e === 'mp4' || e === 'm4v') return 'video/mp4';
  if (e === 'mkv') return 'video/x-matroska';
  if (e === 'webm') return 'video/webm';
  if (e === 'mp3') return 'audio/mpeg';
  if (e === 'm4a') return 'audio/mp4';
  if (e === 'wav') return 'audio/wav';
  if (e === 'pdf') return 'application/pdf';
  if (e === 'vtt') return 'text/vtt; charset=utf-8';
  if (e === 'srt') return 'text/plain; charset=utf-8';
  if (e === 'md') return 'text/markdown; charset=utf-8';
  if (e === 'txt') return 'text/plain; charset=utf-8';
  if (e === 'json') return 'application/json';
  return 'application/octet-stream';
}
