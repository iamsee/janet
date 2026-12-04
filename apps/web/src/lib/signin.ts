'use client';

/**
 * 登录入口的唯一实现。
 *
 * 为什么需要单独一层：Janet 会被 isvbytes.hub 用 **跨源 iframe** 嵌入，
 * 而 Logto 的授权页带 `X-Frame-Options: SAMEORIGIN` —— 在 iframe 里点「登录」
 * 会把 iframe 导航到 Logto，被浏览器直接拒绝，表现为整块灰白（看起来像页面挂了）。
 *
 * 规则：
 *  - 顶层页面（普通浏览器/独立 PWA）→ 原地跳转，行为不变；
 *  - 被嵌入（window.top !== window.self）→ 打开新的顶层窗口完成登录，
 *    登录后再回到门户刷新一次即可（同站 cookie，iframe 会带上会话）。
 */
export function isEmbedded(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    // 跨源时访问 window.top 可能抛错，能抛就说明在被嵌
    return true;
  }
}

export const SIGN_IN_PATH = '/api/auth/sign-in';

/** 程序化登录（按钮点击、401 兜底等） */
export function goSignIn(): void {
  if (typeof window === 'undefined') return;
  if (isEmbedded()) {
    const win = window.open(SIGN_IN_PATH, '_blank', 'noopener,noreferrer');
    // 弹窗被拦：退回原地跳转（至少不会比现在更差）
    if (!win) window.location.href = SIGN_IN_PATH;
    return;
  }
  window.location.href = SIGN_IN_PATH;
}

/** 给 <a href="/api/auth/sign-in"> 用：只在被嵌入时接管点击 */
export function onSignInClick(event: { preventDefault: () => void }): void {
  if (!isEmbedded()) return;
  event.preventDefault();
  goSignIn();
}
