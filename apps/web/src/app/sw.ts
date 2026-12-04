/// <reference lib="webworker" />

// Janet PWA Service Worker（Serwist injectManifest 入口）
// 构建期由 @serwist/next 注入 self.__SW_MANIFEST 并输出到 public/sw.js。
import {
  CacheFirst,
  ExpirationPlugin,
  NetworkFirst,
  NetworkOnly,
  RangeRequestsPlugin,
  Route,
  Serwist,
  StaleWhileRevalidate,
  type PrecacheEntry,
  type SerwistGlobalConfig,
} from 'serwist';

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

const CACHE_ASSETS = 'janet-assets-v1';
const CACHE_MEDIA = 'janet-media-v1';
const CACHE_API = 'janet-api-v1';

const OFFLINE_URL = '/offline';
const DAY = 24 * 60 * 60;

// 全局兜底页：静态文案，无客户端 API，因此可以被安全 precache。
const OFFLINE_FALLBACK_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>离线 · Janet</title>
<style>html,body{margin:0;height:100%;background:#0b0e14;color:#edeae3;
font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",Roboto,sans-serif}
main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center}
h1{font-size:1.15rem;margin:0}p{color:#a8a49c;font-size:.9rem;margin:0;max-width:22rem;line-height:1.6}
a{margin-top:12px;padding:10px 22px;border-radius:9999px;background:#c8553d;color:#fff;text-decoration:none;font-size:.9rem}</style>
</head><body><main><h1>当前处于离线状态</h1>
<p>网络恢复前无法加载新内容；已下载的课程与缓存过的页面仍可打开。</p>
<a href="/">重试</a></main></body></html>`;

// 只接管本站请求：跨域（字幕 CDN、Logto 授权页等）一律直连，避免 opaque 响应污染缓存。
const isSameOrigin = ({ url }: { url: URL }) => url.origin === self.location.origin;

/**
 * Capacitor 本地文件：`convertFileSrc()` 生成的 `/_capacitor_file_/…`。
 *
 * ⚠️ 必须完全绕过 Service Worker：
 * 这些请求由 WebView 的本地服务直接读磁盘，SW 的 fetch 事件却按普通同源请求处理，
 * 一旦被 CacheFirst/NetworkOnly 接走就会失败 —— 表现为「已下载的视频在在线模式播报
 * MEDIA_ELEMENT_ERROR: Format error」（2026-12-04 实测复现，根因是 isMediaStream 的
 * `.mp4$` 正则也匹配到了 `_capacitor_file_/…/video.mp4`）。
 * 返回 false 时 Serwist 不接管，请求回到 WebView 本地服务，Range 也由它处理。
 */
const isNativeFile = ({ url }: { url: URL }) =>
  url.pathname.startsWith('/_capacitor_file_') || url.pathname.startsWith('/_capacitor_content_');

/** 页面文档导航（HTML）。 */
const isDocument = ({ request, url }: { request: Request; url: URL }) =>
  isSameOrigin({ url }) && !isNativeFile({ url }) && request.mode === 'navigate' && request.destination === 'document';

/**
 * 视频流：/api/media/<id>/stream、/api/media/<id>/clip、以及 .mp4/.webm 直链。
 *
 * ⚠️ 关于 206 的硬约束（离线播放的核心坑）：
 * Cache Storage 只能存「完整响应」，浏览器拒绝把 206 Partial Content 写入 Cache，
 * 而 <video> 播放时几乎总会带 `Range: bytes=...` 头。若把播放请求的 206 直接塞进缓存，
 * 缓存里只会留下一个永远不完整、且无法再次命中的片段。
 * 因此这里的约定是：
 *   1) 离线下载走「整段取回」：`await caches.open(CACHE_MEDIA).then(c => c.add(new Request(url)))`
 *      或 `fetch(url)`（不带 Range 头）拿到 200 后 `cache.put(url, res)`；
 *   2) 播放请求带 Range 时，由 RangeRequestsPlugin 在「缓存命中完整 200 响应」后
 *      现场切片合成 206 返回给 <video>；
 *   3) CacheFirst 只写入 status 200 的响应，206 永远不会进缓存。
 */
const isMediaStream = ({ url }: { url: URL }) =>
  isSameOrigin({ url }) &&
  !isNativeFile({ url }) &&
  (/^\/api\/media\/[^/]+\/(?:stream|clip)\/?$/.test(url.pathname) ||
    /^\/api\/media\/.+\.(?:mp4|webm)$/i.test(url.pathname) ||
    /\.(?:mp4|webm)$/i.test(url.pathname));

/** 其他 /api/**（认证相关除外，避免把会话态写进磁盘缓存）。 */
const isRestApi = ({ url }: { url: URL }) =>
  isSameOrigin({ url }) &&
  !isNativeFile({ url }) &&
  url.pathname.startsWith('/api/') &&
  !url.pathname.startsWith('/api/auth/') &&
  // 在线状态流是长连接 NDJSON，不能被 NetworkFirst 缓冲/缓存
  url.pathname !== '/api/presence' &&
  !url.pathname.startsWith('/api/presence/') &&
  !isMediaStream({ url });

/** Next 构建产物、字体、图标等长缓存静态资源。 */
const isStaticAsset = ({ url, request }: { url: URL; request: Request }) =>
  isSameOrigin({ url }) &&
  !isNativeFile({ url }) &&
  (url.pathname.startsWith('/_next/static/') ||
    request.destination === 'font' ||
    request.destination === 'image' ||
    /\.(?:css|js|woff2?|ttf|otf|eot|png|jpe?g|gif|svg|ico|webp|avif)$/i.test(url.pathname));

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
});

// 1) 视频 / 音频流：CacheFirst + Range 合成 + 容量与时效上限
serwist.registerRoute(
  new Route(
    isMediaStream,
    new CacheFirst({
      cacheName: CACHE_MEDIA,
      matchOptions: { ignoreSearch: true },
      plugins: [
        new RangeRequestsPlugin(),
        new ExpirationPlugin({
          maxEntries: 8,
          maxAgeSeconds: 30 * DAY,
          maxAgeFrom: 'last-used',
          purgeOnQuotaError: true,
        }),
      ],
    })
  )
);

// 2) 其他 API：NetworkFirst（3s 超时回落缓存，缓存 1 天）
serwist.registerRoute(
  new Route(
    isRestApi,
    new NetworkFirst({
      cacheName: CACHE_API,
      networkTimeoutSeconds: 3,
      plugins: [
        new ExpirationPlugin({
          maxEntries: 100,
          maxAgeSeconds: DAY,
          purgeOnQuotaError: true,
        }),
      ],
    })
  )
);

// 3) 静态资源：StaleWhileRevalidate（先给缓存，后台刷新；长缓存）
serwist.registerRoute(
  new Route(
    isStaticAsset,
    new StaleWhileRevalidate({
      cacheName: CACHE_ASSETS,
      plugins: [
        new ExpirationPlugin({
          maxEntries: 300,
          maxAgeSeconds: 365 * DAY,
          purgeOnQuotaError: true,
        }),
      ],
    })
  )
);

// 4) 页面文档：只走网络。
// HTML 是 no-store，而且每次部署 chunk hash 都会变；把旧 HTML 留在 Cache Storage 里，
// 一旦命中就会引用已被删除的 chunk → ChunkLoadError（整页 client-side exception）。
// 离线能力由 precache 的 /offline 兜底，已下载视频是原生文件，与本规则无关。
serwist.registerRoute(new Route(isDocument, new NetworkOnly()));

// 导航兜底：文档请求彻底失败（离线 + 未缓存）→ precache 的 /offline；
// 连 /offline 都缺（极端情况）→ 内联静态 HTML，保证不出现浏览器恐龙页。
serwist.setCatchHandler(async ({ request }) => {
  if (request.mode === 'navigate' || request.destination === 'document') {
    const cached = await caches.match(OFFLINE_URL, { ignoreSearch: true });
    if (cached) return cached;
    return new Response(OFFLINE_FALLBACK_HTML, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  return Response.error();
});

// 旧版本留下过 HTML/JSON 磁盘缓存：HTML 已经改为 NetworkOnly，这一轮顺手清掉历史桶，
// 避免升级后仍命中旧页面（ChunkLoadError 的温床）。静态资源/视频缓存不动。
const LEGACY_CACHES = ['janet-pages-v1', 'janet-pages-v1', 'janet-assets-v1', 'janet-api-v1'];
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await Promise.all(LEGACY_CACHES.map((key) => caches.delete(key)));
    })()
  );
});

serwist.addEventListeners();
