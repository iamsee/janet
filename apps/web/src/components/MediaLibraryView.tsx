'use client';

import Link from 'next/link';
import { CoreStandardBadge } from './CoreStandardBadge';

import { useRouter } from 'next/navigation';
import {
  Bookmark,
  Clapperboard,
  Clock,
  Languages,
  Download,
  FileText,
  ChevronDown,
  Folder,
  FolderOpen,
  Globe2,
  Headphones,
  Loader2,
  Lock,
  MoreHorizontal,
  Info,
  Play,
  ScanText,
  Search,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { startTransition, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LibraryResourceItem, ResourceSourceConfig, SessionUser } from '@/lib/types';
import { formatMsClock } from '@/lib/subtitle';
import { getOfflinePlugin, subscribeProgress, type OfflineItemState } from '@/lib/offline-client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ResourceSourcesModal } from './ResourceSourcesModal';
import { VisibilityManager } from '@/components/VisibilityManager';
import { PresenceBadge } from '@/components/PresenceBadge';
import { TopNav } from './TopNav';

/**
 * 列表全量数据的内存缓存：从播放页返回时直接复用，避免每次都重新下载/解析 ~500KB JSON。
 * 30s 内不重复请求；过期后先用缓存渲染，再后台刷新（SWR）。
 */
let mediaCache: { at: number; userId: string; items: LibraryResourceItem[] } | null = null;
const MEDIA_CACHE_TTL = 30_000;

/**
 * 延迟任务的「进行中」判定：'dispatched' 是 App 已把任务交给 Duty、
 * 本地表只等回填的状态，语义与 queued/running 一样需要继续轮询。
 */
function isJobActive(status?: string | null): boolean {
  return status === 'queued' || status === 'running' || status === 'dispatched';
}


interface MediaLibraryViewProps {
  items: LibraryResourceItem[];
  /** 全库总数（RSC 只下发前 N 条，统计口径仍用全库） */
  totalCount: number;
  /** 首屏窗口预算；剩余条目在浏览器空闲时补齐 */
  initialLimit?: number;
  totalSubtitled?: number;
  totalDocs?: number;
  sources: ResourceSourceConfig[];
  user: SessionUser;
  wordCount: number;
  /** 核心词表覆盖（服务端按账号算；未登录为 null） */
  coreCoverage?: { pct: number; learned: number; total: number } | null;
  markTotal: number;
  isAdmin: boolean;
}

interface SearchHit {
  id: string;
  kind: string;
  title: string;
  series: string;
  ext: string;
  matchType: 'filename' | 'content';
  snippet: string;
  isScanned?: boolean;
}

function formatSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 1) return `${Math.round(mb)} MB`;
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

function isDocKind(kind: string): boolean {
  return kind === 'pdf' || kind === 'document' || kind === 'text';
}

function resourceHref(item: { id: string; kind: string }): string {
  return isDocKind(item.kind) ? `/read/${item.id}` : `/watch/${item.id}`;
}

export function MediaLibraryView({
  items: initialItems,
  sources,
  user,
  wordCount,
  coreCoverage = null,
  markTotal,
  isAdmin,
  totalCount: totalCountProp,
  initialLimit,
  totalSubtitled: totalSubtitledProp,
  totalDocs: totalDocsProp,
}: MediaLibraryViewProps) {
  const router = useRouter();
  /** 每个分类展开后首批渲染多少张卡（其余滚动/点按懒加载） */
  const groupPage = Math.min(12, Math.max(8, initialLimit ?? 12));
  const cachedItems =
    mediaCache && mediaCache.userId === (user.userId || '') && Date.now() - mediaCache.at < MEDIA_CACHE_TTL
      ? mediaCache.items
      : null;
  const [items, setItems] = useState<LibraryResourceItem[]>(cachedItems ?? initialItems);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  /** 全量是否已经进内存：SSR 只下发前 N 条，其余等空闲再拉 */
  const [libraryComplete, setLibraryComplete] = useState<boolean>(
    () => Boolean(cachedItems) || initialItems.length >= totalCountProp
  );
  /** 补齐全库失败（重试用尽）→ 底部给一个「点此重试」，别让人对着「正在载入」干等 */
  const [libraryError, setLibraryError] = useState(false);
  const libraryLoadRef = useRef<() => void>(() => {});
  const [searchText, setSearchText] = useState('');
  /** 已展开的分组 slug；默认空集合 = 全部折叠（资源多了以后按需展开） */
  const [expandedSeries, setExpandedSeries] = useState<Set<string>>(new Set());

  // 本地记忆放到 mount 之后读，避免 SSR/CSR 首屏不一致（React #418）
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem('janet.libraryExpanded');
      if (raw) setExpandedSeries(new Set(JSON.parse(raw) as string[]));
    } catch {
      /* ignore */
    }
  }, []);

  const toggleSeries = (slug: string) => {
    setExpandedSeries((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      try {
        window.localStorage.setItem('janet.libraryExpanded', JSON.stringify([...next]));
      } catch {
        // ignore
      }
      return next;
    });
  };
  const [subFilter, setSubFilter] = useState<'all' | 'subtitled' | 'docs' | 'recent' | 'offline'>('all');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'mine' | 'public'>('all');
  /** 每个分类已加载条数：只对「已展开」的分类生效，持久化到 localStorage，返回列表时恢复 */
  const [groupCounts, setGroupCounts] = useState<Record<string, number>>(() => {
    try {
      const raw = window.localStorage.getItem('janet.libraryGroupCounts');
      if (raw) return JSON.parse(raw) as Record<string, number>;
    } catch {
      /* ignore */
    }
    return {};
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('janet.libraryGroupCounts', JSON.stringify(groupCounts));
    } catch {
      /* ignore */
    }
  }, [groupCounts]);
  const groupLimit = (slug: string) => groupCounts[slug] ?? groupPage;
  const growGroup = (slug: string, total: number) => {
    setGroupCounts((prev) => ({
      ...prev,
      [slug]: Math.min(total, (prev[slug] ?? groupPage) + groupPage),
    }));
  };
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  /** 卡片菜单改为 fixed 定位（.cv-card 的 content-visibility 会裁掉 absolute 菜单） */
  const [menuRect, setMenuRect] = useState<{ top: number; left: number } | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);

  useEffect(() => {
    if (!menuOpenId) return;
    const onDown = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el?.closest('[data-card-menu]')) setMenuOpenId(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpenId(null);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpenId]);

  useEffect(() => {
    if (!activityOpen) return;
    const onDown = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el?.closest('[data-activity-menu]')) setActivityOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActivityOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [activityOpen]);
  const [storage, setStorage] = useState<{ usedText: string; quotaText: string; percent: number } | null>(null);

  useEffect(() => {
    let alive = true;
    fetch('/api/storage')
      .then((r) => r.json())
      .then((d) => {
        if (alive && d?.quotaText) setStorage({ usedText: d.usedText, quotaText: d.quotaText, percent: d.percent || 0 });
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  const [sourcesModalOpen, setSourcesModalOpen] = useState(false);
  const [searchingContent, setSearchingContent] = useState(false);
  const [contentHits, setContentHits] = useState<SearchHit[] | null>(null);
  // App 壳（Capacitor）内的离线状态：浏览器里恒为空，界面行为与原版一致
  const [offlineMap, setOfflineMap] = useState<Record<string, OfflineItemState>>({});
  const [inApp, setInApp] = useState(false);

  useEffect(() => {
    const plugin = getOfflinePlugin();
    if (!plugin) return;
    setInApp(true);
    let alive = true;
    const applyList = (items: OfflineItemState[]) => {
      setOfflineMap((prev) => {
        const next: Record<string, OfflineItemState> = {};
        for (const it of items) next[it.id] = it;
        try {
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
        } catch {
          // ignore
        }
        return next;
      });
    };
    const sync = () => {
      plugin
        .listOffline()
        .then((res: { items?: OfflineItemState[] }) => {
          if (!alive) return;
          applyList(res.items || []);
        })
        .catch(() => {});
    };
    sync();
    const unsub = subscribeProgress((info) => {
      setOfflineMap((prev) => ({
        ...prev,
        [info.mediaId]: {
          ...(prev[info.mediaId] || { id: info.mediaId, status: 'downloading' as const }),
          id: info.mediaId,
          status: info.status as OfflineItemState['status'],
          progress: info.progress,
          ...(typeof info.downloadedBytes === 'number' && info.downloadedBytes > 0
            ? { downloadedBytes: info.downloadedBytes }
            : {}),
          ...(typeof info.totalBytes === 'number' && info.totalBytes > 0
            ? { totalBytes: info.totalBytes }
            : {}),
        },
      }));
    });
    // 原生事件可能因系统限制丢失（后台/Activity 重建/通知被清）：用可见性事件 + 定时兜底同步
    const onVisible = () => {
      if (document.visibilityState === 'visible') sync();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('pageshow', onVisible);
    const timer = window.setInterval(onVisible, 2500);
    return () => {
      alive = false;
      unsub();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('pageshow', onVisible);
      window.clearInterval(timer);
    };
  }, []);

  /** 等 480p 就绪（没有就自动排队），最多约 30 分钟；期间把进度写回卡片 */
  const ensureRendition = async (item: LibraryResourceItem): Promise<boolean> => {
    const needs480 = item.kind === 'video' && !(item.width && item.width <= 480) && !(item.height && item.height <= 480);
    if (!needs480) return true;
    if (item.rendition480?.status === 'done') return true;

    // 没在跑就先排队（服务端幂等，重复点不会产生多条任务）
    if (!isJobActive(item.rendition480?.status)) {
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, rendition480: { status: 'queued', progress: 0 } } : x)));
      try {
        await fetch(`/api/media/${item.id}/rendition`, { method: 'POST' });
      } catch {
        return false;
      }
    }

    const deadline = Date.now() + 30 * 60 * 1000;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`/api/media/${item.id}/rendition`, { cache: 'no-store' }).then((x) => x.json());
        const status = r?.status || 'queued';
        const progress = Number(r?.progress) || 0;
        setItems((prev) =>
          prev.map((x) => (x.id === item.id ? { ...x, rendition480: { status, progress } } : x))
        );
        if (status === 'done' && r?.ready) return true;
        if (status === 'error') return false;
      } catch {
        /* 网络抖动：继续轮询 */
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    return false;
  };

  /** App 内离线诊断：把关键环节一次性打出来（插件/会话/HEAD/Range/上次错误） */
  const runOfflineDiag = async (item: LibraryResourceItem) => {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: boolean } }).Capacitor;
    const plugin = getOfflinePlugin();
    const lines: string[] = [
      `native=${cap?.isNativePlatform ? 'yes' : 'no'} plugin=${plugin ? 'yes' : 'no'}`,
    ];
    try {
      const me = await fetch('/api/auth/me', { cache: 'no-store' }).then((r) => r.json());
      lines.push(`session=${me?.userId || 'none'}`);
    } catch (e) {
      lines.push(`session=fail ${String(e).slice(0, 80)}`);
    }
    try {
      const head = await fetch(`/api/media/${item.id}/stream?q=480p`, { method: 'HEAD' });
      lines.push(`HEAD /stream=${head.status}`);
    } catch (e) {
      lines.push(`HEAD fail ${String(e).slice(0, 80)}`);
    }
    try {
      const r = await fetch(`/api/media/${item.id}/stream?q=480p`, { headers: { Range: 'bytes=0-0' } });
      lines.push(`GET range=${r.status}`);
    } catch (e) {
      lines.push(`GET fail ${String(e).slice(0, 80)}`);
    }
    try {
      const st = await plugin?.listOffline?.();
      const mine = (st?.items || []).find((x) => x.id === item.id);
      lines.push(`offline items=${st?.items?.length ?? 0}`);
      if (mine) lines.push(`status=${mine.status}${mine.error ? ` error=${mine.error}` : ''}`);
    } catch (e) {
      lines.push(`list fail ${String(e).slice(0, 80)}`);
    }
    window.alert(lines.join('\n'));
  };

  const offlineDownload = async (item: LibraryResourceItem) => {
    const plugin = getOfflinePlugin();
    if (!plugin) return;

    // 关键：没 480p 就先自动转码并显示进度，转完再下载（不再直接失败）
    const ready = await ensureRendition(item);
    if (!ready) return;

    void plugin
      .download({
        mediaId: item.id,
        title: item.title,
        series: item.series,
        sizeBytes: item.sizeBytes,
        hasSubtitle: Boolean(item.hasSubtitle),
        // 离线库要复用同一套卡片/播放器：把首屏需要的元信息一起存进本机索引
        meta: JSON.stringify({
          durationSec: item.durationSec,
          filename: item.filename,
          ext: item.ext,
          kind: item.kind,
          seriesSlug: item.seriesSlug,
          episodeNumber: item.episodeNumber,
          vocab: item.vocab ?? null,
        }),
      } as never)
      .catch(() => {});
    setOfflineMap((prev) => ({
      ...prev,
      [item.id]: { id: item.id, status: 'downloading', progress: 0 },
    }));
  };

  const offlineCancel = (id: string) => {
    const plugin = getOfflinePlugin();
    if (!plugin) return;
    void plugin.cancel({ mediaId: id }).catch(() => {});
    setOfflineMap((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const offlineRemove = (id: string) => {
    const plugin = getOfflinePlugin();
    if (!plugin) return;
    void plugin.remove({ mediaId: id }).catch(() => {});
    setOfflineMap((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  // 回到列表时拉一次最新任务状态：在播放页触发的字幕/480p 任务也能立刻看到进度。
  // 首屏只带窗口内的 N 条，这里补齐全库。
  //
  // 2026-12-02 修复：原来放在 requestIdleCallback(2000ms) 里，弱机/忙时会被一直往后拖，
  // 用户看到的就是「分类只出来几个，往下滑到底就卡住」。改成挂载即拉 + 失败退避重试，
  // 并在补全前显示「正在载入全部资源」，不再让人以为到底了。
  useEffect(() => {
    let alive = true;
    let attempt = 0;
    let timer: number | null = null;
    const load = () => {
      setLibraryError(false);
      // 30s 内的缓存直接命中，不再发请求
      const cached =
        mediaCache && mediaCache.userId === (user.userId || '') && Date.now() - mediaCache.at < MEDIA_CACHE_TTL
          ? mediaCache.items
          : null;
      if (cached) {
        if (alive && cached !== itemsRef.current) startTransition(() => setItems(cached));
        setLibraryComplete(true);
        return;
      }
      void fetch('/api/media', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((d: { items?: LibraryResourceItem[] }) => {
          if (!alive || !d?.items) return;
          const nextItems = d.items;
          mediaCache = { at: Date.now(), userId: user.userId || '', items: nextItems };
          startTransition(() => {
            setItems(nextItems);
            setLibraryComplete(true);
          });
        })
        .catch(() => {
          if (!alive) return;
          attempt += 1;
          if (attempt <= 4) timer = window.setTimeout(load, 1200 * attempt);
          else setLibraryError(true);
        });
    };
    libraryLoadRef.current = load;
    load();
    return () => {
      alive = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  const refreshLibrary = async () => {
    try {
      const resp = await fetch('/api/media');
      const data = (await resp.json()) as { items?: LibraryResourceItem[] };
      if (data.items) {
        mediaCache = { at: Date.now(), userId: user.userId || '', items: data.items };
        setItems(data.items);
      }
      router.refresh();
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const q = searchText.trim();
    if (q.length < 2) {
      setContentHits(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearchingContent(true);
      try {
        const resp = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
        const data = (await resp.json()) as { results?: SearchHit[] };
        if (!cancelled) {
          setContentHits((data.results || []).filter((r) => r.matchType === 'content'));
        }
      } finally {
        if (!cancelled) setSearchingContent(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchText]);

  const recentItems = useMemo(
    () =>
      items
        .filter((i) => i.progress && i.progress.positionMs > 0)
        .sort(
          (a, b) =>
            new Date(b.progress!.updatedAt).getTime() -
            new Date(a.progress!.updatedAt).getTime()
        )
        .slice(0, 4),
    [items]
  );

  const toggleShare = async (item: LibraryResourceItem) => {
    const prevVis: 'public' | 'private' = item.visibility === 'public' ? 'public' : 'private';
    const next: 'public' | 'private' = prevVis === 'public' ? 'private' : 'public';
    const patch = (vis: 'public' | 'private') =>
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, visibility: vis } : x)));
    patch(next);
    try {
      const resp = await fetch(`/api/media/${item.id}/visibility`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visibility: next }),
      });
      if (!resp.ok) patch(prevVis);
    } catch {
      patch(prevVis);
    }
  };

  const triggerSubtitleRegen = async (item: LibraryResourceItem) => {
    const ok = window.confirm(
      `重新生成《${item.title}》的双语字幕？\n\n会整片重新识别 + 翻译（约几分钟），旧字幕自动备份。`
    );
    if (!ok) return;
    setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, subtitleRegen: { status: 'queued', progress: 0 } } : x)));
    try {
      const resp = await fetch(`/api/media/${item.id}/subtitles/regen`, { method: 'POST' });
      if (!resp.ok && resp.status !== 409) {
        setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, subtitleRegen: null } : x)));
      }
    } catch {
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, subtitleRegen: null } : x)));
    }
  };

  const triggerRendition = async (item: LibraryResourceItem) => {
    setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, rendition480: { status: 'queued', progress: 0 } } : x)));
    try {
      const resp = await fetch(`/api/media/${item.id}/rendition`, { method: 'POST' });
      if (!resp.ok) {
        setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, rendition480: null } : x)));
      }
    } catch {
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, rendition480: null } : x)));
    }
  };

  useEffect(() => {
    const running = items.filter(
      (i) =>
        isJobActive(i.rendition480?.status) ||
        isJobActive(i.subtitleRegen?.status)
    );
    if (running.length === 0) return;
    let alive = true;
    const timer = setInterval(async () => {
      const updates = await Promise.all(
        running.map(async (i) => {
          try {
            const jobs: { rendition?: unknown; regen?: unknown } = {};
            if (isJobActive(i.rendition480?.status)) {
              jobs.rendition = await (await fetch(`/api/media/${i.id}/rendition`)).json();
            }
            if (isJobActive(i.subtitleRegen?.status)) {
              jobs.regen = await (await fetch(`/api/media/${i.id}/subtitles/regen`)).json();
            }
            return [i.id, jobs] as const;
          } catch {
            return null;
          }
        })
      );
      if (!alive) return;
      setItems((prev) =>
        prev.map((x) => {
          const hit = updates.find((u) => u && u[0] === x.id);
          if (!hit) return x;
          const { rendition, regen } = hit[1] as { rendition?: { status: string; progress: number }; regen?: { status: string; progress: number } };
          return {
            ...x,
            rendition480: rendition ? { status: rendition.status, progress: rendition.progress } : x.rendition480,
            subtitleRegen: regen ? { status: regen.status, progress: regen.progress } : x.subtitleRegen,
          };
        })
      );
    }, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [items]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return items.filter((item) => {
      if (subFilter === 'subtitled' && !item.hasSubtitle) return false;
      if (subFilter === 'docs' && !isDocKind(item.kind)) return false;
      if (subFilter === 'recent' && (!item.progress || item.progress.positionMs <= 0)) return false;
      if (subFilter === 'offline' && offlineMap[item.id]?.status !== 'done') return false;
      if (scopeFilter === 'mine' && (!item.ownerId || item.ownerId !== user.userId)) return false;
      if (scopeFilter === 'public' && item.visibility !== 'public') return false;
      if (
        q &&
        !item.title.toLowerCase().includes(q) &&
        !item.series.toLowerCase().includes(q) &&
        !item.filename.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [items, searchText, subFilter, scopeFilter, offlineMap, user.userId]);

  /** 全部分类目录常驻（组头可见）；展开后的内容按 groupLimit 懒加载 */
  const groupedSeries = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of filtered) totals.set(item.seriesSlug, (totals.get(item.seriesSlug) ?? 0) + 1);
    const map = new Map<
      string,
      { series: string; slug: string; items: LibraryResourceItem[]; total: number }
    >();
    for (const item of filtered) {
      let group = map.get(item.seriesSlug);
      if (!group) {
        group = {
          series: item.series,
          slug: item.seriesSlug,
          items: [],
          total: totals.get(item.seriesSlug) ?? 0,
        };
        map.set(item.seriesSlug, group);
      }
      group.items.push(item);
    }
    // API 列表按 created_at DESC（新→旧）返回；组内必须按剧集号升序，
    // 否则 Friends/Good Place/The Office 会显示成 E06→E01。
    for (const group of map.values()) {
      group.items.sort((a, b) => {
        const ea = a.episodeNumber ?? Number.POSITIVE_INFINITY;
        const eb = b.episodeNumber ?? Number.POSITIVE_INFINITY;
        if (ea !== eb) return ea - eb;
        return a.title.localeCompare(b.title, 'zh-Hans-CN');
      });
    }
    return Array.from(map.values());
  }, [filtered]);

  // 查/筛条件变化不重置分类内已加载条数（按 slug 记忆）

  // 分类展开后挂第一批卡片：顶部哨兵进入视口才挂。
  //
  // 2026-12-02 修复：原来 rootMargin 200px + 每次 groupCounts 变化都重建 observer，
  // 「全部展开」时十几个哨兵会同时命中 → 一次 commit 挂几百张卡（弱机直接卡死几秒），
  // 而且重建 observer 本身也在放大抖动。现在：视野内才挂 + 每次挂一个（90ms 间隔）。
  const mountQueueRef = useRef<string[]>([]);
  const mountTimerRef = useRef<number | null>(null);
  const pumpMountQueue = useCallback(() => {
    if (mountTimerRef.current !== null) return;
    mountTimerRef.current = window.setTimeout(() => {
      mountTimerRef.current = null;
      const slug = mountQueueRef.current.shift();
      if (!slug) return;
      setGroupCounts((prev) => (prev[slug] !== undefined ? prev : { ...prev, [slug]: groupPage }));
      pumpMountQueue();
    }, 90);
  }, [groupPage]);
  useEffect(() => {
    return () => {
      if (mountTimerRef.current !== null) window.clearTimeout(mountTimerRef.current);
      mountTimerRef.current = null;
      mountQueueRef.current = [];
    };
  }, []);

  useEffect(() => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-group-start]'));
    if (nodes.length === 0) return;
    const io = new IntersectionObserver(
      (entries) => {
        const slugs = entries
          .filter((entry) => entry.isIntersecting)
          .map((entry) => (entry.target as HTMLElement).dataset.groupStart)
          .filter((slug): slug is string => Boolean(slug));
        if (slugs.length === 0) return;
        const queued = new Set(mountQueueRef.current);
        for (const slug of slugs) {
          if (!queued.has(slug)) {
            mountQueueRef.current.push(slug);
            queued.add(slug);
          }
        }
        pumpMountQueue();
      },
      { rootMargin: '0px' }
    );
    nodes.forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [groupedSeries, expandedSeries, groupPage, searchText, pumpMountQueue]);

  // 每个已展开分类的底部哨兵：滚到附近自动补一屏；按钮作为兜底。
  // 不再把 groupCounts 放进依赖（那会让 observer 每长一次就重建一次）；
  // 卡片变高后哨兵自然离开视口，用户继续下滚时再触发，正好是「补一屏」的节奏。
  useEffect(() => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-group-sentinel]'));
    if (nodes.length === 0) return;
    const io = new IntersectionObserver(
      (entries) => {
        const hits = entries
          .filter((entry) => entry.isIntersecting)
          .map((entry) => {
            const el = entry.target as HTMLElement;
            return { slug: el.dataset.groupSentinel || '', total: Number(el.dataset.groupTotal || 0) };
          })
          .filter((hit) => hit.slug && hit.total > 0);
        if (hits.length === 0) return;
        setGroupCounts((prev) => {
          let next = prev;
          for (const hit of hits) {
            const current = next[hit.slug] ?? groupPage;
            if (current >= hit.total) continue;
            next = { ...next, [hit.slug]: Math.min(hit.total, current + groupPage) };
          }
          return next;
        });
      },
      { rootMargin: '320px' }
    );
    nodes.forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [groupedSeries, expandedSeries, groupPage]);

  const subtitledCount = totalSubtitledProp ?? items.filter((i) => i.hasSubtitle).length;
  const docsCount = totalDocsProp ?? items.filter((i) => isDocKind(i.kind)).length;
  // 未补齐全库前用服务端给的总数，避免头部数字先 60 后 578 地跳
  const totalCount = libraryComplete ? items.length : totalCountProp;
  const offlineDoneCount = Object.values(offlineMap).filter((o) => o.status === 'done').length;
  // 全库正在跑的任务：卡片滚出屏幕也能从这里看到进度
  const activeTasks = useMemo(() => {
    const out: Array<{ key: string; id: string; title: string; label: string; pct: number }> = [];
    for (const i of items) {
      if (isJobActive(i.rendition480?.status)) {
        out.push({ key: `480p-${i.id}`, id: i.id, title: i.title, label: '480p 转码', pct: i.rendition480?.progress ?? 0 });
      }
      if (isJobActive(i.subtitleRegen?.status)) {
        out.push({ key: `sub-${i.id}`, id: i.id, title: i.title, label: '字幕生成', pct: i.subtitleRegen?.progress ?? 0 });
      }
      const off = inApp ? offlineMap[i.id] : undefined;
      if (off?.status === 'downloading') {
        const pct =
          off.downloadedBytes && off.totalBytes
            ? Math.min(100, Math.round((off.downloadedBytes / off.totalBytes) * 100))
            : Math.round(off.progress || 0);
        out.push({ key: `off-${i.id}`, id: i.id, title: i.title, label: '离线下载', pct });
      }
    }
    return out;
  }, [items, inApp, offlineMap]);

  return (
    <div className="min-h-screen bg-canvas">
      <TopNav user={user} wordCount={wordCount} />

      <main className="mx-auto w-full min-w-0 max-w-[1440px] space-y-4 px-4 py-4 sm:space-y-5 sm:px-6 sm:py-6">
        {/* Hero：安静的书桌抬头，不做色相渐变、不堆三个等宽统计卡 */}
        <Card className="px-5 py-5 sm:px-6">
          <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
            <div className="min-w-0 max-w-2xl">
              <div className="text-[11px] text-ink-3">本地学习库</div>
              <h1 className="mt-1.5 text-[22px] font-medium leading-snug tracking-tight text-ink sm:text-2xl">
                英语视听与文档精读
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-ink-2">
                B站与 YouTube 抓取双语字幕，PDF 与文档点词精读，生词自动进生词本。
              </p>
            </div>

            <div className="flex min-w-0 shrink-0 flex-col items-start gap-3 md:items-end">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-ink-3">
                <span className="whitespace-nowrap">{totalCount} 项素材</span>
                <span className="whitespace-nowrap">{subtitledCount} 带字幕</span>
                <span className="whitespace-nowrap">{docsCount} 文档</span>
                {coreCoverage && (
                  <Link
                    href="/wordbook"
                    className="whitespace-nowrap text-accent-ink transition-colors hover:text-ink"
                    title={`看过的视频里出现过 ${coreCoverage.learned}/${coreCoverage.total} 个牛津 3000 核心词（自动统计，不是掌握数）`}
                  >
                    核心词接触 {coreCoverage.pct.toFixed(1)}%
                  </Link>
                )}
                <span className="whitespace-nowrap">
                  <PresenceBadge />
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" variant="outline" size="sm" onClick={() => setSourcesModalOpen(true)}>
                  资源空间
                </Button>
              </div>

            </div>
          </div>
        </Card>

        {/* Continue Watching */}
        {recentItems.length > 0 && (
          <section className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
              <Clock className="size-4 text-ink-3" strokeWidth={1.75} />
              <span>继续精读</span>
            </div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {recentItems.map((item) => {
                const pct =
                  item.progress && item.progress.durationMs > 0
                    ? Math.min(100, Math.round((item.progress.positionMs / item.progress.durationMs) * 100))
                    : 0;
                return (
                  <Link
                    key={item.id}
                    href={resourceHref(item)}
                    className="group min-w-0 rounded-panel border border-line bg-deep p-3 transition-colors hover:border-line-strong hover:bg-panel"
                  >
                    <div className="flex min-w-0 items-center justify-between gap-2 text-[11px] text-ink-3">
                      <span className="min-w-0 truncate">{item.series}</span>
                      <span className="shrink-0 font-mono tabular-nums">
                        {formatMsClock(item.progress?.positionMs || 0)}
                      </span>
                    </div>
                    <div className="mt-1.5 line-clamp-1 text-[13px] font-medium text-ink break-words">
                      {item.title}
                    </div>
                    <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-line">
                      <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        {/* 资源范围（官方 / 我的 / 公开）
            窄屏两行：第一行只放范围，第二行「空间 + 操作」左右分开，
            避免 ml-auto 把「管理公开状态」挤到中间、和存储数字错位 */}
        <section className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {(
              [
                ['all', '全部'],
                ['mine', '我上传的'],
                ['public', '公开分享'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setScopeFilter(k)}
                className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] transition-colors ${
                  scopeFilter === k ? 'bg-accent text-white' : 'bg-ink/5 text-ink-2 hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex min-w-0 items-center justify-between gap-2 sm:justify-end sm:gap-3">
            <VisibilityManager
              items={items.map((x) => ({ id: x.id, title: x.title, series: x.series, kind: x.kind, visibility: x.visibility }))}
              onChanged={refreshLibrary}
            />
            {activeTasks.length > 0 && (
              <div className="relative" data-activity-menu>
                <button
                  type="button"
                  onClick={() => setActivityOpen((v) => !v)}
                  aria-expanded={activityOpen}
                  className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[11px] text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink"
                >
                  <span className="size-1.5 rounded-full bg-accent" />
                  进行中 {activeTasks.length}
                </button>
                {activityOpen && (
                  <div className="absolute right-0 top-full z-30 mt-1 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-panel p-1.5 shadow-lg">
                    {activeTasks.map((t) => (
                      <Link
                        key={t.key}
                        href={`/watch/${t.id}`}
                        onClick={() => setActivityOpen(false)}
                        className="block rounded-md px-2 py-1.5 transition-colors hover:bg-ink/5"
                      >
                        <div className="flex items-baseline justify-between gap-2 text-[11px]">
                          <span className="min-w-0 truncate text-ink-2">{t.title}</span>
                          <span className="shrink-0 font-mono tabular-nums text-ink-3">{t.pct}%</span>
                        </div>
                        <div className="mt-0.5 text-[10px] text-ink-3">{t.label}</div>
                        <div className="mt-1 h-[2px] overflow-hidden rounded-full bg-line">
                          <div className="h-full rounded-full bg-accent" style={{ width: `${t.pct}%` }} />
                        </div>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}
            {storage && (
              <span className="flex min-w-0 items-center gap-1.5 font-mono text-[10px] tabular-nums text-ink-3">
                <span className="truncate">
                  空间 {storage.usedText} / {storage.quotaText}
                </span>
                <span className="inline-block h-1 w-10 shrink-0 overflow-hidden rounded-full bg-line sm:w-16">
                  <span
                    className={`block h-full rounded-full ${storage.percent >= 90 ? 'bg-red-500' : 'bg-accent'}`}
                    style={{ width: `${storage.percent}%` }}
                  />
                </span>
              </span>
            )}
          </div>
        </section>

        {/* Filter & Full-text Search Bar */}
        <section className="flex min-w-0 flex-wrap items-center justify-between gap-2.5">
          <div className="max-w-full min-w-0 overflow-x-auto">
            <Tabs value={subFilter} onValueChange={(value) => setSubFilter(value as typeof subFilter)}>
              <TabsList>
                {(
                  [
                    ['all', `全部 ${totalCount}`],
                    ['subtitled', `带字幕 ${subtitledCount}`],
                    ['docs', `文档 ${docsCount}`],
                    ['recent', `最近 ${recentItems.length}`],
                    ['offline', `已离线 ${offlineDoneCount}`],
                  ] as const
                ).map(([k, label]) => (
                  <TabsTrigger key={k} value={k}>
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>

          <div className="relative w-full sm:w-72">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3"
              strokeWidth={1.75}
            />
            <Input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="搜索素材或文档正文"
              className="pl-8 pr-8"
            />
            {searchingContent && (
              <Loader2 className="absolute right-2.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-ink-3" strokeWidth={1.75} />
            )}
          </div>
        </section>

        {/* 文档正文全文命中 */}
        {contentHits && contentHits.length > 0 && (
          <Card className="space-y-2 p-4">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
              <ScanText className="size-4 text-ink-3" strokeWidth={1.75} />
              <span>正文命中 {contentHits.length} 份</span>
            </div>
            <div className="grid min-w-0 gap-2 sm:grid-cols-2">
              {contentHits.map((hit) => (
                <Link
                  key={`hit-${hit.id}`}
                  href={resourceHref(hit)}
                  className="min-w-0 rounded-control border border-line bg-canvas p-3 transition-colors hover:border-line-strong"
                >
                  <div className="flex min-w-0 items-center justify-between gap-2 text-[13px]">
                    <span className="min-w-0 truncate font-medium text-ink">{hit.title}</span>
                    <Badge variant="outline" className="shrink-0">
                      {hit.ext.toUpperCase()}
                      {hit.isScanned ? ' · OCR' : ''}
                    </Badge>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-ink-2">{hit.snippet}</p>
                </Link>
              ))}
            </div>
          </Card>
        )}

        {/* Grouped Series List */}
        {groupedSeries.length === 0 ? (
          <Card className="py-14 text-center text-sm text-ink-3">没有找到匹配的学习资源</Card>
        ) : (
          <div className="space-y-6">
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-[11px]"
                onClick={() =>
                  setExpandedSeries(() => {
                    const next = new Set(groupedSeries.map((g) => g.slug));
                    try {
                      window.localStorage.setItem('janet.libraryExpanded', JSON.stringify([...next]));
                    } catch {
                      /* ignore */
                    }
                    return next;
                  })
                }
              >
                全部展开
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-[11px]"
                onClick={() =>
                  setExpandedSeries(() => {
                    try {
                      window.localStorage.setItem('janet.libraryExpanded', '[]');
                    } catch {
                      /* ignore */
                    }
                    return new Set();
                  })
                }
              >
                全部收起
              </Button>
            </div>

            {groupedSeries.map((group) => {
              // 搜索时强制展开，否则搜到的东西被折叠藏着
              const forcedOpen = searchText.trim().length > 0;
              const open = forcedOpen || expandedSeries.has(group.slug);
              return (
              <section key={group.slug} className="space-y-3">
                <button
                  type="button"
                  onClick={() => toggleSeries(group.slug)}
                  aria-expanded={open}
                  className="flex w-full items-center gap-2 border-b border-line pb-2 text-left transition-colors hover:border-line-strong"
                >
                  <ChevronDown
                    className={`size-4 shrink-0 self-center text-ink-3 transition-transform ${
                      open ? 'rotate-0' : '-rotate-90'
                    }`}
                    strokeWidth={1.75}
                  />
                  {open ? (
                    <FolderOpen className="size-4 shrink-0 self-center text-ink-3" strokeWidth={1.75} />
                  ) : (
                    <Folder className="size-4 shrink-0 self-center text-ink-3" strokeWidth={1.75} />
                  )}
                  <h2 className="min-w-0 truncate text-[13px] font-medium text-ink">{group.series}</h2>
                  {libraryComplete ? (
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-3">
                      {group.total}
                    </span>
                  ) : null}
                </button>

                {open && groupCounts[group.slug] === undefined ? (
                  <div data-group-start={group.slug} className="h-px" aria-hidden />
                ) : null}
                {open && (groupCounts[group.slug] !== undefined || searchText.trim().length > 0) && (
                <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {group.items.slice(0, groupLimit(group.slug)).map((item) => {
                    const isDoc = isDocKind(item.kind);
                    const durMs = item.durationSec ? item.durationSec * 1000 : 0;
                    const pct =
                      item.progress && durMs > 0
                        ? Math.min(100, Math.round((item.progress.positionMs / durMs) * 100))
                        : 0;
                    const off = offlineMap[item.id];
                    const rendition = item.rendition480;
                    const regen = item.subtitleRegen;
                    const renditionRunning = isJobActive(rendition?.status);
                    const regenRunning = isJobActive(regen?.status);
                    const anyJobRunning = renditionRunning || regenRunning;
                    const needs480 = item.kind === 'video' && !(item.width && item.width <= 480) && !(item.height && item.height <= 480);
                    const offStatus = off?.status;
                    const dlPct =
                      off?.downloadedBytes && off?.totalBytes
                        ? Math.min(100, (off.downloadedBytes / off.totalBytes) * 100)
                        : off?.progress || 0;
                    const menuItems: Array<{ key: string; label: string; icon: ReactNode; onClick?: () => void; danger?: boolean; disabled?: boolean }> = [];
                    if (item.canEdit) {
                      menuItems.push({
                        key: 'share',
                        label: item.visibility === 'public' ? '取消公开' : '公开分享',
                        icon: <Share2 className="size-3.5" strokeWidth={1.75} />,
                        onClick: () => void toggleShare(item),
                      });
                    }
                    if (!isDoc && item.kind === 'video' && !regenRunning) {
                      menuItems.push({
                        key: 'regen',
                        label: regen?.status === 'error' ? '重试字幕生成' : '重新生成字幕',
                        icon: <Languages className="size-3.5" strokeWidth={1.75} />,
                        onClick: () => void triggerSubtitleRegen(item),
                      });
                    }
                    if (!isDoc && needs480 && !renditionRunning) {
                      if (rendition?.status === 'done') {
                        // 服务端 480p 已就绪 ≠ 本地离线副本：播放仍走网络，离线要另外下载
                        menuItems.push({
                          key: 'play-480p',
                          label: '480p 云端已就绪',
                          icon: <Clapperboard className="size-3.5" strokeWidth={1.75} />,
                          disabled: true,
                        });
                      } else {
                        menuItems.push({
                          key: '480p',
                          label: rendition?.status === 'error' ? '重试 480p' : '生成 480p',
                          icon: <Clapperboard className="size-3.5" strokeWidth={1.75} />,
                          onClick: () => void triggerRendition(item),
                        });
                      }
                    }
                    if (inApp && !isDoc) {
                      menuItems.push({
                        key: 'offline-diag',
                        label: '离线诊断',
                        icon: <Info className="size-3.5" strokeWidth={1.75} />,
                        onClick: () => void runOfflineDiag(item),
                      });
                      if (offStatus === 'done') {
                        menuItems.push({ key: 'offline-remove', label: '删除离线副本', icon: <Trash2 className="size-3.5" strokeWidth={1.75} />, onClick: () => offlineRemove(item.id), danger: true });
                      } else if (offStatus === 'downloading') {
                        menuItems.push({ key: 'offline-cancel', label: '取消下载', icon: <X className="size-3.5" strokeWidth={1.75} />, onClick: () => offlineCancel(item.id) });
                      } else {
                        menuItems.push({
                          key: 'offline-download',
                          label: offStatus === 'error' ? '重试离线下载（480p）' : '离线下载（480p）',
                          icon: <Download className="size-3.5" strokeWidth={1.75} />,
                          onClick: () => void offlineDownload(item),
                        });
                      }
                    }

                    // 每个正在跑的功能都保留自己的进度，不再互相顶掉
                    const runningJobs: Array<{ key: string; label: string; pct: number }> = [];
                    if (renditionRunning) {
                      runningJobs.push({ key: '480p', label: '480p 转码中', pct: rendition?.progress ?? 0 });
                    }
                    if (regenRunning) {
                      runningJobs.push({ key: 'subtitle', label: '字幕生成中', pct: regen?.progress ?? 0 });
                    }
                    if (inApp && !isDoc && offStatus === 'downloading') {
                      runningJobs.push({ key: 'offline', label: '离线下载中', pct: Math.round(dlPct) });
                    }

                    return (
                      <Card
                        key={item.id}
                        className="cv-card group relative flex min-w-0 flex-col rounded-xl border border-line bg-panel p-5 transition-colors hover:border-line-strong"
                      >
                        <Link href={resourceHref(item)} className="block min-w-0">
                          <div className="flex min-w-0 items-start gap-2.5">
                            <span className="mt-1 shrink-0 text-ink-3 transition-colors group-hover:text-ink">
                              {isDoc ? (
                                <FileText className="size-4" strokeWidth={1.75} />
                              ) : item.kind === 'audio' ? (
                                <Headphones className="size-4" strokeWidth={1.75} />
                              ) : (
                                <Play className="size-4" strokeWidth={1.75} />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <h3 className="line-clamp-2 pr-8 text-[13px] font-medium leading-snug text-ink">
                                {item.title}
                              </h3>
                              <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] leading-4 tabular-nums text-ink-3">
                                <span>
                                  {item.ext.toUpperCase()}
                                  {item.height ? ` ${item.height}p` : ''}
                                  {item.pageCount ? ` ${item.pageCount}页` : ''}
                                </span>
                                {durMs > 0 && <span>{formatMsClock(durMs)}</span>}
                                <span>
                                  {off?.status === 'done' && off.totalBytes
                                    ? `离线 ${formatSize(off.totalBytes)}`
                                    : item.sizeBytes
                                      ? `源 ${formatSize(item.sizeBytes)}`
                                      : ''}
                                </span>
                                <span className={item.hasSubtitle ? 'text-ink-2' : ''}>
                                  {item.hasSubtitle ? item.subtitleFormat?.toUpperCase() || '字幕' : '可传字幕'}
                                </span>
                                {item.vocab && (
                                  <CoreStandardBadge
                                    data={item.vocab}
                                    title={item.title}
                                    className="text-[11px]"
                                  />
                                )}
                                {isDoc && (item.docStatus === 'pending' || item.docStatus === 'extracting') && (
                                  <span className="text-ink-2">解析中</span>
                                )}
                                {isDoc && item.docStatus === 'error' && (
                                  <span className="text-accent-ink">解析失败</span>
                                )}
                                {item.markCount > 0 && (
                                  <span className="inline-flex items-center gap-1 text-ink-2">
                                    <Bookmark className="size-3" strokeWidth={1.75} />
                                    {item.markCount}
                                  </span>
                                )}
                                {item.visibility === 'public' ? (
                                  <span className="inline-flex items-center gap-1">
                                    <span className="size-1.5 rounded-full bg-ok" />
                                    {item.ownerId !== user.userId ? `由 ${item.ownerName || '他人'} 分享` : '公开'}
                                  </span>
                                ) : (
                                  <span>私有</span>
                                )}
                                {inApp && !isDoc && offStatus === 'done' && <span>已离线</span>}
                                {inApp && !isDoc && offStatus === 'downloading' && <span>下载中 {Math.round(dlPct)}%</span>}
                                {inApp && !isDoc && offStatus === 'error' && <span className="text-accent-ink">下载失败</span>}
                              </div>
                            </div>
                          </div>

                          {runningJobs.length > 0 ? (
                            <div className="mt-3 space-y-2">
                              {runningJobs.map((job) => (
                                <div key={job.key}>
                                  <div className="flex items-baseline justify-between gap-2 text-[11px]">
                                    <span className="text-ink-2">{job.label}</span>
                                    <span className="font-mono tabular-nums text-ink-3">{job.pct}%</span>
                                  </div>
                                  <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-line">
                                    <div
                                      className="h-full rounded-full bg-accent transition-[width] duration-300"
                                      style={{ width: `${job.pct}%` }}
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : pct > 0 ? (
                            <div className="mt-3">
                              <div className="flex items-baseline justify-between gap-2 text-[11px] text-ink-3">
                                <span>观看 {formatMsClock(item.progress!.positionMs)}</span>
                                <span className="font-mono tabular-nums">{pct}%</span>
                              </div>
                              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-line">
                                <div className="h-full rounded-full bg-ink-3/35" style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          ) : null}
                        </Link>

                        <div className="absolute right-3 top-3" data-card-menu>
                          <button
                            type="button"
                            aria-label="更多操作"
                            aria-haspopup="menu"
                            aria-expanded={menuOpenId === item.id}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                              const width = 208;
                              const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
                              const estimated = 16 + menuItems.length * 34 + (runningJobs.length ? 44 : 0);
                              const top = r.bottom + 6 + estimated > window.innerHeight ? Math.max(8, r.top - estimated - 6) : r.bottom + 6;
                              setMenuRect({ top, left });
                              setMenuOpenId((v) => (v === item.id ? null : item.id));
                            }}
                            className="relative flex size-8 items-center justify-center rounded-lg text-ink-3 after:absolute after:-inset-1 after:content-[''] transition-colors hover:bg-ink/5 hover:text-ink"
                          >
                            <MoreHorizontal className="size-4" strokeWidth={1.75} />
                          </button>
                          {menuOpenId === item.id && menuRect && createPortal(
                            <div
                              role="menu"
                              data-card-menu
                              style={{ position: 'fixed', top: menuRect.top, left: menuRect.left }}
                              className="z-[140] w-52 rounded-lg border border-line bg-panel p-1 shadow-lg"
                            >
                              {runningJobs.length > 0 && (
                                <div className="mb-1 border-b border-line px-2 pb-2 pt-1">
                                  <div className="text-[10px] text-ink-3">进行中</div>
                                  {runningJobs.map((job) => (
                                    <div key={job.key} className="mt-1.5">
                                      <div className="flex items-baseline justify-between gap-2 text-[10px]">
                                        <span className="text-ink-2">{job.label}</span>
                                        <span className="font-mono tabular-nums text-ink-3">{job.pct}%</span>
                                      </div>
                                      <div className="mt-1 h-[2px] overflow-hidden rounded-full bg-line">
                                        <div className="h-full rounded-full bg-accent" style={{ width: `${job.pct}%` }} />
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                              {menuItems.map((m) => (
                                <button
                                  key={m.key}
                                  type="button"
                                  role="menuitem"
                                  aria-disabled={m.disabled || undefined}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    if (m.disabled) return;
                                    setMenuOpenId(null);
                                    m.onClick?.();
                                  }}
                                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors ${
                                    m.disabled
                                      ? 'cursor-default text-ink-3'
                                      : m.danger
                                        ? 'text-red-600 hover:bg-red-500/10'
                                        : 'text-ink-2 hover:bg-ink/5 hover:text-ink'
                                  }`}
                                >
                                  <span className="flex size-4 shrink-0 items-center justify-center">{m.icon}</span>
                                  <span className="min-w-0 truncate">{m.label}</span>
                                </button>
                              ))}
                            </div>,
                            document.body
                          )}
                        </div>
                      </Card>
                    );
                  })}
                  {groupLimit(group.slug) < group.items.length && (
                    <>
                      <div
                        data-group-sentinel={group.slug}
                        data-group-total={group.items.length}
                        className="col-span-full h-px"
                        aria-hidden
                      />
                      <div className="col-span-full flex justify-center pt-1">
                        <button
                          type="button"
                          onClick={() => growGroup(group.slug, group.items.length)}
                          className="rounded-control border border-line px-3 py-2 text-[11px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
                        >
                          加载更多（还剩 {group.items.length - groupLimit(group.slug)} 项）
                        </button>
                      </div>
                    </>
                  )}
                </div>
                )}
              </section>
              );
            })}

            {!libraryComplete ? (
              <div className="flex items-center justify-center py-6 text-[12px] text-ink-3" role="status">
                {libraryError ? (
                  <button
                    type="button"
                    onClick={() => {
                      setLibraryError(false);
                      libraryLoadRef.current();
                    }}
                    className="rounded-control border border-line px-3 py-2 text-[12px] text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
                  >
                    全部资源没载入，点此重试
                  </button>
                ) : (
                  <span className="flex items-center gap-2">
                    <span className="size-1.5 animate-pulse rounded-full bg-accent" />
                    正在载入全部资源…
                  </span>
                )}
              </div>
            ) : null}

          </div>
        )}
      </main>

      <ResourceSourcesModal
        open={sourcesModalOpen}
        isAuthenticated={user.isAuthenticated}
        isAdmin={isAdmin}
        onUpdated={() => void refreshLibrary()}
        onClose={() => setSourcesModalOpen(false)}
      />
    </div>
  );
}
