import React, { useEffect, useState } from 'react';

/**
 * next/dynamic 的最小垫片。
 *
 * 不用 React.lazy：lazy 必须有 Suspense 祖先，否则一旦挂载就抛「suspended without fallback」。
 * 这里改成「先渲染 null，模块到了再渲染」——与 `{ ssr: false }` 的语义一致，
 * 也不会打乱共用组件原本的条件渲染。
 */
export default function dynamic(
  loader: () => Promise<unknown>,
  _opts?: unknown
): React.ComponentType<Record<string, unknown>> {
  let Comp: React.ComponentType<Record<string, unknown>> | null = null;
  let pending: Promise<unknown> | null = null;

  return function DynamicComponent(props: Record<string, unknown>) {
    const [loaded, setLoaded] = useState(Boolean(Comp));

    useEffect(() => {
      if (Comp) {
        if (!loaded) setLoaded(true);
        return;
      }
      let alive = true;
      pending = pending || loader();
      void pending
        .then((mod) => {
          const resolved = mod as { default?: React.ComponentType<Record<string, unknown>> };
          Comp = (resolved?.default ?? (mod as React.ComponentType<Record<string, unknown>>)) || null;
          if (alive && Comp) setLoaded(true);
        })
        .catch(() => {
          /* 单个弹层加载失败不影响播放器主界面 */
        });
      return () => {
        alive = false;
      };
    }, [loaded]);

    if (!Comp) return null;
    return React.createElement(Comp, props);
  };
}
