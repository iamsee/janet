import type { CapacitorConfig } from '@capacitor/cli';

// 远程壳模式：App 加载 JANET_SERVER_URL 指向的站点，Capacitor 会把原生桥注入该域名。
// 站点内已扩充离线能力（见 polly-web src/lib/offline-client.ts）：
// 资源卡片显示"离线下载/已离线"，播放器优先播本地文件、否则自动播放在线流。
const config: CapacitorConfig = {
  appId: 'com.isvbytes.janet',
  appName: 'Janet',
  webDir: 'www',
  server: {
    url: process.env.JANET_SERVER_URL || 'http://10.0.2.2:3000',
    androidScheme: 'https',
    // 远程站点加载失败（首屏无网/站点不可达）时，落到**本地离线媒体库**而不是死胡同提示页：
    // www/index.html + app.js 用原生 PollyOffline 插件列出已下载视频，可直接播放 + 本地字幕。
    // （旧行为是 offline.html 只给「重试」，导致完全离线时连下载过的视频都打不开。）
    errorPath: 'offline.html',
    // 登录域（例如 Logto）必须放行，否则 OAuth 回跳后白屏
    allowNavigation: (process.env.JANET_ALLOW_NAVIGATION || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
