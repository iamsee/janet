import { NextRequest, NextResponse } from 'next/server';
import { getOrExtractDocument } from '@/lib/doc-extractor';
import { requireAdmin } from '@/lib/roles';
import { invalidateCatalogCache, rebuildSystemCatalog } from '@/lib/media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as { extractDocs?: boolean };
  invalidateCatalogCache();
  const items = await rebuildSystemCatalog(true);

  let extractedCount = 0;
  let scannedCount = 0;

  if (body.extractDocs !== false) {
    const docs = items.filter(
      (i) => i.kind === 'pdf' || i.kind === 'document' || i.kind === 'text'
    );
    for (const doc of docs.slice(0, 30)) {
      const res = await getOrExtractDocument(doc.id, doc.absolutePath, doc.title);
      if (res.status === 'ready') extractedCount += 1;
      if (res.isScanned) scannedCount += 1;
    }
  }

  return NextResponse.json({
    ok: true,
    totalItems: items.length,
    extractedDocs: extractedCount,
    scannedDocs: scannedCount,
  });
}
