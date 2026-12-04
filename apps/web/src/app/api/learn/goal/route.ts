import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { MAX_DAILY_GOAL_MINUTES, MIN_DAILY_GOAL_MINUTES } from '@/lib/learn';
import { requireSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 每日学习目标（分钟）。
 * 单独一个接口，只合并 dailyGoalMinutes 一个键——
 * 走 /api/preferences 会把播放器偏好整包覆盖成默认值。
 */
export async function PUT(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as { minutes?: number };
  const minutes = Math.round(Number(body.minutes));
  if (
    !Number.isFinite(minutes) ||
    minutes < MIN_DAILY_GOAL_MINUTES ||
    minutes > MAX_DAILY_GOAL_MINUTES
  ) {
    return NextResponse.json(
      { error: `minutes must be ${MIN_DAILY_GOAL_MINUTES}–${MAX_DAILY_GOAL_MINUTES}` },
      { status: 400 }
    );
  }

  await query(
    `INSERT INTO user_preferences (user_id, preferences, updated_at)
     VALUES ($1, jsonb_build_object('dailyGoalMinutes', $2::int), NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       preferences = user_preferences.preferences || jsonb_build_object('dailyGoalMinutes', $2::int),
       updated_at = NOW()`,
    [auth.user.userId, minutes]
  );

  return NextResponse.json({ ok: true, dailyGoalMinutes: minutes });
}