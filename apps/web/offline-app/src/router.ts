/**
 * 离线包的极简路由：hash 路由（`#/watch/<id>`）。
 *
 * 为什么用 hash：页面本身由 assets 在 `/__offline-app/` 下提供，
 * 用 history 路径会在刷新时直接请求不存在的子路径；hash 永远只加载同一个 index.html。
 * 但对外仍暴露 `/watch/<id>` 形式的 pathname，让共用组件的 `<Link href="/watch/…">` 不用改。
 */

type Listener = () => void;

const listeners = new Set<Listener>();

export function pathname(): string {
  const hash = window.location.hash.replace(/^#/, '');
  return hash.startsWith('/') ? hash : '/';
}

export function navigate(href: string): void {
  const next = href.startsWith('#') ? href.slice(1) : href;
  if (pathname() === next) return;
  window.location.hash = next;
}

export function subscribe(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function back(): void {
  window.history.back();
}

window.addEventListener('hashchange', () => {
  for (const cb of listeners) cb();
});
