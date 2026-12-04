import { NextRequest, NextResponse } from 'next/server';
import { getLearnDay } from '@/lib/learn';
import { requireSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const date = request.nextUrl.searchParams.get('date') || '';
  if (!DAY_RE.test(date)) {
    return NextResponse.json({ error: 'invalid date' }, { status: 400 });
  }

  const day = await getLearnDay(auth.user.userId, date);
  return NextResponse.json({ date, day }, { headers: { 'Cache-Control': 'no-store' } });
}