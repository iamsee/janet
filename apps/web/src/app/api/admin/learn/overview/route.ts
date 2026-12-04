import { NextResponse } from 'next/server';
import { getAdminLearnOverview } from '@/lib/learn-admin';
import { requireAdmin } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 管理员总览：近 30 天每人有效时长 / 学习日 / 会话数 */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const overview = await getAdminLearnOverview();
  return NextResponse.json(overview, { headers: { 'Cache-Control': 'no-store' } });
}