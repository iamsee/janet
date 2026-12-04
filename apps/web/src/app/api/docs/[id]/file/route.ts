import fs from 'node:fs';
import { NextRequest, NextResponse } from 'next/server';
import { getMediaForViewer } from '@/lib/media';
import { getSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';
import { presignGetUrl, s3Head } from '@/lib/s3';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MIME_MAP: Record<string, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  epub: 'application/epub+zip',
};

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const user = await getSessionUser();
  const item = await getMediaForViewer(id, { userId: user.userId, admin: isAdminId(user.userId) });
  if (!item) {
    return NextResponse.json({ error: 'File not found' }, { status: 404 });
  }

  if (item.s3Key) {
    const head = await s3Head(item.s3Key);
    if (head) {
      const url = await presignGetUrl(item.s3Key, 7200);
      return NextResponse.redirect(url, 302);
    }
  }

  if (!fs.existsSync(item.absolutePath)) {
    return NextResponse.json({ error: 'File not found' }, { status: 404 });
  }

  const buf = fs.readFileSync(item.absolutePath);
  const contentType = MIME_MAP[item.ext.toLowerCase()] || 'application/octet-stream';
  return new NextResponse(buf, {
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(buf.length),
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(item.filename)}`,
      'Cache-Control': 'private, max-age=3600',
    },
  });
}
