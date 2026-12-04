'use client';

/**
 * App 内导入/导出的统一入口。
 *
 * 为什么需要这一层：Capacitor WebView 既不处理 `Content-Disposition: attachment`
 * （点 `<a href="/api/.../export">` 毫无反应），`<input type="file">` 的选择结果
 * 在部分 ROM 上也不可靠（拿不到文件或拿不到真实文件名）。
 *
 * 因此 App 内统一走原生：
 * - 导出：`JanetOffline.saveDownload`（带 Cookie 的 GET → 系统「下载/Janet」）
 * - 导入：`JanetOffline.pickTextFile`（系统文件选择 → 直接读成文本回传）
 * 浏览器环境保持原来的下载 / input file 行为。
 */
type OfflinePlugin = {
  saveDownload?: (o: { url: string; filename: string }) => Promise<{ saved?: string }>;
  pickTextFile?: (o?: { mime?: string; mimes?: string[] }) => Promise<{
    filename?: string;
    content?: string;
    sizeBytes?: number;
  }>;
};

export function appOfflinePlugin(): OfflinePlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as {
    Capacitor?: { isNativePlatform?: boolean; Plugins?: Record<string, OfflinePlugin | undefined> };
  }).Capacitor;
  if (!cap?.isNativePlatform) return null;
  return cap.Plugins?.JanetOffline ?? null;
}

export type ExportResult = 'native' | 'browser' | 'failed' | 'unsupported';

export interface ExportOutcome {
  result: ExportResult;
  /** 原生保存到的位置（Download/Janet/xxx 或应用外部目录） */
  saved?: string;
  /** 原生失败原因（透出到界面，便于定位） */
  error?: string;
}

/** 导出：App 内走原生保存，浏览器走普通下载 */
export async function saveExport(url: string, filename: string): Promise<ExportOutcome> {
  const plugin = appOfflinePlugin();
  if (plugin?.saveDownload) {
    // 原生侧用 java.net.URL，必须是绝对地址（相对路径会抛 MalformedURLException）
    const absolute = url.startsWith('http') ? url : `${window.location.origin}${url}`;
    try {
      const res = await plugin.saveDownload({ url: absolute, filename });
      return { result: 'native', saved: res?.saved };
    } catch (e) {
      const msg = String((e as { message?: string })?.message || e || '');
      return { result: 'failed', error: msg || undefined };
    }
  }
  // App 壳但插件还没有 saveDownload（旧版本 APK）：WebView 点附件什么都不会发生，
  // 必须明确告诉用户升级，而不是静默失败。
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: boolean } }).Capacitor;
  if (cap?.isNativePlatform) return { result: 'unsupported' };
  window.location.href = url;
  return { result: 'browser' };
}

/** 导入：App 内走原生文件选择；浏览器返回 null，由调用方使用 `<input type="file">` */
export async function pickTextFile(
  mime: string = 'text/plain',
  mimes?: string[]
): Promise<{ filename: string; content: string } | null> {
  const plugin = appOfflinePlugin();
  if (!plugin?.pickTextFile) return null;
  const res = await plugin.pickTextFile({ mime, mimes });
  if (res?.content == null) return null;
  return { filename: res.filename || 'import.txt', content: res.content };
}
