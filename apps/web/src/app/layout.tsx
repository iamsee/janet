import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import './globals.css';
import { StorageMigrate } from '@/components/StorageMigrate';
import { query } from '@/lib/db';
import { getSessionUser, type SessionUser } from '@/lib/logto';
import { BackBridge } from '@/components/BackBridge';
import { ServiceWorkerRegistrar } from '@/components/ServiceWorkerRegistrar';
import { ThemeScript } from '@/components/ThemeScript';
import { StaleAssetGuard } from '@/components/StaleAssetGuard';
import { SignInGuard } from '@/components/SignInGuard';
import { MobileTabBar } from '@/components/MobileTabBar';

export const metadata: Metadata = {
  title: 'Janet · 英语精读播放器',
  description: 'B/S 英语视频精读与双语字幕学习平台 — 集成 Logto 认证、Pad 横向分屏字幕、即点即查词汇与生词本',
};

export const viewport: Viewport = {
  // 跟随系统配色给浏览器 UI（地址栏/状态栏）配同一底色；用户强制主题时由页面内 CSS 接管内容区
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#0e0f11' },
    { media: '(prefers-color-scheme: light)', color: '#f6f4f1' },
  ],
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

/**
 * 服务端读出用户显式选定的主题（只认 light/dark）。
 * system/缺失一律返回 null：交给 ThemeScript 跟随系统媒体查询。
 * 读库失败按“没存过”处理，绝不让主题把整个页面渲染拖挂。
 */
async function readExplicitTheme(userId: string | null): Promise<'light' | 'dark' | null> {
  if (!userId) return null;
  try {
    const rows = await query<{ preferences: { theme?: unknown } | null }>(
      'SELECT preferences FROM user_preferences WHERE user_id = $1',
      [userId]
    );
    const theme = rows[0]?.preferences?.theme;
    return theme === 'light' || theme === 'dark' ? theme : null;
  } catch (err) {
    console.error('[theme] read user_preferences failed:', err);
    return null;
  }
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // isvbytes 客户端壳（Tauri 壳）内部运行时，状态栏避让由原生窗口承担，
  // 页面 .safe-top 需归零，避免双重留白。壳会把 IsvbytesShell 写入 UA。
  const ua = (await headers()).get('user-agent') || '';
  const inShell = /IsvbytesShell/i.test(ua);
  const user = await getSessionUser().catch(
    () =>
      ({
        isAuthenticated: false,
        userId: null,
        username: null,
        name: null,
        email: null,
        avatar: null,
      }) as SessionUser
  );
  const explicitTheme = await readExplicitTheme(user.userId);
  return (
    /*
     * data-theme 默认暗色（避免 hydration 不匹配）：登录用户若存过显式主题，
     * 这里直接 SSR 出正确配色（首帧即对，不需等脚本）；其余情况由 ThemeScript
     * 在首帧前按 localStorage → 系统媒体查询补齐。
     * data-theme-source="server" 告诉脚本“别覆盖我，把服务端值镜像进 localStorage 即可”。
     */
    <html
      lang="zh-CN"
      data-theme={explicitTheme ?? 'dark'}
      data-theme-source={explicitTheme ? 'server' : undefined}
      suppressHydrationWarning
      className={inShell ? 'isvbytes-shell' : undefined}
    >
      <body className="min-h-screen bg-canvas text-ink antialiased selection:bg-accent/30">
        <StorageMigrate />
        <SignInGuard />
        <StaleAssetGuard />
        <ThemeScript />
        {children}
        <BackBridge />
        <ServiceWorkerRegistrar />
        <MobileTabBar />
      </body>
    </html>
  );
}
