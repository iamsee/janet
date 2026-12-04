import { DEFAULT_PREFERENCES, type PlayerPreferences } from './types';

/**
 * 未登录时的播放偏好镜像。
 *
 * 为什么需要：偏好写入走 `/api/preferences`，未登录会 401；以前直接 return，
 * 于是「改了字号 / 复读次数，刷新就还原」。登录用户存 DB（跨设备），
 * 未登录就存本机 localStorage —— 同一台设备的两次访问至少保持一致。
 */
const GUEST_PREFS_KEY = 'janet.prefs.guest';

const PLAYER_KEYS = Object.keys(DEFAULT_PREFERENCES) as (keyof PlayerPreferences)[];

/** 只接受 PlayerPreferences 里存在的键，脏数据一律丢掉 */
export function readGuestPrefs(): Partial<PlayerPreferences> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(GUEST_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const out: Partial<PlayerPreferences> = {};
    for (const key of PLAYER_KEYS) {
      if (!(key in parsed)) continue;
      // 与原值同类型才采用，避免旧版本残留把控件打挂
      if (typeof parsed[key] === typeof DEFAULT_PREFERENCES[key]) {
        (out as Record<string, unknown>)[key] = parsed[key];
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

export function writeGuestPrefs(next: PlayerPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GUEST_PREFS_KEY, JSON.stringify(next));
  } catch {
    /* 隐私模式下写不进去，忽略即可 */
  }
}
