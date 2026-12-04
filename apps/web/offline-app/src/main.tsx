import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

import { JanetPlayer } from '@/components/JanetPlayer';
import { MediaLibraryView } from '@/components/MediaLibraryView';
import { consumeBack } from '@/lib/back-handler';
import { DEFAULT_PREFERENCES, type PlayerPreferences, type SessionUser } from '@/lib/types';
import type { SubtitleCue } from '@/lib/subtitle';
import { readGuestPrefs } from '@/lib/guest-prefs';
import { installFetchShim } from './fetch-shim';
import { installDemoBridge, isDemo } from './demo-boot';
import {
  episodesOf,
  listDone,
  offlinePlugin,
  readCues,
  toLibraryItem,
  type OfflineRaw,
} from './offline-store';
import { pathname, subscribe } from './router';

installDemoBridge();
installFetchShim();

// 离线壳里不需要（也不允许）站点 Service Worker：它会先接管 asset/视频请求并在断网时直接失败。
// 1) 注销所有注册；2) 如果当前文档仍被旧 worker 控制（注销对已加载的 client 不生效），
//    做一次带守卫的 reload —— 新文档就不再受 SW 控制，视频才能走本地文件。
if ('serviceWorker' in navigator) {
  void navigator.serviceWorker
    .getRegistrations()
    .then((regs) => Promise.all(regs.map((r) => r.unregister())))
    .then(() => {
      if (!navigator.serviceWorker.controller) return;
      const KEY = 'janet.offline.swReloaded';
      try {
        if (sessionStorage.getItem(KEY) === '1') return;
        sessionStorage.setItem(KEY, '1');
      } catch {
        return;
      }
      window.location.reload();
    })
    .catch(() => undefined);
}

const OFFLINE_USER: SessionUser = {
  isAuthenticated: true,
  userId: 'offline',
  username: 'offline',
  name: '离线模式',
  email: null,
  avatar: null,
};

function preferences(): PlayerPreferences {
  return { ...DEFAULT_PREFERENCES, ...(readGuestPrefs() ?? {}) };
}

function useRoute(): string {
  const [route, setRoute] = useState(() => pathname());
  useEffect(() => subscribe(() => setRoute(pathname())), []);
  return route;
}

function OfflineBanner() {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line bg-panel px-4 py-2 text-[13px] text-ink-2">
      <span className="flex items-center gap-2">
        <span className={`size-1.5 rounded-full ${isDemo ? 'bg-accent' : 'bg-amber-400'}`} />
        {isDemo ? '静态演示 · 真实组件与真实字幕，数据不离开浏览器' : '离线模式 · 仅显示本机已下载内容'}
      </span>
      {isDemo ? (
        <a
          className="rounded-lg border border-line-strong px-2.5 py-1 text-ink-1 transition-colors duration-150 hover:bg-raised"
          href="https://github.com/iamsee/janet"
          target="_blank"
          rel="noreferrer"
        >
          查看源码
        </a>
      ) : (
        <button
          type="button"
          className="rounded-lg border border-line-strong px-2.5 py-1 text-ink-1 transition-colors duration-150 hover:bg-raised"
          onClick={() => {
            if (navigator.onLine === false) {
              window.alert('当前没有网络，已下载的内容仍可继续学习');
              return;
            }
            window.location.href = `/?appv=${encodeURIComponent(__APP_VERSION__)}&r=${Date.now()}`;
          }}
        >
          回线上
        </button>
      )}
    </div>
  );
}

function LibraryScreen({ items }: { items: OfflineRaw[] }) {
  const libraryItems = items.map(toLibraryItem);
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <OfflineBanner />
      <MediaLibraryView
        items={libraryItems}
        totalCount={libraryItems.length}
        totalSubtitled={libraryItems.filter((i) => i.hasSubtitle).length}
        totalDocs={0}
        sources={[]}
        user={OFFLINE_USER}
        wordCount={0}
        coreCoverage={null}
        markTotal={0}
        isAdmin={false}
        initialLimit={libraryItems.length}
      />
    </div>
  );
}

function WatchScreen({ items, mediaId }: { items: OfflineRaw[]; mediaId: string }) {
  const raw = items.find((it) => it.id === mediaId);
  const [cues, setCues] = useState<SubtitleCue[] | null>(null);

  useEffect(() => {
    let alive = true;
    setCues(null);
    void readCues(mediaId).then((next) => {
      if (alive) setCues(next);
    });
    return () => {
      alive = false;
    };
  }, [mediaId]);

  if (!raw) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-canvas text-ink-2">
        <p>这条内容没有下载到本机</p>
        <a className="text-accent-ink underline" href="#/">
          返回离线库
        </a>
      </div>
    );
  }

  if (!cues) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas text-ink-2">
        <span className="animate-pulse">正在读取本机字幕…</span>
      </div>
    );
  }

  const item = toLibraryItem(raw);
  return (
    <JanetPlayer
      media={{
        id: item.id,
        title: item.title,
        series: item.series,
        seriesSlug: item.seriesSlug,
        episodeNumber: item.episodeNumber,
        filename: item.filename,
        ext: item.ext,
        durationSec: item.durationSec,
        videoCodec: item.videoCodec,
        audioCodec: item.audioCodec,
        width: item.width,
        height: item.height,
        sizeBytes: item.sizeBytes,
        hasSubtitle: item.hasSubtitle,
        subtitleFilename: item.hasSubtitle ? 'subtitles.json' : null,
        vocab: item.vocab,
      }}
      episodes={episodesOf(items, raw)}
      initialCues={cues}
      initialSavedWords={[]}
      initialPositionMs={raw.positionMs ?? 0}
      initialPlaybackRate={1}
      initialSubtitleOffsetMs={raw.subtitleOffsetMs ?? 0}
      initialPreferences={preferences()}
      initialCueIndex={null}
      initialRendition={{ status: 'done', progress: 100, ready: true }}
      initialQuality={null}
      initialPositionFromUrl={false}
      canEdit={false}
      user={OFFLINE_USER}
    />
  );
}

function App() {
  const route = useRoute();
  const [items, setItems] = useState<OfflineRaw[] | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () => {
      void listDone().then((next) => {
        if (alive) setItems(next);
      });
    };
    load();
    // 原生下载完成会写索引：回到前台/下载事件后刷新一次列表
    const plugin = offlinePlugin() as unknown as {
      addListener?: (name: string, cb: () => void) => unknown;
    } | null;
    let handle: { remove?: () => void } | null = null;
    try {
      const ret = plugin?.addListener?.('progress', load) as
        | Promise<{ remove?: () => void }>
        | { remove?: () => void }
        | undefined;
      if (ret && typeof (ret as Promise<{ remove?: () => void }>).then === 'function') {
        void (ret as Promise<{ remove?: () => void }>).then((h) => {
          handle = h;
        });
      } else if (ret) {
        handle = ret as { remove?: () => void };
      }
    } catch {
      /* 老壳没有 addListener 时忽略 */
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
      try {
        handle?.remove?.();
      } catch {
        /* ignore */
      }
    };
  }, []);

  useEffect(() => {
    window.__janetBack = () => {
      if (consumeBack()) return true;
      if (pathname() !== '/') {
        window.history.back();
        return true;
      }
      return false;
    };
    return () => {
      delete window.__janetBack;
    };
  }, []);

  if (!items) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas text-ink-2">
        <span className="animate-pulse">正在读取本机离线库…</span>
      </div>
    );
  }

  const watch = route.match(/^\/watch\/([^/?#]+)/);
  if (watch) return <WatchScreen items={items} mediaId={decodeURIComponent(watch[1])} />;
  return <LibraryScreen items={items} />;
}

declare global {
  interface Window {
    __janetBack?: () => boolean;
  }
}

const container = document.getElementById('root');
if (container) createRoot(container).render(<App />);
