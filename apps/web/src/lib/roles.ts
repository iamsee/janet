import { NextResponse } from 'next/server';
import { getSessionUser, type SessionUser } from './logto';

/**
 * 管理员识别：先用环境变量（The OliverZ 2026-11-24 决定）。
 * 以后接 Logto roles 时，只需要改这里。
 */
export const ADMIN_USER_IDS = (process.env.ADMIN_USER_ID || '')
  .split(',')
  .map((x) => x.trim())
  .filter(Boolean);

export function isAdminId(userId?: string | null): boolean {
  return Boolean(userId && ADMIN_USER_IDS.includes(userId));
}

export function isAdminUser(user?: SessionUser | null): boolean {
  return Boolean(user?.userId && isAdminId(user.userId));
}

export async function requireAdmin(): Promise<
  { ok: true; user: SessionUser & { userId: string } } | { ok: false; response: NextResponse }
> {
  const user = await getSessionUser();
  if (!user.userId || !user.isAuthenticated) {
    return { ok: false, response: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) };
  }
  if (!isAdminId(user.userId)) {
    return { ok: false, response: NextResponse.json({ error: 'forbidden: admin only' }, { status: 403 }) };
  }
  return { ok: true, user: user as SessionUser & { userId: string } };
}
