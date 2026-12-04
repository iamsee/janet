import { NextRequest, NextResponse } from 'next/server';
import { requireSessionUser } from '@/lib/logto';
import { getLearnSummaryForRange } from '@/server/services/learn-stats';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const summary = await getLearnSummaryForRange(
    auth.user.userId,
    request.nextUrl.searchParams.get('range')
  );
  return NextResponse.json(summary, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
