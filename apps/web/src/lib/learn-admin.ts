import { query } from './db';
import { LEARNING_DAY_MIN_MS, todayInShanghai } from './learn';

export interface AdminLearnRow {
  userId: string;
  label: string;
  effectiveMs: number;
  days: number;
  sessions: number;
}

export interface AdminLearnOverview {
  rows: AdminLearnRow[];
  totals: { users: number; effectiveMs: number; activeToday: number };
}

/** 管理员总览：近 30 天按人聚合（业务事实层，不含页面流量） */
export async function getAdminLearnOverview(): Promise<AdminLearnOverview> {
  const today = todayInShanghai();
  const [rows, todayRows] = await Promise.all([
    query<{
      user_id: string;
      label: string | null;
      effective_ms: string;
      days: string;
      sessions: string;
    }>(
      `SELECT d.user_id,
              COALESCE(NULLIF(u.name, ''), u.email, d.user_id) AS label,
              SUM(d.effective_ms)::text AS effective_ms,
              COUNT(*) FILTER (WHERE d.effective_ms >= $2)::text AS days,
              SUM(d.sessions)::text AS sessions
       FROM learn_daily d
       LEFT JOIN app_users u ON u.user_id = d.user_id
       WHERE d.day >= ($1::date - 29)
       GROUP BY d.user_id, label
       ORDER BY SUM(d.effective_ms) DESC
       LIMIT 20`,
      [today, LEARNING_DAY_MIN_MS]
    ),
    query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM learn_daily WHERE day = $1::date AND effective_ms >= $2`,
      [today, LEARNING_DAY_MIN_MS]
    ),
  ]);

  return {
    rows: rows.map((r) => ({
      userId: r.user_id,
      label: r.label || r.user_id,
      effectiveMs: Number(r.effective_ms) || 0,
      days: Number(r.days) || 0,
      sessions: Number(r.sessions) || 0,
    })),
    totals: {
      users: rows.length,
      effectiveMs: rows.reduce((acc, r) => acc + (Number(r.effective_ms) || 0), 0),
      activeToday: Number(todayRows[0]?.cnt) || 0,
    },
  };
}