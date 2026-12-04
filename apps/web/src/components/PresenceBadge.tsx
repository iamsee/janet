'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UserRound } from 'lucide-react';

/**
 * 在线人数徽标（2026-11-29 起：NDJSON 流，唯一主通道，无轮询兜底）。
 *
 * 交互：PC 悬停 / 触屏点击 → 浮层列出在线的人（最多 12 个，含头像与昵称）。
 * 浮层用 Portal + fixed 定位，避免被播放器顶栏/状态行的 overflow 裁掉。
 *
 * 链路：fetch('/api/presence/stream') → ReadableStream 按行读 NDJSON。
 * 健壮性（公网 QUIC 隧道已实测可承载 200 并发长连接）：
 * - 服务端每条流 28s 主动结束 → 客户端立刻续连，天然扛进程重建/NAT 超时；
 * - 20s 收不到任何帧（正常 5s 一帧）视为黑洞连接，主动 abort 重连；
 * - 断线指数退避 400ms→8s + 抖动，收到帧即清零；
 * - 页面隐藏断开、回到前台立刻重连。
 */
type OnlineUser = { key: string; name: string; avatar: string | null; mediaId: string | null };
type Presence = { total: number; media: number; users: OnlineUser[] };

const CID_KEY = 'janet.presence.cid';
const WATCHDOG_MS = 20_000;
const BACKOFF_BASE_MS = 400;
const BACKOFF_MAX_MS = 8_000;

function getClientId(): string {
  try {
    const existing = window.localStorage.getItem(CID_KEY);
    if (existing) return existing;
    const id = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(CID_KEY, id);
    return id;
  } catch {
    return `c_${Math.random().toString(36).slice(2, 12)}`;
  }
}

type PopoverPos = { top: number; left: number };

export function PresenceBadge({
  mediaId,
  compact = false,
  className = '',
}: {
  mediaId?: string;
  compact?: boolean;
  className?: string;
}) {
  const [presence, setPresence] = useState<Presence | null>(null);
  const [connected, setConnected] = useState(false);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPos | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    let stopped = false;
    let ctrl: AbortController | null = null;
    let watchdog: number | null = null;
    let retryTimer: number | null = null;
    let retry = 0;
    const cid = getClientId();

    const clearWatchdog = () => {
      if (watchdog) {
        window.clearTimeout(watchdog);
        watchdog = null;
      }
    };

    const armWatchdog = () => {
      clearWatchdog();
      watchdog = window.setTimeout(() => ctrl?.abort(), WATCHDOG_MS);
    };

    const stopStream = () => {
      clearWatchdog();
      if (ctrl) {
        ctrl.abort();
        ctrl = null;
      }
    };

    const applyFrame = (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const frame = data as { type?: string; total?: number; media?: number; users?: OnlineUser[] };
      if (frame.type === 'hello') {
        setConnected(true);
        return;
      }
      if (typeof frame.total !== 'number') return;
      retry = 0;
      setConnected(true);
      setPresence((prev) => ({
        total: frame.total as number,
        media: typeof frame.media === 'number' ? frame.media : 0,
        users: Array.isArray(frame.users) ? frame.users : (prev?.users ?? []),
      }));
    };

    const scheduleReconnect = () => {
      if (stopped || retryTimer) return;
      const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** retry);
      retry = Math.min(retry + 1, 5);
      if (retry >= 3) setConnected(false);
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        void connect();
      }, delay + Math.random() * 300);
    };

    const isHidden = () => document.visibilityState === 'hidden';

    const connect = async () => {
      if (stopped || isHidden()) return;
      stopStream();
      const ac = new AbortController();
      ctrl = ac;
      const url = `/api/presence/stream?cid=${encodeURIComponent(cid)}${
        mediaId ? `&mid=${encodeURIComponent(mediaId)}` : ''
      }`;
      try {
        const res = await fetch(url, {
          cache: 'no-store',
          signal: ac.signal,
          headers: { accept: 'application/x-ndjson' },
        });
        if (!res.ok || !res.body) throw new Error(`presence stream ${res.status}`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        armWatchdog();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          armWatchdog();
          buf += decoder.decode(value, { stream: true });
          let idx = buf.indexOf('\n');
          while (idx >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (line) {
              try {
                applyFrame(JSON.parse(line));
              } catch {
                /* 半行/坏行忽略 */
              }
            }
            idx = buf.indexOf('\n');
          }
        }
      } catch {
        /* abort / 网络错误：统一交给重连 */
      }
      if (stopped) return;
      clearWatchdog();
      if (isHidden()) return;
      scheduleReconnect();
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        retry = 0;
        void connect();
      } else {
        stopStream();
        if (retryTimer) {
          window.clearTimeout(retryTimer);
          retryTimer = null;
        }
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    void connect();

    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (retryTimer) window.clearTimeout(retryTimer);
      stopStream();
    };
  }, [mediaId]);

  const place = () => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = 224;
    const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
    const top = Math.min(r.bottom + 8, window.innerHeight - 8 - 220);
    setPos({ top, left });
  };

  const openNow = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    place();
    setOpen(true);
  };

  const scheduleClose = () => {
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => setOpen(false), 160);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (btnRef.current?.contains(target) || (target as HTMLElement).closest?.('[data-presence-popover]'))) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  if (!presence) return null;

  const label = presence.total > 0 ? `${presence.total} 人在学` : '暂无他人';
  const users = presence.users;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => (open ? setOpen(false) : openNow())}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') openNow();
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') scheduleClose();
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`inline-flex min-w-0 items-center gap-1 whitespace-nowrap font-sans ${
          compact ? 'text-[10px]' : 'text-[11px]'
        } text-ink-3 transition-colors hover:text-ink-2 ${className}`}
        title={`全站在线 ${presence.total} 人${mediaId ? `，本片 ${presence.media} 人` : ''}（点击查看）`}
      >
        <span
          className={`size-1.5 shrink-0 rounded-full ${
            connected ? 'bg-emerald-400 motion-safe:animate-pulse' : 'bg-ink-3/50'
          }`}
          aria-hidden
        />
        {/* 320px 元信息行放不下「N 人在学」：窄屏只留绿点，点开名单仍有完整人数 */}
        <span className={`${connected ? '' : 'opacity-60'} ${compact ? 'hidden min-[380px]:inline' : ''}`}>
          {label}
        </span>
      </button>

      {open &&
        pos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            data-presence-popover
            role="dialog"
            aria-label="在线的人"
            style={{ position: 'fixed', top: pos.top, left: pos.left }}
            className="z-[70] w-56 rounded-panel border border-line-strong bg-panel p-2 shadow-2xl"
            onPointerEnter={() => {
              if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
            }}
            onPointerLeave={scheduleClose}
          >
            <div className="px-1 pb-1.5 text-[11px] text-ink-3">
              在线 {presence.total} 人{mediaId ? ` · 本片 ${presence.media}` : ''}
            </div>
            <ul className="max-h-60 space-y-0.5 overflow-y-auto">
              {users.map((u) => (
                <li key={u.key} className="flex items-center gap-2 rounded-control px-1.5 py-1.5">
                  {u.avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={u.avatar} alt="" className="size-5 shrink-0 rounded-full object-cover" />
                  ) : (
                    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-ink/5 text-ink-3">
                      <UserRound className="size-3.5" strokeWidth={1.5} />
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate text-[12px] text-ink">{u.name}</span>
                  {mediaId && u.mediaId === mediaId && (
                    <span className="shrink-0 text-[10px] text-accent-ink">本片</span>
                  )}
                </li>
              ))}
            </ul>
            {presence.total > users.length && (
              <div className="px-1 pt-1.5 text-[10px] text-ink-3">还有 {presence.total - users.length} 人</div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
