import React from 'react';
import { navigate } from '../router';

/**
 * next/link 的最小垫片：保持 `<a>` 语义，但点击交给 hash 路由，
 * 这样共用组件里的 `/watch/<id>`、`/` 在离线包里都能正确跳转。
 */
export default function Link({
  href,
  children,
  onClick,
  ...rest
}: {
  href: string | { pathname?: string };
  children?: React.ReactNode;
  onClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
} & Record<string, unknown>) {
  const url = typeof href === 'string' ? href : href?.pathname || '/';
  return (
    <a
      href={`#${url}`}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(url);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}
