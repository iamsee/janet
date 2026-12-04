import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';
import { DEFAULT_QUOTA_BYTES, ensureAppUser, getQuotaBytes, getStorageUsage, formatBytes } from '@/lib/tenants';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 当前用户的存储用量与配额 */
export async function GET() {
  const user = await getSessionUser();
  if (!user.userId) {
    return NextResponse.json({ authenticated: false, used: 0, quota: DEFAULT_QUOTA_BYTES, usedText: '0 B', quotaText: formatBytes(DEFAULT_QUOTA_BYTES) });
  }
  await ensureAppUser({ userId: user.userId, email: user.email, name: user.name });
  const [used, quota] = await Promise.all([
    getStorageUsage(user.userId),
    getQuotaBytes(user.userId),
  ]);
  return NextResponse.json({
    authenticated: true,
    userId: user.userId,
    admin: isAdminId(user.userId),
    used,
    quota,
    usedText: formatBytes(used),
    quotaText: formatBytes(quota),
    percent: quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 0,
  });
}
