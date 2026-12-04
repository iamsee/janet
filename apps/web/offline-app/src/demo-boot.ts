/**
 * Web 演示桥：把「原生离线插件」替换成一份静态数据源。
 *
 * 目的：用**真站同一套组件**（MediaLibraryView / JanetPlayer）在纯静态托管
 * （GitHub Pages）上跑起来，不需要 Next.js / PostgreSQL。
 *
 * 只在 `VITE_JANET_DEMO=1` 时启用；APK 里存在真正的 Capacitor 插件，不会走到这里。
 */
const DEMO = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_JANET_DEMO === '1';

export const isDemo = DEMO;

interface DemoRaw {
  id: string;
  title?: string;
  series?: string;
  sizeBytes?: number;
  status?: string;
  progress?: number;
  hasSubtitle?: boolean;
  positionMs?: number;
  subtitleOffsetMs?: number;
  speed?: number;
  updatedAt?: number;
  meta?: string;
}

function baseUrl(): string {
  return new URL('./', window.location.href).href;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(new URL(path, baseUrl()).href);
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return (await res.json()) as T;
}

export function installDemoBridge(): void {
  if (!DEMO) return;
  const w = window as unknown as {
    Capacitor?: {
      isNativePlatform?: unknown;
      convertFileSrc?: (p: string) => string;
      Plugins?: Record<string, unknown>;
    };
  };
  // 真机里插件已存在，别覆盖
  if (w.Capacitor?.Plugins?.JanetOffline) return;

  (window as unknown as Record<string, unknown>).__JANET_DEMO__ = true;
  let cache: DemoRaw[] | null = null;
  const plugin = {
    listOffline: async () => {
      if (!cache) cache = await getJson<DemoRaw[]>('demo/index.json');
      return { items: cache };
    },
    getSubtitles: async ({ mediaId }: { mediaId: string }) => {
      const data = await getJson<unknown>(`demo/cues/${mediaId}.json`);
      return { json: JSON.stringify(data) };
    },
    getVideoPath: async ({ mediaId }: { mediaId: string }) => ({
      path: new URL(`demo/media/${mediaId}.mp4`, baseUrl()).href,
    }),
    saveProgress: async () => undefined,
    addListener: () => ({ remove: () => undefined }),
  };

  // 预取演示词典（点词卡用）
  void fetch(new URL('demo/dict.json', baseUrl()).href)
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d) (window as unknown as Record<string, unknown>).__JANET_DEMO_DICT__ = d;
    })
    .catch(() => undefined);

  w.Capacitor = {
    // 让播放器走「已下载本地文件」分支（getVideoPath + convertFileSrc）
    isNativePlatform: true,
    convertFileSrc: (p: string) => p,
    Plugins: { JanetOffline: plugin },
  };
}
