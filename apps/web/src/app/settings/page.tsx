import { getSessionUser } from '@/lib/logto';
import { TopNav } from '@/components/TopNav';
import { SettingsClient } from './SettingsClient';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const metadata = { title: '设置 · Janet' };

export default async function SettingsPage() {
  const user = await getSessionUser();
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <TopNav user={user} />
      <main className="mx-auto w-full max-w-2xl px-3 pb-20 pt-4 sm:px-6 sm:py-8">
        <h1 className="text-[19px] font-medium leading-6 tracking-[-0.01em] sm:text-xl sm:leading-7">设置</h1>
        <p className="mt-1 text-[11px] leading-5 text-ink-2 sm:text-xs">登录后同步到其它设备；未登录保存在本机。</p>
        <SettingsClient authenticated={Boolean(user.userId)} />
      </main>
    </div>
  );
}
