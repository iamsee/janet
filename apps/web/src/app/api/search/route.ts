import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { foldOcrText } from '@/lib/doc-extractor';
import { getMediaCatalog } from '@/lib/media';
import { getSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function buildSnippet(text: string, q: string): string {
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx === -1) return text.slice(0, 140);
  const start = Math.max(0, idx - 45);
  const end = Math.min(text.length, idx + q.length + 95);
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '');
}

export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get('q') || '').trim();
  if (!q) {
    return NextResponse.json({ results: [] });
  }

  const foldedQ = foldOcrText(q);
  const user = await getSessionUser();
  const [items, docMatches] = await Promise.all([
    getMediaCatalog(false, { userId: user.userId, admin: isAdminId(user.userId) }),
    query<{
      resource_id: string;
      title: string;
      format: string;
      full_text: string;
      is_scanned: boolean;
    }>(
      `SELECT resource_id, title, format, full_text, is_scanned
       FROM document_extracts
       WHERE status = 'ready' AND (full_text ILIKE $1 OR folded_text ILIKE $2)
       LIMIT 30`,
      [`%${q}%`, `%${foldedQ}%`]
    ),
  ]);

  const itemMap = new Map(items.map((i) => [i.id, i]));
  // 只返回当前用户有权看到的文档，避免搜到别人私有资源正文
  const visibleDocMatches = docMatches.filter((d) => itemMap.has(d.resource_id));
  const docHitMap = new Map(visibleDocMatches.map((d) => [d.resource_id, d]));

  const results: Array<{
    id: string;
    kind: string;
    title: string;
    series: string;
    ext: string;
    matchType: 'filename' | 'content';
    snippet: string;
    isScanned?: boolean;
  }> = [];

  for (const item of items) {
    const qLow = q.toLowerCase();
    if (
      item.title.toLowerCase().includes(qLow) ||
      item.filename.toLowerCase().includes(qLow) ||
      item.series.toLowerCase().includes(qLow)
    ) {
      results.push({
        id: item.id,
        kind: item.kind,
        title: item.title,
        series: item.series,
        ext: item.ext,
        matchType: 'filename',
        snippet: item.filename,
      });
    } else if (docHitMap.has(item.id)) {
      const dm = docHitMap.get(item.id)!;
      results.push({
        id: item.id,
        kind: item.kind,
        title: item.title,
        series: item.series,
        ext: item.ext,
        matchType: 'content',
        snippet: buildSnippet(dm.full_text, q),
        isScanned: dm.is_scanned,
      });
    }
  }

  // Also include extracted documents whose IDs match even if catalog filtered
  for (const dm of visibleDocMatches) {
    if (!results.some((r) => r.id === dm.resource_id) && itemMap.has(dm.resource_id)) {
      const item = itemMap.get(dm.resource_id)!;
      results.push({
        id: item.id,
        kind: item.kind,
        title: item.title,
        series: item.series,
        ext: item.ext,
        matchType: 'content',
        snippet: buildSnippet(dm.full_text, q),
        isScanned: dm.is_scanned,
      });
    }
  }

  return NextResponse.json({ query: q, results: results.slice(0, 50) });
}
