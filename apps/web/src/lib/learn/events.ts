import { query } from '../db';
import type { LearnCollectPayload, LearnEventInput } from '../learn-types';
import { recomputeSession } from './sessions';

/** 权重：跟读是产出型动作，泛听是背景音 */
export const WEIGHT_SHADOW = 1.2;
export const WEIGHT_HIDDEN = 0.4;

/** 单次心跳最多折 30 秒 */
const TICK_CAP_MS = 30_000;
/** 超过 90 秒的空档视为离开，切分会话 */
export const SESSION_GAP_LIMIT_MS = 90_000;
/** 位置增量超过 120 秒视为拖动，不算内容推进 */
const CONTENT_JUMP_LIMIT_MS = 120_000;
/** 暂停态下 15 秒内有过查词/笔记/复读才算精读 */
const INTERACTION_WINDOW_MS = 15_000;

/** 单批最多接收的事件数 / 会话 ID 最大长度 */
const MAX_BATCH_EVENTS = 50;
const MAX_SESSION_ID_LEN = 64;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isoOrNow(at?: number, serverNow = Date.now()): Date {
  if (!at) return new Date(serverNow);
  // 客户端时钟偏差超过 5 分钟时以服务器时间为准
  if (Math.abs(serverNow - at) > 5 * 60 * 1000) return new Date(serverNow);
  return new Date(at);
}

function safeId(id?: string): string {
  return id && UUID_RE.test(id) ? id : crypto.randomUUID();
}

export interface EventRow {
  kind: string;
  at: Date;
  pos_ms: number | null;
  dur_ms: number | null;
  rate: number | null;
  shadow: boolean;
  state: string | null;
  payload: Record<string, unknown> | null;
}

/** 纯函数：把会话事件折成四个时间桶（导出便于单测） */
export function foldEvents(events: EventRow[]) {
  const out = {
    listeningMs: 0,
    shadowMs: 0,
    readingMs: 0,
    hiddenMs: 0,
    contentMs: 0,
    watchedMs: 0,
    effectiveMs: 0,
    avgRate: 0,
    maxPosMs: 0,
    durationMs: 0,
    lookups: 0,
    wordsSaved: 0,
    repeats: 0,
  };
  let rateWeighted = 0;
  let playingMs = 0;
  let lastInteractionAt = 0;

  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.kind === 'lookup' || e.kind === 'note' || e.kind === 'repeat' || e.kind === 'save_word') {
      lastInteractionAt = e.at.getTime();
    }
    if (e.kind === 'lookup') out.lookups += 1;
    if (e.kind === 'save_word') out.wordsSaved += 1;
    if (e.kind === 'repeat') out.repeats += 1;
    if (e.pos_ms != null) out.maxPosMs = Math.max(out.maxPosMs, e.pos_ms);
    if (e.dur_ms != null) out.durationMs = Math.max(out.durationMs, e.dur_ms);

    const prev = events[i - 1];
    if (!prev) continue;
    const gap = e.at.getTime() - prev.at.getTime();
    if (gap <= 0 || gap > SESSION_GAP_LIMIT_MS) continue;
    const dt = Math.min(gap, TICK_CAP_MS);
    const state = prev.state || 'paused';

    if (state === 'reading') {
      out.readingMs += dt;
    } else if (state === 'playing') {
      if (prev.shadow) out.shadowMs += dt;
      else out.listeningMs += dt;
      playingMs += dt;
      rateWeighted += dt * (prev.rate && prev.rate > 0 ? prev.rate : 1);
      if (prev.pos_ms != null && e.pos_ms != null) {
        const delta = e.pos_ms - prev.pos_ms;
        if (delta > 0 && delta <= CONTENT_JUMP_LIMIT_MS) {
          out.contentMs += delta;
          out.watchedMs += delta;
        }
      }
    } else if (state === 'hidden') {
      out.hiddenMs += dt;
    } else {
      // 暂停态：只有 15 秒内发生过查词 / 笔记 / 复读才算精读，纯挂机不计
      const interacted =
        lastInteractionAt > 0 && prev.at.getTime() - lastInteractionAt <= INTERACTION_WINDOW_MS;
      if (interacted) out.readingMs += dt;
    }
  }

  out.avgRate = playingMs > 0 ? rateWeighted / playingMs : 1;
  out.effectiveMs = Math.round(
    out.listeningMs + out.shadowMs * WEIGHT_SHADOW + out.readingMs + out.hiddenMs * WEIGHT_HIDDEN
  );
  if (out.durationMs > 0) out.watchedMs = Math.min(out.watchedMs, out.durationMs);
  return out;
}

/**
 * 写入一批事件并重算受影响的会话 / 日聚合。
 * 幂等：事件 ID 冲突直接忽略；会话永远按全量事件重算，重复提交不会翻倍。
 */
export async function recordLearnEvents(
  userId: string,
  payload: LearnCollectPayload
): Promise<{ accepted: number; sessionId: string }> {
  const sessionId =
    String(payload.sessionId || '').slice(0, MAX_SESSION_ID_LEN) || crypto.randomUUID();
  const events = (Array.isArray(payload.events) ? payload.events : []).slice(0, MAX_BATCH_EVENTS);
  if (!events.length) return { accepted: 0, sessionId };

  const serverNow = Date.now();
  const rows = events
    .filter((e) => typeof e.kind === 'string' && e.kind.length <= 40)
    .map((e: LearnEventInput) => {
      const at = isoOrNow(e.at, serverNow);
      return {
        id: safeId(e.id),
        kind: e.kind,
        at,
        posMs: num(e.posMs) === null ? null : Math.max(0, Math.round(num(e.posMs) as number)),
        durMs: num(e.durMs) === null ? null : Math.max(0, Math.round(num(e.durMs) as number)),
        rate: num(e.rate),
        cueIndex: num(e.cueIndex) === null ? null : Math.round(num(e.cueIndex) as number),
        shadow: Boolean(e.shadow),
        state:
          e.state === 'playing' || e.state === 'paused' || e.state === 'hidden' || e.state === 'reading'
            ? e.state
            : null,
        payload: e.payload && typeof e.payload === 'object' ? e.payload : {},
      };
    });

  if (!rows.length) return { accepted: 0, sessionId };

  let accepted = 0;
  for (const r of rows) {
    const res = await query(
      `INSERT INTO learn_events (id, user_id, session_id, media_id, kind, at, pos_ms, dur_ms, rate, cue_index, shadow, state, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [
        r.id,
        userId,
        sessionId,
        payload.mediaId || null,
        r.kind,
        r.at.toISOString(),
        r.posMs,
        r.durMs,
        r.rate,
        r.cueIndex,
        r.shadow,
        r.state,
        JSON.stringify(r.payload),
      ]
    );
    accepted += res.length;
  }

  await recomputeSession(userId, sessionId, payload);
  return { accepted, sessionId };
}
