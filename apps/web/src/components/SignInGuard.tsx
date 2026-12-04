'use client';

import { useEffect } from 'react';
import { goSignIn, isEmbedded } from '@/lib/signin';

/**
 * 内嵌场景的登录兜底（只在 window.top !== window.self 时生效）。
 *
 * 门户（isvbytes.hub）用跨源 iframe 打开 Janet；Logto 授权页带
 * `X-Frame-Options: SAMEORIGIN`，任何"在 iframe 里跳到 /api/auth/sign-in"
 * 都会被浏览器拒绝，整块变灰白。这里在捕获阶段统一接管登录链接，
 * 改为打开新的顶层窗口；顶层页面行为完全不变。
 *
 * 用点击拦截而不是逐个改 <a>：新增登录入口不需要记得加处理。
 */
export function SignInGuard() {
  useEffect(() => {
    if (!isEmbedded()) return;

    /**
     * 新窗口登录完成后，回到门户时 iframe 仍是旧的 SSR 结果（显示「登录」）。
     * 页面重新可见/获得焦点时问一次会话：已登录且当前页还在显示登录入口 → 刷新一次。
     */
    let checking = false;
    const refreshIfSignedIn = async () => {
      if (checking || document.visibilityState !== 'visible') return;
      if (!document.querySelector('a[href="/api/auth/sign-in"]')) return;
      if (sessionStorage.getItem('janet-embedded-auth-reload')) return;
      checking = true;
      try {
        const res = await fetch('/api/auth/me', { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { isAuthenticated?: boolean; userId?: string | null };
        if (data?.isAuthenticated && data?.userId) {
          sessionStorage.setItem('janet-embedded-auth-reload', '1');
          window.location.reload();
        }
      } catch {
        /* 忽略：下次可见再试 */
      } finally {
        checking = false;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') window.setTimeout(() => void refreshIfSignedIn(), 600);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.('a[href="/api/auth/sign-in"]');
      if (!anchor) return;
      event.preventDefault();
      event.stopPropagation();
      goSignIn();
    };

    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  return null;
}
