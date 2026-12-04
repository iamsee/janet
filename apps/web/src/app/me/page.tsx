import Link from 'next/link';
import { LogIn } from 'lucide-react';
import { MeView } from '@/components/MeView';
import { TopNav } from '@/components/TopNav';
import { getLearnSummary } from '@/lib/learn';
import { getAdminLearnOverview } from '@/lib/learn-admin';
import { isAdminId } from '@/lib/roles';
import { getSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const metadata = { title: '我的 · Janet' };

export default async function MePage() {
  const user = await getSessionUser();

  if (!user.userId) {
    return (
      <div className="min-h-screen bg-canvas text-ink">
        <TopNav user={user} />
        <main className="mx-auto w-full max-w-[1104px] px-3 pb-20 pt-4 sm:px-6 sm:pt-6">
          <h1 className="text-[19px] font-medium leading-6 tracking-[-0.01em] text-ink sm:text-2xl sm:leading-7">
            我的
          </h1>
          <section className="mt-3 rounded-panel border border-line bg-surface p-4 sm:p-5">
            <p className="text-[13px] font-medium leading-5 text-ink">登录后同步学习记录</p>
            <p className="mt-1 text-xs leading-5 text-ink-2">
              时长、连续天数、生词与句式都挂在账号下，换设备接着算；设置本身不登录也能用。
            </p>
            <a
              href="/api/auth/sign-in"
              className="mt-3 inline-flex h-10 items-center gap-2 rounded-control bg-accent px-4 text-[13px] font-medium text-white transition-colors hover:bg-accent/90"
            >
              <LogIn className="size-4" strokeWidth={1.5} />
              登录
            </a>
          </section>
          <p className="mt-3 text-[11px] leading-5 text-ink-3">
            右上角齿轮可以改主题、播放与字幕、清除缓存 —— 不需要登录。
            <Link href="/" className="ml-1 text-accent-ink hover:underline">
              先去媒体库
            </Link>
          </p>
        </main>
      </div>
    );
  }

  const [summary, admin] = await Promise.all([
    getLearnSummary(user.userId, 'year'),
    isAdminId(user.userId) ? getAdminLearnOverview() : Promise.resolve(null),
  ]);

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <TopNav user={user} />
      <main>
        <MeView initial={summary} admin={admin} user={user} />
      </main>
    </div>
  );
}
