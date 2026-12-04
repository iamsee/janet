'use client';

import { useEffect, useRef } from 'react';

/**
 * 返回手势栈。
 *
 * 原生壳（Android）在系统返回手势发生时，会先调用 Web 层的 `window.__janetBack()`：
 * 返回 true 表示浮层已关闭、本次返回已被消费；返回 false 则交由原生处理
 * （WebView 有历史 → 后退一页；已在首页 → 二次确认退出）。
 *
 * 后注册的处理器优先，对应"后打开的上层浮层先关闭"。
 */
type BackHandler = () => boolean;

const stack: BackHandler[] = [];

/** 注册一个返回处理器，返回注销函数。 */
export function pushBackHandler(handler: BackHandler): () => void {
  stack.push(handler);
  return () => {
    const i = stack.indexOf(handler);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** 自顶向下询问处理器，任一消费即返回 true。 */
export function consumeBack(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    try {
      if (stack[i]()) return true;
    } catch {
      // 单个处理器抛错不影响其它
    }
  }
  return false;
}

/**
 * 浮层在打开期间占用返回手势：返回时先关闭浮层而不是退出页面/应用。
 * 必须在组件函数体最顶部无条件调用。
 */
export function useBackClose(open: boolean, onClose: () => void): void {
  // 用 ref 承接回调，避免父组件每次渲染产生的新函数导致反复注册
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    return pushBackHandler(() => {
      closeRef.current();
      return true;
    });
  }, [open]);
}
