import type { MetadataRoute } from 'next';

// /manifest.webmanifest —— 由 Next 自动注入 <link rel="manifest">。
// 配色沿用站点深色底 #0b0e14，standalone 让安装后无浏览器地址栏。
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Janet · 英语精读播放器',
    short_name: 'Janet',
    description: '英语视频精读与双语字幕学习平台 — 即点即查词汇、生词本与离线复习',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    lang: 'zh-CN',
    dir: 'ltr',
    theme_color: '#0b0e14',
    background_color: '#0b0e14',
    categories: ['education', 'productivity'],
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}
