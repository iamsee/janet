import { NextResponse } from 'next/server';
import { clearLearnData } from '@/lib/learn';
import { requireSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 清除本人学习记录（事件 + 会话 + 日聚合）。不可恢复。 */
export async function DELETE() {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  await clearLearnData(auth.user.userId);
  return NextResponse.json({ ok: true });
}