'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BookMarked, FolderOpen, NotebookPen, UserRound } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * 移动端底部导航。
 * 为什么需要：360/320 下顶部要同时塞下「Logo + 标题 + 4 个图标 + 登录」，
 * 图标被压成 12px、还要靠猜；底部导航是手机上更常见的做法。
 * 只在「列表类」页面显示；播放器/阅读页有自己的底部操作条，不能叠。
 */
const ITEMS = [
  { href: '/', label: '媒体库', full: '媒体库', icon: FolderOpen, match: (p: string) => p === '/' },
  { href: '/wordbook', label: '生词本', full: '生词本', icon: BookMarked, match: (p: string) => p.startsWith('/wordbook') },
  { href: '/notes', label: '笔记', full: '收藏与笔记', icon: NotebookPen, match: (p: string) => p.startsWith('/notes') },
  { href: '/me', label: '我的', full: '我的', icon: UserRound, match: (p: string) => p.startsWith('/me') },
];

const HIDDEN_PREFIXES = ['/watch', '/read', '/offline'];

export function MobileTabBar() {
  const pathname = usePathname() || '/';
  const hidden = HIDDEN_PREFIXES.some((p) => pathname.startsWith(p));

  // 给 body 打标记：只有显示底部导航的页面才需要给 main 留出底部空间，
  // 播放器/阅读页有自己的底部操作条，不能多留。
  useEffect(() => {
    const root = document.documentElement;
    if (hidden) {
      document.body.classList.remove('has-tabbar');
      root.style.setProperty('--janet-tabbar', '0px');
      return undefined;
    }
    document.body.classList.add('has-tabbar');
    // 把「被导航占掉的高度」暴露成 CSS 变量，供浮动控件（如播放器悬浮球）避让。
    root.style.setProperty('--janet-tabbar', '64px');
    return () => {
      document.body.classList.remove('has-tabbar');
      root.style.setProperty('--janet-tabbar', '0px');
    };
  }, [hidden]);

  if (hidden) return null;

  return (
    <nav
      aria-label="主导航"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-panel/95 backdrop-blur-md md:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <ul className="mx-auto flex h-14 max-w-lg items-stretch">
        {ITEMS.map((item) => {
          const active = item.match(pathname);
          const Icon = item.icon;
          return (
            <li key={item.href} className="min-w-0 flex-1">
              <Link
                href={item.href}
                aria-label={item.full}
                title={item.full}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex h-full flex-col items-center justify-center gap-0.5 text-[11px] leading-none transition-colors',
                  active ? 'text-accent' : 'text-ink-3 hover:text-ink-2',
                )}
              >
                <Icon className="size-[18px]" strokeWidth={1.5} aria-hidden />
                <span className="truncate">{item.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
