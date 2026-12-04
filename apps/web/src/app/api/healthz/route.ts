import { NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { getLibraryRoot } from '@/lib/media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const rows = await query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM dict_words');
    const root = await getLibraryRoot();
    return NextResponse.json({
      ok: true,
      dictWords: rows[0]?.cnt ?? 0,
      libraryRoot: root.path,
      libraryRootExists: root.exists,
      libraryItems: root.itemCount,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
