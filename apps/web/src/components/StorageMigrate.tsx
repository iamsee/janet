'use client';

import { useEffect } from 'react';

/**
 * 2026-12-03 品牌更名（Polly → Janet）的一次性迁移：
 * 旧版本把偏好/界面状态存在 `polly.*` 下，改名后如果直接读 `janet.*` 会全部丢。
 * 这里在首屏把旧键复制到新键（新键已存在则不覆盖），再删掉旧键。
 * 只动 localStorage 的 polly.* 前缀，不碰其他站点数据。
 */
export function StorageMigrate() {
  useEffect(() => {
    try {
      const legacy: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith('polly.')) legacy.push(key);
      }
      for (const key of legacy) {
        const next = `janet.${key.slice('polly.'.length)}`;
        const value = window.localStorage.getItem(key);
        if (value != null && window.localStorage.getItem(next) == null) {
          window.localStorage.setItem(next, value);
        }
        window.localStorage.removeItem(key);
      }
    } catch {
      /* 隐私模式/配额异常都不影响使用 */
    }
  }, []);
  return null;
}
