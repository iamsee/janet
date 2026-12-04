import type { LearnRange } from '../learn-types';

/** Asia/Shanghai 的「今天」，YYYY-MM-DD */
export function todayInShanghai(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
}

export function shiftDay(day: string, deltaDays: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/** 学习日的判定门槛：有效时长 ≥ 5 分钟 */
export const LEARNING_DAY_MIN_MS = 5 * 60 * 1000;

/** 每日目标：未设置/setup 异常时的默认值与合法区间（分钟） */
export const DEFAULT_DAILY_GOAL_MINUTES = 30;
export const MIN_DAILY_GOAL_MINUTES = 5;
export const MAX_DAILY_GOAL_MINUTES = 600;

/** 用户偏好里的每日目标（分钟），越界或非法时回落默认值 */
export function resolveDailyGoalMinutes(preferences: unknown): number {
  const pref = preferences as { dailyGoalMinutes?: unknown } | null | undefined;
  const raw = pref?.dailyGoalMinutes;
  return typeof raw === 'number' && raw > 0
    ? Math.min(MAX_DAILY_GOAL_MINUTES, Math.round(raw))
    : DEFAULT_DAILY_GOAL_MINUTES;
}

/** 区间起点：周 = 本周一，月 = 当月 1 日，年 = 365 天前 */
export function rangeStart(range: LearnRange, today: string): string {
  if (range === 'week') {
    const d = new Date(`${today}T00:00:00Z`);
    const dow = d.getUTCDay(); // 0=周日
    const back = dow === 0 ? 6 : dow - 1;
    return shiftDay(today, -back);
  }
  if (range === 'month') return `${today.slice(0, 7)}-01`;
  return shiftDay(today, -364);
}
