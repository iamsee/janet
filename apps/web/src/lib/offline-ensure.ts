'use client';

/**
 * 确保 480p 就绪（离线下载的前提）。
 *
 * 服务端 `/stream?q=480p` 在没转码时返回 409；离线下载前必须先补这一步：
 * 没有就排队（POST），然后轮询到 done，期间把进度回传给调用方用于展示。
 */
export type RenditionProgress = { status: string; progress: number };

const ACTIVE = new Set(['queued', 'dispatched', 'running']);

export async function ensureRendition(
  mediaId: string,
  needs480: boolean,
  onProgress?: (p: RenditionProgress) => void
): Promise<boolean> {
  if (!needs480) return true;

  try {
    const cur = await fetch(`/api/media/${encodeURIComponent(mediaId)}/rendition`, { cache: 'no-store' }).then((r) => r.json());
    if (cur?.status === 'done' && cur?.ready) return true;
    if (!ACTIVE.has(String(cur?.status))) {
      await fetch(`/api/media/${encodeURIComponent(mediaId)}/rendition`, { method: 'POST' });
    }
  } catch {
    return false;
  }

  const deadline = Date.now() + 30 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const r = await fetch(`/api/media/${encodeURIComponent(mediaId)}/rendition`, { cache: 'no-store' }).then((x) => x.json());
      onProgress?.({ status: String(r?.status || 'queued'), progress: Number(r?.progress) || 0 });
      if (r?.status === 'done' && r?.ready) return true;
      if (r?.status === 'error') return false;
    } catch {
      /* 网络抖动：继续轮询 */
    }
  }
  return false;
}
