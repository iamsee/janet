/**
 * 离线 fetch 垫片：让**同一套在线组件**在离线壳里直接跑。
 *
 * 在线时组件请求 `/api/media`、`/api/media/:id/stream`、`/api/media/:id/subtitles`…
 * 离线时这些请求被这里接管，映射到原生 `JanetOffline` 插件（读本机已下载的文件与字幕）。
 * 不认识的接口统一返回 503 + `offline: true`，组件已有的失败分支会自己降级，
 * 不会静默假装成功。
 */

import { toLibraryItem, listDone, readCues, saveProgress, type OfflineRaw } from './offline-store';

const APP_VERSION = __APP_VERSION__;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function ok(): Response {
  return json({ ok: true });
}

function offlineOnly(what: string): Response {
  return json({ error: 'offline', offline: true, message: `${what} 需要联网` }, 503);
}

function fmtSize(bytes: number): string {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`;
}

/** NDJSON 在线人数流：离线时只发一帧「0 人在线」，长连接保持打开（组件不用重连风暴） */
function presenceStream(): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      const emit = () => {
        try {
          controller.enqueue(enc.encode(`${JSON.stringify({ total: 0, media: 0, users: [] })}\n`));
        } catch {
          /* 已被取消 */
        }
      };
      emit();
      const timer = setInterval(emit, 10_000);
      const stop = () => {
        clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      };
      // 30s 后主动收尾，交给组件的断线重连（与线上 28s 一轮的节奏一致）
      setTimeout(stop, 30_000);
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' },
  });
}

function mediaIdFrom(path: string, suffix = ''): string | null {
  const m = path.match(new RegExp(`^/api/media/([^/]+)${suffix}$`));
  return m ? decodeURIComponent(m[1]) : null;
}

let installed = false;

export function installFetchShim(): void {
  if (installed) return;
  installed = true;

  const original = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try {
      url = new URL(rawUrl, window.location.href);
    } catch {
      return original(input, init);
    }

    if (!url.pathname.startsWith('/api/')) return original(input, init);

    const path = url.pathname;
    const method = (init?.method || (typeof input === 'object' && 'method' in input ? input.method : 'GET') || 'GET').toUpperCase();

    // ---- 媒体库 ----
    if (path === '/api/media' && method === 'GET') {
      const raws = await listDone();
      const items = raws.map(toLibraryItem);
      return json({
        items,
        total: items.length,
        totalCount: items.length,
        totalSubtitled: items.filter((i) => i.hasSubtitle).length,
        totalDocs: 0,
        sources: [],
        offline: true,
      });
    }

    const single = mediaIdFrom(path);
    if (single && method === 'GET') {
      const raws = await listDone();
      const raw = raws.find((r) => r.id === single);
      return raw ? json({ item: toLibraryItem(raw) }) : json({ error: 'not found' }, 404);
    }

    const subId = mediaIdFrom(path, '/subtitles');
    if (subId && method === 'GET') {
      const cues = await readCues(subId);
      return json({ cues, total: cues.length, source: 'offline', filename: 'subtitles.json' });
    }

    const streamId = mediaIdFrom(path, '/stream');
    if (streamId) {
      // 视频由播放器直接走 <video src=convertFileSrc(...)>；这里只兜底 HEAD 探测
      return method === 'HEAD' ? new Response(null, { status: 200, headers: { 'Accept-Ranges': 'bytes' } }) : offlineOnly('视频流');
    }

    const renditionId = mediaIdFrom(path, '/rendition');
    if (renditionId) {
      return json({ status: 'done', progress: 100, ready: true, offline: true });
    }

    const progressId = mediaIdFrom(path, '/progress');
    if (progressId && (method === 'PUT' || method === 'POST')) {
      try {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        saveProgress(progressId, {
          positionMs: Number(body.positionMs) || 0,
          subtitleOffsetMs: Number(body.subtitleOffsetMs) || 0,
        });
      } catch {
        /* 进度丢一次不影响播放 */
      }
      return ok();
    }

    const marksId = mediaIdFrom(path, '/marks');
    if (marksId) {
      return method === 'GET' ? json({ marks: [] }) : ok();
    }

    // ---- 其他读接口：离线返回空集合，避免界面卡在加载态 ----
    if (path === '/api/words' || path === '/api/words/known' || path === '/api/words/list') {
      return json({ items: [], words: [], total: 0 });
    }
    if (path === '/api/dict/analyze') return json({ words: [], offline: true });
    if (path === '/api/dict/lookup') {
      const word = (url.searchParams.get('word') || '').toLowerCase();
      const dict = (window as unknown as { __JANET_DEMO_DICT__?: Record<string, unknown> })
        .__JANET_DEMO_DICT__;
      const hit =
        dict?.[word] ||
        (word.endsWith('s') ? dict?.[word.slice(0, -1)] : undefined) ||
        (word.endsWith('es') ? dict?.[word.slice(0, -2)] : undefined);
      return json(hit ? { entry: { ...(hit as object), demo: true } } : { entry: null, demo: true });
    }
    if (path === '/api/preferences') return method === 'GET' ? json({ preferences: {} }) : ok();
    if (path === '/api/auth/me') {
      return json({
        user: {
          isAuthenticated: true,
          userId: 'offline',
          username: 'offline',
          name: '离线模式',
          email: null,
          avatar: null,
        },
        offline: true,
      });
    }
    if (path === '/api/storage') {
      return json({ usedText: '本机', quotaText: '离线副本', percent: 0, offline: true });
    }
    if (path === '/api/version') {
      return json({ latestVersion: APP_VERSION, versionCode: 0, offline: true });
    }
    if (path === '/api/presence/stream') return presenceStream();
    if (path === '/api/learn/collect') return ok();
    if (path === '/api/bg-probe') return new Response(null, { status: 204 });
    if (path === '/api/media/scan' || path === '/api/sources/scan' || path === '/api/sources') {
      return json({ sources: [], items: [], offline: true });
    }
    if (path === '/api/search') return json({ hits: [], offline: true });
    if (path === '/api/patterns') return json({ items: [], total: 0, offline: true });

    // 云端能力（AI 释义 / TTS / ASR / 上传…）：明确不可用，让 UI 走已有的降级分支
    if (path === '/api/ai' || path === '/api/read-aloud' || path === '/api/words/gloss') {
      return offlineOnly('云端能力');
    }

    return json({ error: 'offline', offline: true }, 503);
  };
}

/** 暴露给 store 的原始条目类型，便于外部需要时复用 */
export type { OfflineRaw };
