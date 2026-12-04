import { createWorker } from 'tesseract.js';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 屏幕截图 OCR。
 *
 * 为什么用 OCR 而不是视觉模型：当前 new-api 分组下没有可用的多模态渠道
 * （gemini-3.8-flash / ag/* 全部 403 或 model_not_found），
 * 而截图里 90% 是有用信息的是文字，量化和延迟都更可控。
 * 等视觉渠道恢复，这里换成一个 image_url 调用即可，上层不用改。
 */

type Worker = Awaited<ReturnType<typeof createWorker>>;

const globalForOcr = globalThis as unknown as {
  ocrWorker?: Promise<Worker>;
  ocrQueue?: Promise<unknown>;
};

function langPath(): string {
  return (
    process.env.OCR_LANG_PATH ||
    path.join(process.env.DATA_DIR || '/data', 'ocr-lang')
  );
}

async function getWorker(): Promise<Worker> {
  if (!globalForOcr.ocrWorker) {
    const dir = langPath();
    const hasEng = fs.existsSync(path.join(dir, 'eng.traineddata.gz'));
    const hasChi = fs.existsSync(path.join(dir, 'chi_sim.traineddata.gz'));
    const langs = hasEng && hasChi ? 'eng+chi_sim' : 'eng';
    globalForOcr.ocrWorker = createWorker(langs, 1, {
      langPath: hasEng ? dir : undefined,
      cachePath: '/tmp',
    });
  }
  return globalForOcr.ocrWorker;
}

/** 串行执行：tesseract 单 worker 并发会互相踩 */
export async function ocrImage(buf: Buffer): Promise<string> {
  const run = async () => {
    const worker = await getWorker();
    const res = await worker.recognize(buf);
    return (res.data.text || '').replace(/\n{3,}/g, '\n\n').trim();
  };
  const prev = globalForOcr.ocrQueue ?? Promise.resolve();
  const next = prev.then(run, run);
  globalForOcr.ocrQueue = next.catch(() => undefined);
  return next;
}

/** 接受 data:image/jpeg;base64,... */
export async function ocrDataUrl(dataUrl: string): Promise<string> {
  const m = /^data:image\/[a-z+]+;base64,(.+)$/i.exec(dataUrl.trim());
  if (!m) throw new Error('image must be a base64 data URL');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 1024) throw new Error('image too small');
  if (buf.length > 8 * 1024 * 1024) throw new Error('image too large');
  return ocrImage(buf);
}
