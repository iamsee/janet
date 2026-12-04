import { NextResponse } from 'next/server';
import { getLearnDaysForExport } from '@/lib/learn';
import { requireSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 导出学习记录（CSV，UTF-8 BOM，Excel 直接打开不乱码） */
export async function GET() {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const days = await getLearnDaysForExport(auth.user.userId);
  const header = 'date,effective_min,listening_min,shadow_min,reading_min,hidden_min,sessions';
  const lines = days.map((d) =>
    [
      d.date,
      d.effectiveMin,
      d.listeningMin,
      d.shadowMin,
      d.readingMin,
      d.hiddenMin,
      d.sessions,
    ].join(',')
  );
  const csv = `\uFEFF${[header, ...lines].join('\n')}\n`;

  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="janet-learning-${new Date()
        .toISOString()
        .slice(0, 10)}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}