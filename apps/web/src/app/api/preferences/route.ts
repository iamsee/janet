import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { getSessionUser, requireSessionUser } from '@/lib/logto';
import { isThemeMode } from '@/lib/theme';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { DEFAULT_PREFERENCES, type PlayerPreferences } from '@/lib/types';

/**
 * 一份 JSONB 存两套设置：播放/字幕偏好 + 跨设备设置（主题）。
 * DB 里是 JSONB，新增键不会影响老客户端（它们只读自己认识的键）。
 * 注意：route.ts 不允许导出非 handler 成员，所以这里不 `export`。
 */
type SyncedPreferences = PlayerPreferences & {
  theme?: 'system' | 'light' | 'dark';
};

/** 允许落库的播放偏好键，直接由默认值推导，避免两处清单漂移 */
const PLAYER_KEYS = new Set(Object.keys(DEFAULT_PREFERENCES));

/**
 * 只保留认识的键并做取值校验：
 *  - 未识别的键丢弃，防止把任意 JSON 塞进 preferences；
 *  - theme 与播放偏好同住这份 JSONB，但类型必须合法。
 */
function pickPatch(body: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === 'theme') {
      if (isThemeMode(value)) patch.theme = value;
      continue;
    }
    if (PLAYER_KEYS.has(key)) patch[key] = value;
  }
  return patch;
}

export async function GET() {
  const user = await getSessionUser();
  if (!user.userId) {
    return NextResponse.json({ preferences: DEFAULT_PREFERENCES, authenticated: false });
  }
  const rows = await query<{ preferences: Partial<SyncedPreferences> | null }>(
    'SELECT preferences FROM user_preferences WHERE user_id = $1',
    [user.userId]
  );
  const preferences: SyncedPreferences = {
    ...DEFAULT_PREFERENCES,
    ...(rows[0]?.preferences || {}),
  };
  return NextResponse.json({ preferences, authenticated: true });
}

export async function PUT(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await request.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    /* 空 body / 非法 JSON 按「没有要写的键」处理，走默认值插入，与旧行为一致 */
  }

  const patch = pickPatch(body);
  // 新行需要完整默认值；已存在的行只做 `||` 合并，绝不覆盖本次没提交的键
  const inserted: SyncedPreferences = {
    ...DEFAULT_PREFERENCES,
    ...(patch as Partial<SyncedPreferences>),
  };

  await query(
    `INSERT INTO user_preferences (user_id, preferences, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       preferences = user_preferences.preferences || $3::jsonb,
       updated_at = NOW()`,
    [auth.user.userId, JSON.stringify(inserted), JSON.stringify(patch)]
  );

  return NextResponse.json({ ok: true, authenticated: true, preferences: inserted });
}
