import { navigate, back, pathname } from '../router';

/** next/navigation 的最小垫片（离线包用 hash 路由） */
export function useRouter() {
  return {
    push: (url: string) => navigate(url),
    replace: (url: string) => {
      window.location.hash = url.startsWith('#') ? url.slice(1) : url;
    },
    back: () => back(),
    forward: () => window.history.forward(),
    // 离线没有服务端渲染可刷新；组件内部本来就会各自重新 fetch（已被垫片接管）
    refresh: () => undefined,
    prefetch: () => undefined,
  };
}

export function useSearchParams() {
  return new URLSearchParams(window.location.search);
}

export function usePathname() {
  return pathname();
}
