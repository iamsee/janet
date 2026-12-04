import { query } from './db';
import type { SessionUser } from './logto';

/** 默认配额 2 GiB（1G 只够 3–5 集 720p，2026-11-24 定） */
export const DEFAULT_QUOTA_BYTES = 2 * 1024 * 1024 * 1024;

export interface AppUserRow {
  user_id: string;
  email: string | null;
  name: string | null;
  role: string;
  quota_bytes: string | number;
  created_at: string;
}

/** 首次登录/首次上传时建租户行，不阻塞主流程 */
export async function ensureAppUser(user: {
  userId: string;
  email?: string | null;
  name?: string | null;
}): Promise<AppUserRow> {
  const rows = await query<AppUserRow>(
    `INSERT INTO app_users (user_id, email, name, last_seen_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (user_id) DO UPDATE
       SET email = COALESCE(EXCLUDED.email, app_users.email),
           name = COALESCE(EXCLUDED.name, app_users.name),
           last_seen_at = NOW()
     RETURNING user_id, email, name, role, quota_bytes, created_at`,
    [user.userId, user.email ?? null, user.name ?? null]
  );
  return rows[0];
}

export async function getAppUser(userId: string): Promise<AppUserRow | null> {
  const rows = await query<AppUserRow>(
    'SELECT user_id, email, name, role, quota_bytes, created_at FROM app_users WHERE user_id = $1',
    [userId]
  );
  return rows[0] ?? null;
}

export async function getQuotaBytes(userId: string): Promise<number> {
  const rows = await query<{ quota_bytes: string }>(
    'SELECT quota_bytes FROM app_users WHERE user_id = $1',
    [userId]
  );
  return Number(rows[0]?.quota_bytes || DEFAULT_QUOTA_BYTES);
}

export async function getStorageUsage(userId: string): Promise<number> {
  const rows = await query<{ used: string }>(
    'SELECT COALESCE(SUM(size_bytes), 0)::text AS used FROM media_assets WHERE owner_id = $1',
    [userId]
  );
  return Number(rows[0]?.used || 0);
}

export async function getStorageUsageAll(): Promise<Record<string, number>> {
  const rows = await query<{ owner_id: string; used: string }>(
    'SELECT owner_id, COALESCE(SUM(size_bytes),0)::text AS used FROM media_assets GROUP BY owner_id'
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[r.owner_id] = Number(r.used);
  return out;
}

export async function canStore(userId: string, addBytes: number): Promise<{
  ok: boolean;
  used: number;
  quota: number;
}> {
  const [used, quota] = await Promise.all([getStorageUsage(userId), getQuotaBytes(userId)]);
  return { ok: used + addBytes <= quota, used, quota };
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export type { SessionUser };
