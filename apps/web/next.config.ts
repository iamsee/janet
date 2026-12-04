import type { NextConfig } from 'next';
import withSerwistInit from '@serwist/next';

const nextConfig: NextConfig = {
  // 客户端路由缓存：动态页 30s 内返回不重新请求 RSC，避免从播放页返回列表时整页重算
  experimental: {
    staleTimes: { dynamic: 30, static: 180 },
  },
  images: {
    unoptimized: true,
  },
  serverExternalPackages: [
    'pdf-parse',
    'pdfjs-dist',
    '@napi-rs/canvas',
    'tesseract.js',
    'mammoth',
    'jszip',
  ],
};

// Serwist：构建期把 src/app/sw.ts 编译成 public/sw.js 并注入 __SW_MANIFEST。
// register: false —— 注册交给 <ServiceWorkerRegistrar />（自控时机，失败静默）；
// disable: development —— dev 下不生成 SW，避免旧的 stale SW 干扰热更新。
const withSerwist = withSerwistInit({
  swSrc: 'src/app/sw.ts',
  swDest: 'public/sw.js',
  disable: process.env.NODE_ENV === 'development',
  register: false,
  reloadOnOnline: true,
});

export default withSerwist(nextConfig);
