import type { Metadata } from 'next';

// 离线兜底页：纯静态标记、零客户端 API —— 才能被 Serwist 在 install 阶段整页 precache。
// force-static 是必须的：根 layout 读取 headers()（用于 isvbytes 壳判定）会把整棵树变成动态渲染，
// 这里强制该路由静态化，headers() 在预渲染时返回空值，isvbytes-shell 分支不生效即可。
export const dynamic = 'force-static';

export const metadata: Metadata = {
  title: '离线 · Janet',
  description: '当前处于离线状态，已下载的内容仍可继续学习。',
  robots: { index: false, follow: false },
};

export default function OfflinePage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <span
        aria-hidden
        className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface text-accent"
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M2 8.8a16 16 0 0 1 20 0" />
          <path d="M5.5 12.4a10.5 10.5 0 0 1 13 0" />
          <path d="M9 15.9a5 5 0 0 1 6 0" />
          <circle cx="12" cy="19.3" r="1" fill="currentColor" stroke="none" />
          <path d="M3 3l18 18" stroke="currentColor" strokeWidth="2" />
        </svg>
      </span>

      <h1 className="text-lg font-medium text-ink">当前处于离线状态</h1>

      <p className="max-w-sm text-sm leading-relaxed text-ink-2">
        网络连接已断开，暂时无法加载新的课程与字幕。
        <br />
        已下载或缓存过的内容仍可正常打开继续学习。
      </p>

      <a
        href="/"
        className="mt-2 rounded-full bg-accent px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink"
      >
        重试
      </a>

      <p className="mt-1 text-xs text-ink-3">
        提示：恢复网络后刷新即可继续。安装到桌面后在飞行模式下也能打开已缓存页面。
      </p>
    </main>
  );
}
