import { query } from '../db';
import type {
  LearnDayPoint,
  LearnRange,
  LearnRecentSession,
  LearnSummary,
  LearnTopMedia,
  LearnTotals,
  LearnVocab,
  LearnWeekly,
} from '../learn-types';
import { LEARNING_DAY_MIN_MS, rangeStart, resolveDailyGoalMinutes, shiftDay, todayInShanghai } from './goal';

const MS_PER_MINUTE = 60_000;
/** 位置采样点扩成 15 秒块后求并集 */
const COVERAGE_BLOCK_MS = 15_000;
/** 汇总面板的展示上限 */
const MAX_TOP_MEDIA = 6;
const MAX_RECENT_SESSIONS = 8;
/** 连续天数最多回看 420 天 */
const MAX_STREAK_DAYS = 420;
/** 完成度只取前 2 万个位置采样，避免超大用户拖慢查询 */
const MAX_POSITION_SAMPLES = 20_000;
const HOURS_PER_DAY = 24;

export function mapDay(r: {
  day: string;
  listening_ms: string | number;
  shadow_ms: string | number;
  reading_ms: string | number;
  hidden_ms: string | number;
  effective_ms: string | number;
  sessions: number;
}): LearnDayPoint {
  return {
    date: typeof r.day === 'string' ? r.day.slice(0, 10) : new Date(r.day).toISOString().slice(0, 10),
    listeningMin: Math.round(Number(r.listening_ms) / MS_PER_MINUTE),
    shadowMin: Math.round(Number(r.shadow_ms) / MS_PER_MINUTE),
    readingMin: Math.round(Number(r.reading_ms) / MS_PER_MINUTE),
    hiddenMin: Math.round(Number(r.hidden_ms) / MS_PER_MINUTE),
    effectiveMin: Math.round(Number(r.effective_ms) / MS_PER_MINUTE),
    sessions: Number(r.sessions) || 0,
  };
}

/** 从该用户该日的全部会话重算日聚合（幂等，避免部分覆盖） */
export async function recomputeDay(userId: string, day: string) {
  await query(
    `INSERT INTO learn_daily (
        user_id, day, listening_ms, shadow_ms, reading_ms, hidden_ms, content_ms,
        effective_ms, sessions, media_count, lookups, words_saved, first_at, last_at
     )
     SELECT $1, $2::date,
            COALESCE(SUM(listening_ms),0), COALESCE(SUM(shadow_ms),0), COALESCE(SUM(reading_ms),0),
            COALESCE(SUM(hidden_ms),0), COALESCE(SUM(content_ms),0), COALESCE(SUM(effective_ms),0),
            COUNT(*)::int, COUNT(DISTINCT media_id)::int, COALESCE(SUM(lookups),0), COALESCE(SUM(words_saved),0),
            MIN(started_at), MAX(ended_at)
     FROM learn_sessions
     WHERE user_id = $1 AND (started_at AT TIME ZONE 'Asia/Shanghai')::date = $2::date
     ON CONFLICT (user_id, day) DO UPDATE SET
        listening_ms = EXCLUDED.listening_ms,
        shadow_ms = EXCLUDED.shadow_ms,
        reading_ms = EXCLUDED.reading_ms,
        hidden_ms = EXCLUDED.hidden_ms,
        content_ms = EXCLUDED.content_ms,
        effective_ms = EXCLUDED.effective_ms,
        sessions = EXCLUDED.sessions,
        media_count = EXCLUDED.media_count,
        lookups = EXCLUDED.lookups,
        words_saved = EXCLUDED.words_saved,
        first_at = EXCLUDED.first_at,
        last_at = EXCLUDED.last_at`,
    [userId, day]
  );
}

/** 把位置采样点扩成 15 秒块并求并集（毫秒） */
export function unionCoverage(positions: number[], blockMs = COVERAGE_BLOCK_MS): number {
  if (!positions.length) return 0;
  const sorted = [...positions].sort((a, b) => a - b);
  let total = 0;
  let start = sorted[0];
  let end = sorted[0] + blockMs;
  for (let i = 1; i < sorted.length; i++) {
    const p = sorted[i];
    if (p <= end) {
      end = Math.max(end, p + blockMs);
    } else {
      total += end - start;
      start = p;
      end = p + blockMs;
    }
  }
  total += end - start;
  return total;
}

export async function getLearnSummary(userId: string, range: LearnRange): Promise<LearnSummary> {
  const today = todayInShanghai();
  const start = rangeStart(range, today);

  const [dayRows, prevRows, sessionRows, recentRows, hourRows, streakRows, vocabRows, prefRows, weeklyTopRows, weeklyPrevRows, mediaDayRows, docRows] =
    await Promise.all([
      query<{
        day: string;
        listening_ms: string;
        shadow_ms: string;
        reading_ms: string;
        hidden_ms: string;
        content_ms: string;
        effective_ms: string;
        sessions: number;
        media_count: number;
        lookups: string;
        words_saved: string;
      }>(
        `SELECT day::text, listening_ms, shadow_ms, reading_ms, hidden_ms, content_ms, effective_ms,
                sessions, media_count, lookups, words_saved
         FROM learn_daily WHERE user_id = $1 AND day >= $2::date AND day <= $3::date ORDER BY day ASC`,
        [userId, start, today]
      ),
      query<{ total: string }>(
        `SELECT COALESCE(SUM(effective_ms),0)::text AS total FROM learn_daily
         WHERE user_id = $1 AND day >= ($2::date - ($3::date - $2::date)) AND day < $2::date`,
        [userId, start, today]
      ),
      query<{
        media_id: string | null;
        title: string | null;
        effective_ms: string;
        watched_ms: string;
        duration_ms: string;
        sessions: number;
      }>(
        `SELECT media_id, MAX(title) AS title, SUM(effective_ms)::text AS effective_ms,
                SUM(watched_ms)::text AS watched_ms, MAX(duration_ms)::text AS duration_ms,
                COUNT(*)::int AS sessions
         FROM learn_sessions
         WHERE user_id = $1 AND started_at >= $2::timestamptz
         GROUP BY media_id ORDER BY SUM(effective_ms) DESC LIMIT ${MAX_TOP_MEDIA}`,
        [userId, `${start}T00:00:00+08:00`]
      ),
      query<{
        id: string;
        media_id: string | null;
        title: string | null;
        started_at: string;
        effective_ms: string;
        shadow_ms: string;
      }>(
        `SELECT id, media_id, title, started_at::text, effective_ms::text, shadow_ms::text
         FROM learn_sessions WHERE user_id = $1 AND effective_ms > 0
         ORDER BY started_at DESC LIMIT ${MAX_RECENT_SESSIONS}`,
        [userId]
      ),
      query<{ hour: number; cnt: string }>(
        `SELECT EXTRACT(HOUR FROM at AT TIME ZONE 'Asia/Shanghai')::int AS hour, COUNT(*)::text AS cnt
         FROM learn_events
         WHERE user_id = $1 AND kind = 'heartbeat' AND at >= NOW() - INTERVAL '30 days'
         GROUP BY 1 ORDER BY 1`,
        [userId]
      ),
      query<{ day: string; effective_ms: string }>(
        `SELECT day::text, effective_ms FROM learn_daily WHERE user_id = $1 ORDER BY day DESC LIMIT ${MAX_STREAK_DAYS}`,
        [userId]
      ),
      query<{
        words: string;
        weak: string;
        mastered: string;
        patterns: string;
        notes: string;
      }>(
        `SELECT
           (SELECT COUNT(*) FROM user_words WHERE user_id = $1)::text AS words,
           (SELECT COUNT(*) FROM user_words WHERE user_id = $1 AND mastery = 0)::text AS weak,
           (SELECT COUNT(*) FROM user_words WHERE user_id = $1 AND mastery >= 2)::text AS mastered,
           (SELECT COUNT(*) FROM user_patterns WHERE user_id = $1)::text AS patterns,
           (SELECT COUNT(*) FROM subtitle_marks WHERE user_id = $1 AND is_marked = TRUE)::text AS notes`,
        [userId]
      ),
      query<{ preferences: Record<string, unknown> }>(
        'SELECT preferences FROM user_preferences WHERE user_id = $1',
        [userId]
      ),
      query<{ title: string | null; total: string }>(
        `SELECT title, SUM(effective_ms)::text AS total FROM learn_sessions
         WHERE user_id = $1 AND started_at >= ($2::date - 6)::timestamptz
         GROUP BY title ORDER BY SUM(effective_ms) DESC LIMIT 1`,
        [userId, today]
      ),
      query<{ total: string }>(
        `SELECT COALESCE(SUM(effective_ms),0)::text AS total FROM learn_daily
         WHERE user_id = $1 AND day >= ($2::date - 13) AND day <= ($2::date - 7)`,
        [userId, today]
      ),
      // 回看率：同一资源出现在 ≥2 个自然日
      query<{ media_id: string; days: string }>(
        `SELECT media_id, COUNT(DISTINCT (started_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS days
         FROM learn_sessions WHERE user_id = $1 AND media_id IS NOT NULL GROUP BY media_id`,
        [userId]
      ),
      query<{ cnt: string }>(
        `SELECT COUNT(DISTINCT media_id)::text AS cnt FROM learn_sessions
         WHERE user_id = $1 AND kind = 'document' AND reading_ms > 60000`,
        [userId]
      ),
    ]);

  // 完成度：用真实位置样本算区间并集（跳过的段不算，重复观看不重复计）
  const topMediaIds = sessionRows.map((r) => r.media_id).filter((id): id is string => Boolean(id));
  const posRows = topMediaIds.length
    ? await query<{ media_id: string; pos_ms: number }>(
        `SELECT media_id, pos_ms FROM learn_events
         WHERE user_id = $1 AND media_id = ANY($2::text[]) AND pos_ms IS NOT NULL
           AND kind IN ('heartbeat', 'seek')
           AND at >= NOW() - INTERVAL '180 days'
         ORDER BY at ASC LIMIT ${MAX_POSITION_SAMPLES}`,
        [userId, topMediaIds]
      )
    : [];

  const days = dayRows.map(mapDay);
  const todayRow = days.find((d) => d.date === today) ?? null;
  const yesterdayRow = days.find((d) => d.date === shiftDay(today, -1)) ?? null;

  const totals: LearnTotals = dayRows.reduce<LearnTotals>(
    (acc, r) => {
      acc.effectiveMs += Number(r.effective_ms);
      acc.listeningMs += Number(r.listening_ms);
      acc.shadowMs += Number(r.shadow_ms);
      acc.readingMs += Number(r.reading_ms);
      acc.hiddenMs += Number(r.hidden_ms);
      acc.contentMs += Number(r.content_ms);
      acc.sessions += Number(r.sessions) || 0;
      acc.lookups += Number(r.lookups) || 0;
      acc.wordsSaved += Number(r.words_saved) || 0;
      acc.mediaCount += Number(r.media_count) || 0;
      return acc;
    },
    {
      effectiveMs: 0,
      listeningMs: 0,
      shadowMs: 0,
      readingMs: 0,
      hiddenMs: 0,
      contentMs: 0,
      sessions: 0,
      days: 0,
      mediaCount: 0,
      lookups: 0,
      wordsSaved: 0,
    }
  );
  totals.days = days.filter((d) => d.effectiveMin * MS_PER_MINUTE >= LEARNING_DAY_MIN_MS).length;

  // 连续天数：最近一次学习日必须是今天或昨天，否则归零
  // 与 totals.days 用同一口径：先按分钟四舍五入，再比 5 分钟门槛，
  // 否则 4 分 59 秒会被算成「学习日 1 天、连续 0 天」。
  const qualified = streakRows
    .filter((r) => Math.round(Number(r.effective_ms) / MS_PER_MINUTE) * MS_PER_MINUTE >= LEARNING_DAY_MIN_MS)
    .map((r) => (typeof r.day === 'string' ? r.day.slice(0, 10) : new Date(r.day).toISOString().slice(0, 10)));

  let current = 0;
  if (qualified.length) {
    const first = qualified[0];
    const anchor = first === today ? today : first === shiftDay(today, -1) ? first : null;
    if (anchor) {
      let cursor = anchor;
      for (const day of qualified) {
        if (day === cursor) {
          current += 1;
          cursor = shiftDay(cursor, -1);
        } else if (day < cursor) {
          break;
        }
      }
    }
  }
  let longest = 0;
  let run = 0;
  let prevDay: string | null = null;
  for (const day of [...qualified].reverse()) {
    run = prevDay && shiftDay(prevDay, 1) === day ? run + 1 : 1;
    longest = Math.max(longest, run);
    prevDay = day;
  }

  // 位置样本按 15 秒分块合并成并集：快进跳过的段不覆盖，回看也不重复计
  const posByMedia = new Map<string, number[]>();
  for (const row of posRows) {
    if (!row.media_id || row.pos_ms == null) continue;
    const list = posByMedia.get(row.media_id);
    if (list) list.push(Number(row.pos_ms));
    else posByMedia.set(row.media_id, [Number(row.pos_ms)]);
  }
  const topMedia: LearnTopMedia[] = sessionRows.map((r) => {
    const duration = Number(r.duration_ms) || 0;
    const watched = Number(r.watched_ms) || 0;
    const union = unionCoverage(posByMedia.get(r.media_id || '') || []);
    const covered = union > 0 ? union : watched;
    return {
      mediaId: r.media_id || '',
      title: r.title || '未命名资源',
      effectiveMs: Number(r.effective_ms) || 0,
      sessions: Number(r.sessions) || 0,
      completion: duration > 0 ? Math.min(1, covered / duration) : 0,
    };
  });

  const recent: LearnRecentSession[] = recentRows.map((r) => ({
    id: r.id,
    mediaId: r.media_id,
    title: r.title || '未命名资源',
    startedAt: r.started_at,
    effectiveMs: Number(r.effective_ms) || 0,
    mode: Number(r.shadow_ms) > 0 ? 'shadow' : 'listen',
  }));

  const hours = Array.from({ length: HOURS_PER_DAY }, () => 0);
  for (const h of hourRows) {
    const idx = Number(h.hour);
    if (idx >= 0 && idx < HOURS_PER_DAY) hours[idx] = Number(h.cnt) || 0;
  }

  const vocabRow = vocabRows[0];
  const vocab: LearnVocab = {
    words: Number(vocabRow?.words) || 0,
    weak: Number(vocabRow?.weak) || 0,
    mastered: Number(vocabRow?.mastered) || 0,
    patterns: Number(vocabRow?.patterns) || 0,
    notes: Number(vocabRow?.notes) || 0,
  };

  const weeklyDays = days.filter((d) => d.date >= shiftDay(today, -6));
  const weeklyMs = weeklyDays.reduce((acc, d) => acc + d.effectiveMin * MS_PER_MINUTE, 0);
  const weeklyPrev = Number(weeklyPrevRows[0]?.total) || 0;
  const weekly: LearnWeekly = {
    effectiveMs: weeklyMs,
    days: weeklyDays.filter((d) => d.effectiveMin > 0).length,
    topTitle: weeklyTopRows[0]?.title || null,
    // 跟读占比 = 跟读 / (听力 + 跟读)，落在 0–1，避免「跟读密度 1077%」这种读数
    shadowRatio:
      totals.listeningMs + totals.shadowMs > 0
        ? Math.round((totals.shadowMs / (totals.listeningMs + totals.shadowMs)) * 100) / 100
        : 0,
    deltaPct: weeklyPrev > 0 ? Math.round(((weeklyMs - weeklyPrev) / weeklyPrev) * 100) : null,
  };

  const mediaWithDays = mediaDayRows.length;
  const revisited = mediaDayRows.filter((r) => Number(r.days) >= 2).length;
  const revisitRate = mediaWithDays > 0 ? revisited / mediaWithDays : 0;
  const readingMedia = Number(docRows[0]?.cnt) || 0;

  const prevTotal = Number(prevRows[0]?.total) || 0;
  const deltaPct = prevTotal > 0 ? Math.round(((totals.effectiveMs - prevTotal) / prevTotal) * 100) : null;

  const goalMinutesPerDay = resolveDailyGoalMinutes(prefRows[0]?.preferences);

  return {
    range,
    today: todayRow,
    yesterday: yesterdayRow,
    days,
    totals,
    previous: { effectiveMs: prevTotal, deltaPct },
    streak: { current, longest },
    topMedia,
    recent,
    hours,
    vocab,
    weekly,
    revisitRate,
    readingMedia,
    goalMinutesPerDay,
    updating: false,
  };
}

export async function getLearnDay(userId: string, day: string): Promise<LearnDayPoint | null> {
  const rows = await query<{
    day: string;
    listening_ms: string;
    shadow_ms: string;
    reading_ms: string;
    hidden_ms: string;
    effective_ms: string;
    sessions: number;
  }>(
    `SELECT day::text, listening_ms, shadow_ms, reading_ms, hidden_ms, effective_ms, sessions
     FROM learn_daily WHERE user_id = $1 AND day = $2::date`,
    [userId, day]
  );
  return rows[0] ? mapDay(rows[0]) : null;
}

export async function getLearnDaysForExport(userId: string): Promise<LearnDayPoint[]> {
  const rows = await query<{
    day: string;
    listening_ms: string;
    shadow_ms: string;
    reading_ms: string;
    hidden_ms: string;
    effective_ms: string;
    sessions: number;
  }>(
    `SELECT day::text, listening_ms, shadow_ms, reading_ms, hidden_ms, effective_ms, sessions
     FROM learn_daily WHERE user_id = $1 ORDER BY day ASC`,
    [userId]
  );
  return rows.map(mapDay);
}

export async function clearLearnData(userId: string): Promise<void> {
  await query('DELETE FROM learn_events WHERE user_id = $1', [userId]);
  await query('DELETE FROM learn_sessions WHERE user_id = $1', [userId]);
  await query('DELETE FROM learn_daily WHERE user_id = $1', [userId]);
}
