'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PlayerSettingsPanel } from '@/components/PlayerSettingsPanel';
import { cn } from '@/lib/utils';
import { DEFAULT_PREFERENCES, type PlayerPreferences } from '@/lib/types';
import { readGuestPrefs, writeGuestPrefs } from '@/lib/guest-prefs';
import {
  applyTheme,
  isThemeMode,
  readTheme,
  THEME_EVENT,
  THEME_OPTIONS,
  watchSystemTheme,
  type ThemeMode,
} from '@/lib/theme';

/** 偏好是连点密集区（开关/滑块），落库前合并成一次写入 */
const SAVE_DEBOUNCE_MS = 400;

/** /api/preferences 里除播放偏好外还带着这两项跨设备设置 */
type SyncedPreferences = PlayerPreferences & { theme?: ThemeMode };
type PrefsResponse = { preferences?: Partial<SyncedPreferences>; authenticated?: boolean };

function Row({
  title,
  desc,
  descId,
  children,
}: {
  title: string;
  desc?: string;
  descId?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-4 border-b border-line px-3 py-3 last:border-b-0 sm:px-4 sm:py-4">
      <div className="min-w-0 flex-1">
        <div className="text-[14px] text-ink">{title}</div>
        {desc && (
          <div id={descId} className="mt-1 text-[12px] leading-5 text-ink-2">
            {desc}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** 分区标题：和外层的「外观」块保持同一节奏 */
function SectionHead({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="border-b border-line px-3 py-3 sm:px-4 sm:py-4">
      <div className="text-[14px] text-ink">{title}</div>
      <div className="mt-1 text-[12px] leading-5 text-ink-2">{desc}</div>
    </div>
  );
}

type UpdateInfo = {
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string;
  changelog: string;
};

export function SettingsClient({ authenticated: initialAuthenticated = false }: { authenticated?: boolean }) {
  // 主题首屏先占位 system，挂载后立刻同步真实值（防闪白脚本已经把 data-theme 写好了，这里只对齐 UI）
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [prefs, setPrefs] = useState<PlayerPreferences>(DEFAULT_PREFERENCES);
  const [authenticated, setAuthenticated] = useState(initialAuthenticated);
  // App 壳内才有 JanetUpdate 插件；浏览器里这两项隐藏，保证"设置内容"只有一套
  const [hasUpdater, setHasUpdater] = useState(false);
  const [checking, setChecking] = useState(false);
  const [version, setVersion] = useState('');
  const [updateMsg, setUpdateMsg] = useState('');
  const [clearing, setClearing] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** 只提交本次改动的键：服务端按 JSONB `||` 合并，不会覆盖没提交的设置 */
  const putPreferences = useCallback((patch: Partial<SyncedPreferences>) => {
    void fetch('/api/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }).catch(() => {
      /* 未登录 401 / 断网都忽略：本机已经生效，不要打断操作 */
    });
  }, []);

  // 挂载：先对齐本机状态（不闪），登录后再用服务端偏好覆盖成跨设备值
  useEffect(() => {
    setTheme(readTheme());
    // 未登录的播放偏好存在本机；没有镜像就保持默认值
    const guest = readGuestPrefs();
    if (guest) setPrefs({ ...DEFAULT_PREFERENCES, ...guest });
    const cap = (window as unknown as Record<string, unknown>).Capacitor as
      | { isNativePlatform?: boolean; Plugins?: Record<string, unknown> }
      | undefined;
    setHasUpdater(Boolean(cap?.isNativePlatform && cap.Plugins?.JanetUpdate));
    // 其它入口（别的标签页 / 其它页面组件）改了主题时保持一致
    const onTheme = () => setTheme(readTheme());
    window.addEventListener(THEME_EVENT, onTheme);
    window.addEventListener('storage', onTheme);
    const unwatch = watchSystemTheme();

    let cancelled = false;
    fetch('/api/preferences', { cache: 'no-store' })
      .then((res) => (res.ok ? (res.json() as Promise<PrefsResponse>) : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (typeof data.authenticated === 'boolean') setAuthenticated(data.authenticated);
        const remote = data.preferences;
        if (!remote) return;
        const { theme: remoteTheme, ...playerPrefs } = remote;
        // 未登录时接口只会回默认值，套上去等于把本机改动抹掉
        if (data.authenticated === true) setPrefs({ ...DEFAULT_PREFERENCES, ...playerPrefs });
        // 服务端值回灌本机：离线/未登录路径继续读到同一份设置
        if (isThemeMode(remoteTheme)) {
          setTheme(remoteTheme);
          applyTheme(remoteTheme);
        }
      })
      .catch(() => { /* 未登录或网络异常：保持本机状态 */ });

    return () => {
      cancelled = true;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      window.removeEventListener(THEME_EVENT, onTheme);
      window.removeEventListener('storage', onTheme);
      unwatch();
    };
  }, []);

  const plugin = () => {
    const cap = (window as unknown as Record<string, unknown>).Capacitor as
      | { Plugins?: { JanetUpdate?: { checkUpdate: (o?: object) => Promise<UpdateInfo>; downloadAndInstall: (o?: object) => Promise<void> } } }
      | undefined;
    return cap?.Plugins?.JanetUpdate;
  };

  const checkUpdate = async () => {
    const p = plugin();
    if (!p || checking) return;
    setChecking(true);
    setUpdateMsg('');
    try {
      const info = await p.checkUpdate();
      setVersion(info.currentVersion);
      if (!info.updateAvailable) {
        setUpdateMsg(`已是最新版本（v${info.currentVersion}）`);
      } else {
        let notes = '';
        try { notes = (JSON.parse(info.changelog || '[]') as string[]).map((s) => `· ${s}`).join('\n'); } catch { /* ignore */ }
        const ok = window.confirm(`发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}）\n\n${notes}\n\n立即下载并安装？`);
        if (ok) {
          setUpdateMsg('正在下载并安装…');
          await p.downloadAndInstall();
        } else {
          setUpdateMsg(`有新版本 v${info.latestVersion} 待更新`);
        }
      }
    } catch {
      setUpdateMsg('检查更新失败，请确认网络后重试');
    } finally {
      setChecking(false);
    }
  };

  /** 只清网页缓存：Service Worker + CacheStorage + WebView HTTP cache；不动原生离线视频。 */
  const clearWebCache = async () => {
    if (clearing) return;
    if (!window.confirm('清除网页缓存并重新加载？不会删除已下载的离线视频。')) return;
    setClearing(true);
    setUpdateMsg('');
    try {
      const cap = (window as unknown as Record<string, unknown>).Capacitor as
        | { Plugins?: { JanetCache?: { clear?: () => Promise<void> } } }
        | undefined;
      try { await cap?.Plugins?.JanetCache?.clear?.(); } catch { /* 旧版没有插件时继续清 Web 层 */ }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      window.location.reload();
    } catch {
      setClearing(false);
      setUpdateMsg('清除缓存失败，请稍后重试');
    }
  };

  // 选中即生效：写 localStorage、立刻改 data-theme、广播给其它页面，并同步到账号
  const pickTheme = (mode: ThemeMode) => {
    setTheme(mode);
    applyTheme(mode);
    if (authenticated) putPreferences({ theme: mode });
  };

  // 播放偏好：先本地生效，再 400ms 后合并落库（连点滑块只发一次）
  const handlePrefsChange = useCallback(
    (next: PlayerPreferences) => {
      setPrefs(next);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      // 未登录：没有可写的账号，立刻落到本机，刷新/下次打开仍然生效
      if (!authenticated) {
        writeGuestPrefs(next);
        return;
      }
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        putPreferences(next);
      }, SAVE_DEBOUNCE_MS);
    },
    [authenticated, putPreferences]
  );

  return (
    <>
      <Card className="mt-4 overflow-hidden sm:mt-6">
        <div className="border-b border-line px-4 py-4">
          <div className="text-[14px] text-ink">外观</div>
          <div className="mt-1 text-[12px] leading-5 text-ink-2">
            跟随系统会随设备切换；登录后跨设备同步。
          </div>
          <div role="radiogroup" aria-label="外观" className="mt-3 grid grid-cols-3 gap-1">
            {THEME_OPTIONS.map((opt) => {
              const active = theme === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => pickTheme(opt.value)}
                  className={cn(
                    buttonVariants({ variant: active ? 'secondary' : 'outline', size: 'sm' }),
                    'justify-center'
                  )}
                >
                  {active && <Check className="size-3.5" strokeWidth={2} />}
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

      </Card>

      <Card className="mt-4 overflow-hidden sm:mt-6">
        <SectionHead title="播放与字幕" desc="播放页与这里共用同一套偏好，改完立即生效。" />
        {!authenticated && (
          <div className="border-b border-line px-4 py-2 text-[12px] leading-5 text-ink-2">
            登录后跨设备同步；未登录仅本机生效
          </div>
        )}
        <div className="px-4 py-1">
          <PlayerSettingsPanel preferences={prefs} onChange={handlePrefsChange} />
        </div>
      </Card>

      <Card className="mt-4 overflow-hidden sm:mt-6">
        <Row title="清除网页缓存" desc="清掉旧页面/脚本缓存并重新加载；不会删除已下载的离线视频。">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void clearWebCache()}
            disabled={clearing}
          >
            {clearing ? '清理中…' : '清除缓存'}
          </Button>
        </Row>

        {hasUpdater && (
          <Row title="应用版本" desc={version ? `当前 v${version}` : '检查后显示当前版本'}>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void checkUpdate()}
              disabled={checking}
            >
              {checking ? '检查中…' : '检查更新'}
            </Button>
          </Row>
        )}
      </Card>

      {updateMsg && <div className="mt-3 text-[12px] leading-5 text-ink-2">{updateMsg}</div>}
    </>
  );
}
