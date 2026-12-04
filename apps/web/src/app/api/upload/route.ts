import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getOrExtractDocument } from '@/lib/doc-extractor';
import { LIBRARY_DIRS, sanitizeEntryName } from '@/lib/library';
import { requireSessionUser } from '@/lib/logto';
import {
  classifyExtension,
  createUserAsset,
  ensureLocalFilePath,
  parseEpisodeInfo,
} from '@/lib/media';
import { S3_BUCKET, contentTypeFor, s3Head, s3PutBuffer, tenantKey } from '@/lib/s3';
import { canStore, ensureAppUser, formatBytes } from '@/lib/tenants';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_DIRS = new Set<string>([
  LIBRARY_DIRS.inbox,
  LIBRARY_DIRS.videoSeries,
  LIBRARY_DIRS.videoSingle,
  LIBRARY_DIRS.audio,
  LIBRARY_DIRS.docPdf,
  LIBRARY_DIRS.docOffice,
  LIBRARY_DIRS.docEbook,
  LIBRARY_DIRS.docText,
]);

function makeUserAssetId(userId: string, s3Key: string): string {
  const base = path.basename(s3Key).replace(/\.[^.]+$/, '');
  const slug = base
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'item';
  const hash = crypto.createHash('sha1').update(`${userId}:${s3Key}`).digest('hex').slice(0, 6);
  return `u-${slug}-${hash}`;
}

/**
 * 上传：直接写 S3 `tenants/<sub>/...`，不落宿主机目录。
 * 配额按 app_users.quota_bytes 校验；超过直接 413，并告知已用/上限。
 */
export async function POST(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const form = await request.formData();
  const file = form.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ error: '请选择要上传的文件' }, { status: 400 });
  }

  const rawName = sanitizeEntryName(path.basename(file.name), 'upload');
  const ext = path.extname(rawName).toLowerCase().replace(/^\./, '');
  const kind = classifyExtension(`.${ext}`);
  if (!kind) {
    return NextResponse.json(
      { error: `不支持的文件格式 (.${ext})，支持 PDF/DOCX/PPTX/XLSX/EPUB/MD/TXT/MP4/MKV/MP3` },
      { status: 400 }
    );
  }

  // 目录由文件类型自动决定，不让用户选择，避免跨用户/跨规范乱放
  const relDir =
    kind === 'video'
      ? LIBRARY_DIRS.videoSingle
      : kind === 'audio'
        ? LIBRARY_DIRS.audio
        : kind === 'pdf'
          ? LIBRARY_DIRS.docPdf
          : kind === 'document'
            ? ext === 'epub'
              ? LIBRARY_DIRS.docEbook
              : LIBRARY_DIRS.docOffice
            : LIBRARY_DIRS.docText;

  await ensureAppUser({
    userId: auth.user.userId,
    email: auth.user.email,
    name: auth.user.name,
  });

  const quota = await canStore(auth.user.userId, file.size);
  if (!quota.ok) {
    return NextResponse.json(
      {
        error: `存储空间不足：已用 ${formatBytes(quota.used)} / 上限 ${formatBytes(quota.quota)}。请清理或联系管理员扩容。`,
        used: quota.used,
        quota: quota.quota,
      },
      { status: 413 }
    );
  }

  // 同名自动加序号，避免覆盖
  let fileName = rawName;
  let s3Key = tenantKey(auth.user.userId, `${relDir}/${fileName}`);
  let seq = 1;
  while (await s3Head(s3Key)) {
    const stem = path.basename(rawName, path.extname(rawName));
    fileName = `${stem} (${seq})${path.extname(rawName)}`;
    s3Key = tenantKey(auth.user.userId, `${relDir}/${fileName}`);
    seq += 1;
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  await s3PutBuffer(s3Key, bytes, contentTypeFor(ext));

  const { title, episodeNumber } = parseEpisodeInfo(fileName, kind);
  const created = await createUserAsset({
    id: makeUserAssetId(auth.user.userId, s3Key),
    ownerId: auth.user.userId,
    s3Key,
    kind,
    title,
    series: '我的上传',
    seriesSlug: 'user-uploads',
    episodeNumber,
    filename: fileName,
    ext,
    sizeBytes: bytes.length,
    visibility: 'private',
  });

  let extractSummary: {
    pageCount: number;
    isScanned: boolean;
    ocrEngine: string | null;
    segmentCount: number;
  } | null = null;

  if (kind === 'pdf' || kind === 'document' || kind === 'text') {
    const localPath = await ensureLocalFilePath(created);
    if (localPath) {
      const extRes = await getOrExtractDocument(created.id, localPath, created.title, { force: true });
      extractSummary = {
        pageCount: extRes.pageCount,
        isScanned: extRes.isScanned,
        ocrEngine: extRes.ocrEngine,
        segmentCount: extRes.segments.length,
      };
      try {
        fs.unlinkSync(localPath);
      } catch {
        /* 缓存文件留给后续阅读 */
      }
    }
  }

  return NextResponse.json({
    ok: true,
    item: created,
    storedPath: `s3://${S3_BUCKET}/${s3Key}`,
    libraryDir: relDir,
    extract: extractSummary,
  });
}
