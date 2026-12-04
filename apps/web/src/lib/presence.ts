/**
 * 在线状态（presence）：单实例内存 + NDJSON 流（2026-11-29 起为唯一主通道）。
 *
 * 为什么不用 SSE / WebSocket：
 * - 只读的「谁在线」事件总线，客户端不需要上行；
 * - fetch + ReadableStream 读 NDJSON，不受 EventSource 的 6 连接/域限制，也能复用现有鉴权与路径。
 *
 * 链路背景：2026-11-29 起公网隧道由 SSH 包裹换成 hysteria2（QUIC），
 * 已实测可稳定承载 200 条并发长连接（旧链路 ~18/50），因此客户端不再走轮询兜底。
 *
 * 约束：
 * - 进程内状态，重启即清空；多副本部署需换 Redis/PG（当前 janet-web 单副本）。
 * - 连接断开（abort/cancel）必须反注册，否则会虚高；流本身有 28s 上限，客户端负责续连。
 */

export type PresenceIdentity = {
  userId?: string | null;
  name?: string | null;
  avatar?: string | null;
};

export type OnlineUser = {
  key: string;
  name: string;
  avatar: string | null;
  mediaId: string | null;
};

type Subscriber = {
  id: string;
  mediaId: string | null;
  identity: PresenceIdentity;
  write: (chunk: string) => void;
  /** 上一次收到的 users 版本，用于「只在变化时下发名单」 */
  rev: number;
};

const subscribers = new Map<string, Subscriber>();
let timer: ReturnType<typeof setInterval> | null = null;

let seq = 0;
let usersRev = 0;
let usersCache: OnlineUser[] = [];
let mediaCounts = new Map<string, number>();
let totalCache = 0;

function fnv1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function identityKey(sub: Subscriber): string {
  // 同一个人可能同时开着 App、网页、旧会话（连接数 ≠ 人数）。
  // 计数与名单必须用同一把钥匙，否则会出现「显示 2 人，点开只有我」。
  return sub.identity.userId ? `u:${sub.identity.userId}` : `c:${sub.id}`;
}

function rebuild() {
  const media = new Map<string, number>();
  const seen = new Set<string>();
  const mediaSeen = new Set<string>();
  const users: OnlineUser[] = [];
  let total = 0;

  for (const sub of subscribers.values()) {
    const key = identityKey(sub);
    if (seen.has(key)) continue;
    seen.add(key);
    total += 1;
    if (sub.mediaId) {
      const mk = `${key}|${sub.mediaId}`;
      if (!mediaSeen.has(mk)) {
        mediaSeen.add(mk);
        media.set(sub.mediaId, (media.get(sub.mediaId) ?? 0) + 1);
      }
    }
    if (users.length >= 12) continue;
    users.push({
      key,
      name: sub.identity.name || (sub.identity.userId ? '学习者' : '访客'),
      avatar: sub.identity.avatar || null,
      mediaId: sub.mediaId,
    });
  }

  const rev = fnv1a(`${total}|${users.map((u) => `${u.key}:${u.name}:${u.avatar ?? ''}:${u.mediaId ?? ''}`).join(',')}`);
  totalCache = total;
  mediaCounts = media;
  if (rev !== usersRev) {
    usersRev = rev;
    usersCache = users;
  }
}

function frameFor(sub: Subscriber, alwaysUsers = false): string {
  const media = sub.mediaId ? mediaCounts.get(sub.mediaId) ?? 0 : 0;
  const payload: Record<string, unknown> = {
    type: 'presence',
    seq,
    total: totalCache,
    media,
    at: Date.now(),
    rev: usersRev,
  };
  if (alwaysUsers || sub.rev !== usersRev) {
    payload.users = usersCache;
    sub.rev = usersRev;
  }
  return `${JSON.stringify(payload)}\n`;
}

function broadcast() {
  if (subscribers.size === 0) {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    return;
  }
  seq += 1;
  rebuild();
  for (const sub of subscribers.values()) {
    try {
      sub.write(frameFor(sub));
    } catch {
      subscribers.delete(sub.id);
    }
  }
}

function ensureTimer() {
  if (timer) return;
  timer = setInterval(broadcast, 5000);
  // 不要阻止 Node 退出
  if (typeof timer === 'object' && timer && 'unref' in timer) {
    (timer as unknown as { unref: () => void }).unref();
  }
}

export function subscribe(sub: Omit<Subscriber, 'rev'>): () => void {
  subscribers.set(sub.id, { ...sub, rev: -1 });
  rebuild();
  ensureTimer();
  // 立即推一条完整快照，首屏不用等 5s；重连时也拿到最新状态
  try {
    sub.write(frameFor(subscribers.get(sub.id)!, true));
  } catch {
    /* ignore */
  }
  return () => {
    subscribers.delete(sub.id);
    rebuild();
    if (subscribers.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** 连接建立后再补身份（Logto 会话查询是异步的，不能挡住首帧）。 */
export function updateSubscriber(id: string, patch: { identity?: PresenceIdentity; mediaId?: string | null }) {
  const sub = subscribers.get(id);
  if (!sub) return;
  if (patch.identity) sub.identity = patch.identity;
  if (patch.mediaId !== undefined) sub.mediaId = patch.mediaId;
  rebuild();
  broadcast();
}

export function presenceCounts(): { total: number } {
  // 只用于排查/外部脚本；与流式一致按「人」去重
  const seen = new Set<string>();
  for (const sub of subscribers.values()) seen.add(identityKey(sub));
  return { total: seen.size };
}

/**
 * 轮询版在线统计。
 *
 * 2026-11-29 起客户端默认走流式，本通道仅作为服务端能力保留（/api/presence），
 * 页面不再调用；保留它是为了排查与外部脚本取数。
 */
type ClientEntry = { mediaId: string | null; lastSeen: number; identity: PresenceIdentity };
const clients = new Map<string, ClientEntry>();
let countsCache: { at: number; total: number; media: Map<string, number>; users: OnlineUser[] } = {
  at: 0,
  total: 0,
  media: new Map(),
  users: [],
};

export function touchClient(id: string, mediaId: string | null, identity: PresenceIdentity = {}) {
  clients.set(id, { mediaId, lastSeen: Date.now(), identity });
}

function rebuildCounts(now: number) {
  const media = new Map<string, number>();
  const seen = new Set<string>();
  const users: OnlineUser[] = [];
  let total = 0;
  for (const [id, entry] of clients) {
    if (now - entry.lastSeen > 30_000) {
      clients.delete(id);
      continue;
    }
    total += 1;
    if (entry.mediaId) media.set(entry.mediaId, (media.get(entry.mediaId) ?? 0) + 1);
    const key = entry.identity.userId || id;
    if (seen.has(key)) continue;
    seen.add(key);
    users.push({
      key,
      name: entry.identity.name || (entry.identity.userId ? '学习者' : '访客'),
      avatar: entry.identity.avatar || null,
      mediaId: entry.mediaId,
    });
  }
  countsCache = { at: now, total, media, users };
}

export function getCounts(mediaId: string | null): { total: number; media: number; users: OnlineUser[] } {
  const now = Date.now();
  if (now - countsCache.at > 1500) rebuildCounts(now);
  return {
    total: countsCache.total,
    media: mediaId ? countsCache.media.get(mediaId) ?? 0 : 0,
    users: countsCache.users.slice(0, 12),
  };
}
