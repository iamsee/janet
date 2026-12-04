import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';
import type { StorageDriver } from './driver';

/**
 * MinIO / S3 兼容驱动（原 `src/lib/s3.ts` 的实现搬到这里）。
 *
 * 两套 endpoint：
 *  - internal：集群内网，服务端读写对象（快、不走公网）
 *  - public：浏览器可直接访问，用于签发 presigned URL
 * 签名必须用 public endpoint 生成，否则浏览器拿到的 URL host 不对会 403。
 */

export const S3_BUCKET = process.env.S3_BUCKET || 'janet-media';

export function createS3Driver(): StorageDriver {
  const endpoint = process.env.S3_ENDPOINT || 'http://localhost:9000';
  const publicEndpoint = process.env.S3_PUBLIC_ENDPOINT || endpoint;
  const region = process.env.S3_REGION || 'us-east-1';
  const accessKeyId = process.env.S3_ACCESS_KEY || 'janet';
  const secretAccessKey = process.env.S3_SECRET_KEY || 'janet-minio';

  const baseConfig = {
    region,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  };

  const internal = new S3Client({ ...baseConfig, endpoint });
  const publicClient = new S3Client({ ...baseConfig, endpoint: publicEndpoint });

  return {
    name: 's3',

    async put(key, body, contentType = 'application/octet-stream', size) {
      if (typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array) {
        const buffer = typeof body === 'string' ? Buffer.from(body) : body;
        await internal.send(
          new PutObjectCommand({
            Bucket: S3_BUCKET,
            Key: key,
            Body: buffer,
            ContentLength: buffer.length,
            ContentType: contentType,
          })
        );
        return;
      }

      if (typeof size !== 'number' || !Number.isFinite(size)) {
        throw new Error(`S3 流式写入必须提供 size（key=${key}）`);
      }
      await internal.send(
        new PutObjectCommand({
          Bucket: S3_BUCKET,
          Key: key,
          Body: body as Readable,
          ContentLength: size,
          ContentType: contentType,
        })
      );
    },

    async get(key) {
      try {
        const res = await internal.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: key }));
        if (!res.Body) return null;
        return {
          stream: res.Body as Readable,
          size: Number(res.ContentLength || 0),
          contentType: res.ContentType,
        };
      } catch {
        return null;
      }
    },

    async head(key) {
      try {
        const res = await internal.send(new HeadObjectCommand({ Bucket: S3_BUCKET, Key: key }));
        return { size: Number(res.ContentLength || 0), contentType: res.ContentType };
      } catch {
        return null;
      }
    },

    async delete(key) {
      try {
        await internal.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: key }));
      } catch {
        // 删除失败不阻塞主流程
      }
    },

    async publicUrl(key) {
      return this.presignGet(key, 7200);
    },

    async presignGet(key, ttlSeconds = 7200) {
      return getSignedUrl(publicClient, new GetObjectCommand({ Bucket: S3_BUCKET, Key: key }), {
        expiresIn: ttlSeconds,
      });
    },
  };
}

/** 当前 s3 配置的桶；保留给需要显式判断的调用方 */
export function s3Bucket(): string {
  return S3_BUCKET;
}
