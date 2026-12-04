import { query } from '../db';
import type { LearnCollectPayload } from '../learn-types';
import { recomputeDay } from './daily';
import { foldEvents, type EventRow } from './events';

/** 按全量事件重算一个会话，并把两端所在的学习日都重算（幂等） */
export async function recomputeSession(
  userId: string,
  sessionId: string,
  payload: LearnCollectPayload
) {
  const events = await query<EventRow>(
    `SELECT kind, at, pos_ms, dur_ms, rate, shadow, state, payload
     FROM learn_events WHERE session_id = $1 AND user_id = $2 ORDER BY at ASC`,
    [sessionId, userId]
  );
  if (!events.length) return;

  const folded = foldEvents(events);
  const startedAt = events[0].at;
  const endedAt = events[events.length - 1].at;
  const firstPayload = (events[0].payload || {}) as Record<string, unknown>;
  const title =
    (payload.title as string) ||
    (typeof firstPayload.title === 'string' ? (firstPayload.title as string) : null) ||
    null;
  const kind = payload.kind || 'video';
  const source = payload.source || 'web';

  await query(
    `INSERT INTO learn_sessions (
        id, user_id, media_id, title, kind, started_at, ended_at,
        listening_ms, shadow_ms, reading_ms, hidden_ms, content_ms, watched_ms, duration_ms,
        effective_ms, avg_rate, max_pos_ms, lookups, words_saved, repeats, source, app_version, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,NOW())
     ON CONFLICT (id) DO UPDATE SET
        media_id = EXCLUDED.media_id,
        title = COALESCE(EXCLUDED.title, learn_sessions.title),
        kind = EXCLUDED.kind,
        started_at = LEAST(learn_sessions.started_at, EXCLUDED.started_at),
        ended_at = GREATEST(learn_sessions.ended_at, EXCLUDED.ended_at),
        listening_ms = EXCLUDED.listening_ms,
        shadow_ms = EXCLUDED.shadow_ms,
        reading_ms = EXCLUDED.reading_ms,
        hidden_ms = EXCLUDED.hidden_ms,
        content_ms = EXCLUDED.content_ms,
        watched_ms = EXCLUDED.watched_ms,
        duration_ms = EXCLUDED.duration_ms,
        effective_ms = EXCLUDED.effective_ms,
        avg_rate = EXCLUDED.avg_rate,
        max_pos_ms = EXCLUDED.max_pos_ms,
        lookups = EXCLUDED.lookups,
        words_saved = EXCLUDED.words_saved,
        repeats = EXCLUDED.repeats,
        source = EXCLUDED.source,
        app_version = EXCLUDED.app_version,
        updated_at = NOW()`,
    [
      sessionId,
      userId,
      payload.mediaId || null,
      title,
      kind,
      startedAt.toISOString(),
      endedAt.toISOString(),
      folded.listeningMs,
      folded.shadowMs,
      folded.readingMs,
      folded.hiddenMs,
      folded.contentMs,
      folded.watchedMs,
      folded.durationMs,
      folded.effectiveMs,
      folded.avgRate,
      folded.maxPosMs,
      folded.lookups,
      folded.wordsSaved,
      folded.repeats,
      source,
      payload.appVersion || null,
    ]
  );

  // 会话可能跨零点：两端所在的学习日都重算
  const days = new Set<string>();
  for (const d of [startedAt, endedAt]) {
    days.add(d.toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }));
  }
  for (const day of days) await recomputeDay(userId, day);
}
