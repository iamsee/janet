/**
 * 主题三态（跟随系统 / 亮色 / 暗色）的唯一真源。
 *
 * 约定：
 *  - 落盘：localStorage `janet.theme`，取值 `system | light | dark`（缺省视为 system）。
 *  - 生效：`<html data-theme="light|dark">`，CSS 变量在 globals.css 里按该属性切换。
 *  - 广播：切换后 `window.dispatchEvent(new Event('janet:theme'))`，其它页面/组件可监听。
 *  - 首帧：layout 里的防闪白内联脚本复用 THEME_KEY，避免两处字面量漂移。
 *  - 跨设备：登录用户的显式主题同时存进 user_preferences.preferences.theme，
 *    layout 直接 SSR 出 data-theme 并标 data-theme-source="server"，脚本只做镜像不覆盖。
 */

export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_KEY = 'janet.theme';
export const THEME_EVENT = 'janet:theme';

/** 系统偏好查询串，防闪白脚本与运行时共用同一份文案 */
export const LIGHT_QUERY = '(prefers-color-scheme: light)';

export const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '亮色' },
  { value: 'dark', label: '暗色' },
];

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

/** 读取已保存的模式；localStorage 不可用（隐私模式 / SSR）时退回 system。 */
export function readTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(THEME_KEY);
    return isThemeMode(raw) ? raw : 'system';
  } catch {
    return 'system';
  }
}

/** 系统当前偏好；无 matchMedia 时按暗色（与旧版行为一致）。 */
export function systemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'dark';
  return window.matchMedia(LIGHT_QUERY).matches ? 'light' : 'dark';
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  return mode === 'system' ? systemTheme() : mode;
}

/**
 * 立刻把主题写到 <html> 上（同步，无过渡）。
 * 返回真正生效的亮/暗值，供调用方需要时使用（如刷新 meta theme-color）。
 */
export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const resolved = resolveTheme(mode);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;
    // 客户端一旦显式接管，服务端渲染时打的印记就失效了（ThemeScript 只跑首帧）
    delete root.dataset.themeSource;
  }
  try {
    window.localStorage.setItem(THEME_KEY, mode);
  } catch {
    /* 隐私模式等场景写不进去，忽略：本次会话内仍然生效 */
  }
  window.dispatchEvent(new Event(THEME_EVENT));
  return resolved;
}

/**
 * 订阅系统配色变化：仅在模式为 system 时重新落 dataset。
 * 返回取消订阅函数，供 useEffect 清理。
 */
export function watchSystemTheme(): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mq = window.matchMedia(LIGHT_QUERY);
  const onChange = () => {
    if (readTheme() !== 'system') return;
    const resolved: ResolvedTheme = mq.matches ? 'light' : 'dark';
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    window.dispatchEvent(new Event(THEME_EVENT));
  };
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}
