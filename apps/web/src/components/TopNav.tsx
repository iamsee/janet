'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BookMarked, Bookmark, Film, LogIn, Quote, Settings } from 'lucide-react';
import type { SessionUser } from '@/lib/logto';
import { cn } from '@/lib/utils';
import { buttonVariants } from '@/components/ui/button';

interface TopNavProps {
  user: SessionUser;
  wordCount?: number;
}

/**
 * 全站顶栏。
 *
 * 入口纪律（一个功能只有一个入口，且不随登录状态消失）：
 * - 设置：右上角齿轮，桌面/手机、登录/未登录都在；
 * - 账号：桌面右上角头像（=「我的」），手机由底部导航的「我的」承担；
 * - 一级栏目：媒体库 / 生词本 / 句式本 / 收藏与笔记，手机由底部导航承担。
 * 因此这里不再有账号下拉菜单 —— 它以前把「我的 / 设置 / 退出」和上面三处重复了一遍。
 */
export function TopNav({ user, wordCount }: TopNavProps) {
  const pathname = usePathname();
  const settingsActive = pathname === '/settings';

  const navItems = [
    { href: '/', label: '媒体库', icon: Film },
    { href: '/wordbook', label: '生词本', icon: BookMarked, count: wordCount },
    { href: '/patterns', label: '句式本', icon: Quote },
    { href: '/notes', label: '收藏与笔记', icon: Bookmark },
  ];

  return (
    <header
      className="sticky top-0 z-30 border-b border-line bg-canvas/95 backdrop-blur-md"
      style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
    >
      <div className="mx-auto flex h-13 max-w-[1440px] items-center justify-between gap-2 px-3 sm:h-14 sm:px-6">
        <div className="flex min-w-0 items-center gap-2 sm:gap-6">
          <Link href="/" className="flex shrink-0 items-center gap-2">
            <img src="/icons/icon-192.png" alt="Janet" className="size-7 rounded-control object-cover" />
            <span className="whitespace-nowrap text-[13px] font-medium tracking-tight text-ink">
              Janet
            </span>
          </Link>

          <nav className="hidden items-center gap-0.5 md:flex sm:gap-1">
            {navItems.map((item) => {
              const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    buttonVariants({ variant: active ? 'secondary' : 'ghost', size: 'sm' }),
                    'gap-1.5 px-2 sm:px-2.5'
                  )}
                >
                  <Icon className="size-4" strokeWidth={1.5} />
                  <span className="hidden sm:inline">{item.label}</span>
                  {typeof item.count === 'number' && item.count > 0 && (
                    <span className="font-mono text-[11px] tabular-nums text-ink-3">
                      {item.count}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Link
            href="/settings"
            aria-label="设置"
            title="设置"
            aria-current={settingsActive ? 'page' : undefined}
            className={cn(
              'inline-flex size-11 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink md:size-9',
              settingsActive && 'bg-ink/5 text-ink'
            )}
          >
            <Settings className="size-[18px] md:size-4" strokeWidth={1.5} />
          </Link>

          {user.isAuthenticated ? (
            <Link
              href="/me"
              aria-label="我的"
              title="我的"
              className="hidden min-h-9 items-center gap-2 rounded-full border border-line bg-ink/5 py-1 pl-1 pr-2.5 text-[13px] text-ink transition-colors hover:border-line-strong hover:bg-ink/10 md:flex"
            >
              {user.avatar ? (
                <img src={user.avatar} alt="" className="size-7 shrink-0 rounded-full object-cover" />
              ) : (
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-[11px] font-medium text-white">
                  {(user.name || user.username || user.email || 'U').slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="max-w-[140px] truncate">
                {user.name || user.username || user.email?.split('@')[0] || '用户'}
              </span>
            </Link>
          ) : (
            <a
              href="/api/auth/sign-in"
              className={cn(buttonVariants({ variant: 'primary', size: 'sm' }), 'gap-1.5')}
            >
              <LogIn className="size-4" strokeWidth={1.5} />
              <span>登录</span>
            </a>
          )}
        </div>
      </div>
    </header>
  );
}
