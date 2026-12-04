'use client';

/**
 * 学习埋点客户端。
 *
 * 设计约束（见 design.md §3）：
 * - 只上报「状态与事件」，时长由服务端重算，客户端不做任何汇总；
 * - 15 秒心跳 + 20 条/30 秒 flush；pagehide 用 sendBeacon；
 * - 失败不丢：队列留在内存里，下次 flush 重发（服务端按事件 ID 幂等）；
 * - 断网/离线时最多缓存 200 条，超出丢最旧的，避免内存无限增长。
 */

import type { LearnCollectPayload, LearnEventInput } from './learn-types';

const FLUSH_EVERY_MS = 30_000;
const HEARTBEAT_EVERY_MS = 15_000;
const MAX_QUEUE = 200;
const FLUSH_AT = 20;
/** 离线兜底：未送达的批次落 localStorage，联网/下次进入播放页时补发（服务端按事件 ID 幂等） */
const PENDING_KEY = 'janet.learn.pending.v1';
const MAX_PENDING_BATCHES = 40;

type State = 'playing' | 'paused' | 'hidden' | 'reading';

export interface LearnTracker {
  /** 更新当前状态，下一个心跳会带上 */
  setState: (patch: Partial<{ state: State; posMs: number; durMs: number; rate: number; shadow: boolean; cueIndex: number }>) => void;
  /** 记一条事件 */
  track: (kind: string, extra?: Partial<LearnEventInput> & { payload?: Record<string, unknown> }) => void;
  start: () => void;
  stop: () => void;
  flush: (viaBeacon?: boolean) => void;
}

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    /* ignore */
  }
  // 兜底：时间有序的伪 UUID，服务端只要求格式合法
  const t = Date.now().toString(16).padStart(12, '0');
  const r = () => Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0');
  return `${t.slice(0, 8)}-${t.slice(8, 12)}-4${r().slice(1)}-8${r().slice(1)}-${r()}${r()}${r()}`;
}

function readPending(): LearnCollectPayload[] {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LearnCollectPayload[]) : [];
  } catch {
    return [];
  }
}

function writePending(list: LearnCollectPayload[]): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(list.slice(-MAX_PENDING_BATCHES)));
  } catch {
    /* 配额满/隐私模式：放弃持久化，至少内存里还有 */
  }
}

function forget(payload: LearnCollectPayload): void {
  const firstId = payload.events[0]?.id;
  if (!firstId) return;
  const list = readPending();
  if (!list.length) return;
  writePending(list.filter((p) => p.events[0]?.id !== firstId));
}

function persist(payload: LearnCollectPayload): void {
  if (typeof localStorage === 'undefined') return;
  const list = readPending();
  // 失败重试会反复 persist 同一批事件：按事件 ID 去重，否则离线一小时能写出几十份副本
  const known = new Set(list.flatMap((b) => b.events.map((e) => e.id)));
  const fresh = payload.events.filter((e) => e.id && !known.has(e.id));
  if (!fresh.length) return;
  writePending([...list, { ...payload, events: fresh }]);
}

function isShell(): boolean {
  return typeof navigator !== 'undefined' && /IsvbytesShell/i.test(navigator.userAgent);
}

export function createLearnTracker(opts: {
  mediaId: string;
  title: string;
  kind?: string;
  /** 每次取样时回读播放器真值，避免状态与位置滞后 */
  probe?: () => {
    state?: State;
    posMs?: number;
    durMs?: number;
    rate?: number;
    shadow?: boolean;
    cueIndex?: number;
  };
}): LearnTracker {
  const sessionId = newId();
  const source = isShell() ? 'app' : 'web';
  const queue: LearnEventInput[] = [];
  let state: State = 'paused';
  let posMs = 0;
  let durMs = 0;
  let rate = 1;
  let shadow = false;
  let cueIndex: number | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let flushTimer: ReturnType<typeof setInterval> | null = null;
  let started = false;
  let stopped = false;
  let sending = false;

  /** 把离线期间攒下的批次依次补发；成功的从 localStorage 移除 */
  function drainPending(): void {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const list = readPending();
    if (!list.length) return;
    const remain: LearnCollectPayload[] = [];
    let chain = Promise.resolve();
    for (const payload of list) {
      chain = chain.then(async () => {
        try {
          const res = await fetch('/api/learn/collect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (!res.ok) remain.push(payload);
        } catch {
          remain.push(payload);
        }
      });
    }
    void chain.then(() => writePending(remain));
  }

  function snapshot() {
    const live = opts.probe ? opts.probe() : null;
    const merged = {
      state: live?.state ?? state,
      posMs: Math.round(live?.posMs ?? posMs),
      durMs: Math.round(live?.durMs ?? durMs),
      rate: live?.rate ?? rate,
      shadow: live?.shadow ?? shadow,
      cueIndex: live?.cueIndex ?? cueIndex,
    };
    // 回写的目的是让「没有 probe 的事件」也带上最新值
    state = merged.state;
    posMs = merged.posMs;
    durMs = merged.durMs;
    rate = merged.rate;
    shadow = merged.shadow;
    cueIndex = merged.cueIndex;
    return merged;
  }

  function push(evt: LearnEventInput) {
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push(evt);
    if (queue.length >= FLUSH_AT) flush(false);
  }

  function body(): LearnCollectPayload {
    return {
      sessionId,
      mediaId: opts.mediaId,
      title: opts.title,
      kind: opts.kind || 'video',
      source,
      events: queue.slice(0, 50),
    };
  }

  function flush(viaBeacon = false) {
    if (!queue.length) return;
    if (sending && !viaBeacon) return;
    const payload = body();
    const count = payload.events.length;

    if (viaBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      try {
        const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
        const ok = navigator.sendBeacon('/api/learn/collect', blob);
        if (ok) {
          queue.splice(0, count);
          return;
        }
      } catch {
        /* fall through to fetch */
      }
    }

    sending = true;
    fetch('/api/learn/collect', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then((res) => {
        if (res.ok) {
          queue.splice(0, count);
          forget(payload);
        }
      })
      .catch(() => {
        /* 网络失败：内存队列 + localStorage 双备份，联网后补发 */
        persist(payload);
      })
      .finally(() => {
        sending = false;
      });
  }

  function tick() {
    if (stopped) return;
    push({ id: newId(), kind: 'heartbeat', at: Date.now(), ...snapshot() });
  }

  function onVisibility() {
    const hidden = document.visibilityState === 'hidden';
    state = hidden ? 'hidden' : 'paused';
    push({ ...snapshot(), id: newId(), kind: 'visibility', at: Date.now(), state });
    if (hidden) flush(true);
  }

  return {
    setState(patch) {
      if (patch.state !== undefined) state = patch.state;
      if (patch.posMs !== undefined) posMs = patch.posMs;
      if (patch.durMs !== undefined) durMs = patch.durMs;
      if (patch.rate !== undefined) rate = patch.rate;
      if (patch.shadow !== undefined) shadow = patch.shadow;
      if (patch.cueIndex !== undefined) cueIndex = patch.cueIndex;
    },
    track(kind, extra) {
      if (stopped) return;
      const { payload, ...rest } = extra || {};
      // 用 Object.assign 而不是双 spread：state 在快照与显式事件里都可能出现，
      // 显式值必须覆盖快照，双 spread 会被 TS 判定为重复字段。
      const evt = Object.assign(
        { id: newId(), kind, at: Date.now() },
        snapshot(),
        rest,
        { payload: payload || undefined }
      ) as LearnEventInput;
      push(evt);
    },
    start() {
      if (started) return;
      started = true;
      push({ id: newId(), kind: 'session_start', at: Date.now(), ...snapshot(), payload: { title: opts.title } });
      drainPending();
      if (typeof window !== 'undefined') window.addEventListener('online', drainPending);
      heartbeatTimer = setInterval(tick, HEARTBEAT_EVERY_MS);
      flushTimer = setInterval(() => flush(false), FLUSH_EVERY_MS);
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    },
    stop() {
      if (stopped) return;
      push({ id: newId(), kind: 'session_end', at: Date.now(), ...snapshot() });
      stopped = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (flushTimer) clearInterval(flushTimer);
      heartbeatTimer = null;
      flushTimer = null;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      if (typeof window !== 'undefined') window.removeEventListener('online', drainPending);
      flush(true);
    },
    flush,
  };
}