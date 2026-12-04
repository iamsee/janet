'use client';

import { useEffect } from 'react';
import { consumeBack } from '@/lib/back-handler';

declare global {
  interface Window {
    __janetBack?: () => boolean;
  }
}

/**
 * 把 Web 层的返回栈暴露给原生壳（Janet App）。
 *
 * 系统返回手势 → MainActivity → evaluateJavascript("window.__janetBack()")
 *   true  : 浮层已关闭，本次返回消费完毕
 *   false : 交给原生继续（后退一页 / 首页二次确认退出）
 */
export function BackBridge() {
  useEffect(() => {
    window.__janetBack = () => consumeBack();
    return () => {
      delete window.__janetBack;
    };
  }, []);
  return null;
}
