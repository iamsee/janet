'use client';

import { useEffect } from 'react';

// 只做一件事：注册 /sw.js。任何失败（不支持 SW、404、权限/SecureContext 限制）都静默吞掉，
// 不影响首屏与业务；离线能力属于增强项，不应当以错误提示打断用户。
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (process.env.NODE_ENV === 'development') return; // dev 下 Serwist 不生成 SW（见 next.config.ts）
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

    const register = () => {
      navigator.serviceWorker
        // updateViaCache: 'none' —— 否则浏览器可能用 HTTP 缓存里的旧 sw.js，
        // 导致部署后仍跑旧 chunk（实测出现 ChunkLoadError: page-7336...js not found）
        .register('/sw.js', { updateViaCache: 'none' })
        .then((reg) => reg.update().catch(() => undefined))
        .catch(() => {
          /* 静默失败：离线能力不可用，其余功能照常 */
        });
    };

    // 新 SW 接管后自动刷新一次，保证品牌/图标更新立即生效；sessionStorage 防循环。
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (sessionStorage.getItem('janet-sw-reloaded')) return;
      sessionStorage.setItem('janet-sw-reloaded', '1');
      location.reload();
    });

    // 切回前台时检查一次更新（移动端 WebView 常长期后台挂着）
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      navigator.serviceWorker.getRegistration().then((reg) => reg?.update().catch(() => undefined));
    });

    if (document.readyState === 'complete') {
      register();
      return;
    }
    window.addEventListener('load', register, { once: true });
    return () => window.removeEventListener('load', register);
  }, []);

  return null;
}
