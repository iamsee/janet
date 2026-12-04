'use client';

// Janet App 壳（Capacitor Android/iOS）内的离线能力桥接。
// 浏览器环境里所有方法静默降级：isAppShell() 为 false、getOfflinePlugin() 为 null，
// 页面行为与原版完全一致；只有 App 内才会出现"离线下载 / 已离线 / 本地播放"能力。

export interface OfflineItemState {
  id: string;
  title?: string;
  series?: string;
  status: 'online' | 'downloading' | 'done' | 'error' | 'cancelled';
  progress?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  hasSubtitle?: boolean;
  /** 原生下载失败原因（有就展示出来，别静默） */
  error?: string;
}

export interface OfflineProgressEvent {
  mediaId: string;
  status: string;
  progress: number;
  downloadedBytes?: number;
  totalBytes?: number;
}

interface OfflinePluginLike {
  listOffline: (options?: unknown) => Promise<{ items?: OfflineItemState[] }>;
  download: (options: {
    mediaId: string;
    title?: string;
    series?: string;
    sizeBytes?: number;
    hasSubtitle?: boolean;
  }) => Promise<void>;
  cancel: (options: { mediaId: string }) => Promise<void>;
  remove: (options: { mediaId: string }) => Promise<void>;
  getVideoPath: (options: { mediaId: string }) => Promise<{ path?: string }>;
  addListener?: (
    eventName: string,
    listenerFunc: (info: OfflineProgressEvent) => void
  ) => Promise<{ remove?: () => void }>;
}

type CapacitorGlobal = {
  isNativePlatform?: boolean;
  convertFileSrc?: (filePath: string) => string;
  Plugins?: Record<string, OfflinePluginLike | undefined>;
};

export function capacitorGlobal(): CapacitorGlobal | null {
  if (typeof window === 'undefined') return null;
  return ((window as unknown as Record<string, unknown>).Capacitor as CapacitorGlobal) || null;
}

export function getOfflinePlugin(): OfflinePluginLike | null {
  const cap = capacitorGlobal();
  if (!cap || !cap.isNativePlatform) return null;
  return cap.Plugins?.JanetOffline ?? null;
}

export function isAppShell(): boolean {
  return getOfflinePlugin() != null;
}

/** 已下载资源的本地绝对路径；未下载或非 App 环境返回 null */
export function localVideoPath(mediaId: string): Promise<string | null> {
  const plugin = getOfflinePlugin();
  if (!plugin) return Promise.resolve(null);
  return plugin
    .getVideoPath({ mediaId })
    .then((r) => (r && r.path ? r.path : null))
    .catch(() => null);
}

/** 已下载资源可给 <video src> 用的本地 URL；未下载或非 App 环境返回 null */
export function localVideoSrc(mediaId: string): Promise<string | null> {
  return localVideoPath(mediaId).then((path) => {
    if (!path) return null;
    const cap = capacitorGlobal();
    try {
      return cap?.convertFileSrc ? cap.convertFileSrc(path) : null;
    } catch {
      return null;
    }
  });
}

/** 订阅原生下载进度事件；返回取消订阅函数 */
export function subscribeProgress(
  listener: (info: OfflineProgressEvent) => void
): () => void {
  const plugin = getOfflinePlugin();
  if (!plugin?.addListener) return () => {};
  let handle: { remove?: () => void } | null = null;
  // 不同 Capacitor 版本/注入方式下，addListener 可能返回 Promise<handle> 或同步 handle
  const registered = plugin.addListener('progress', listener) as unknown;
  if (
    registered &&
    typeof (registered as { then?: unknown }).then === 'function'
  ) {
    void (registered as Promise<{ remove?: () => void }>)
      .then((h) => {
        handle = h;
      })
      .catch(() => {});
  } else {
    handle = registered as { remove?: () => void };
  }
  return () => {
    try {
      handle?.remove?.();
    } catch {
      // ignore
    }
  };
}
