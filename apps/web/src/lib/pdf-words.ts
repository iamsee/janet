import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * 服务端 PDF 词框（geometry）提取。
 *
 * 目的：让「高亮 / 点击」不再依赖浏览器文本层——文本层用**系统字体**排版，
 * 不同手机（字体回退、DPR、WebView 版本）算出来的词宽各不相同，于是
 * "that → t hat"、下划线横移、点击命中错词全都会因设备而异。
 *
 * 这里用 pdf.js 在 Node 侧解析每页的 text item（item 的 transform / width
 * 直接来自 PDF 字号与字宽，与设备无关），再按字符宽度表把 item 切成单词，
 * 得到以「scale=1 的 viewport 坐标」为单位的词框。客户端只需要：
 *   屏幕坐标 = 词框 × 当前缩放
 * 因为这份几何是常量，所有设备看到的高亮与点击范围完全一致。
 *
 * 缓存：/data/pdf-words/<sha1>.json（按文件 size+mtime 失效），一页一个数组。
 */

export interface WordBox {
  /** 单词文本（未做 lemma 处理） */
  t: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageWords {
  /** 页面在 scale=1 下的宽高（viewport 坐标） */
  width: number;
  height: number;
  words: WordBox[];
}

const CACHE_DIR = path.join(process.env.DATA_DIR || '/data', 'pdf-words');

/**
 * 字符宽度表（Helvetica AFM，1/1000 em）。
 * 只用于在 **一个 item 内部** 把总宽按词分配；item 的总宽由 PDF 给出，
 * 所以分配是归一化的——字体表与原件不同只会造成词边界几像素内的偏差，
 * 且这份偏差对所有设备完全相同。
 */
const W: Record<string, number> = {
  ' ': 278, '!': 278, '"': 355, '#': 556, $: 556, '%': 889, '&': 667, "'": 191,
  '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
  '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556, '8': 556, '9': 556,
  ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500,
  K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611,
  U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  '[': 278, '\\': 278, ']': 278, '^': 469, _: 556, '`': 333,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222,
  k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278,
  u: 556, v: 500, w: 722, x: 500, y: 500, z: 500,
  '{': 334, '|': 260, '}': 334, '~': 584,
  '‘': 222, '’': 222, '“': 333, '”': 333, '–': 556, '—': 1000, '…': 1000, '•': 350,
};

function charW(ch: string): number {
  const w = W[ch];
  if (typeof w === 'number') return w;
  const code = ch.codePointAt(0) || 0;
  if (code > 0x2e80) return 1000; // CJK 等宽
  return 556; // 未知拉丁字符按平均宽度
}

/** 字符分类：拟合时以"类"为单位求一个缩放系数，样本足够多、又不会过拟合 */
const CLASSES = ['space', 'narrow', 'ftr', 'wide', 'upper', 'digit', 'punct', 'lower'] as const;
type Cls = (typeof CLASSES)[number];

function clsOf(ch: string): Cls {
  if (/\s/.test(ch)) return 'space';
  if ('ilj.,;:\'’!|`'.includes(ch)) return 'narrow';
  if ('ftr'.includes(ch)) return 'ftr';
  if ('mwMW@'.includes(ch)) return 'wide';
  if (/[A-Z]/.test(ch)) return 'upper';
  if (/[0-9]/.test(ch)) return 'digit';
  if (/[^\p{L}\p{N}]/u.test(ch)) return 'punct';
  return 'lower';
}

/** 解 n 元线性方程组（高斯消元，带主元），用于 8×8 的正规方程 */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c += 1) {
    let piv = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-9) continue;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r += 1) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (!f) continue;
      for (let k = c; k <= n; k += 1) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => (Math.abs(row[i]) < 1e-9 ? 1 : row[n] / row[i]));
}

/**
 * 用整份文档的 (item 文本, item 宽度) 拟合每个字符类的宽度系数。
 * 目标：让"按字数比例切词"变成"按该 PDF 实际字体的比例切词"。
 */
function fitClassScale(items: Array<{ str: string; width: number; height: number }>): Record<Cls, number> {
  const idx = new Map(CLASSES.map((c, i) => [c, i]));
  const n = CLASSES.length;
  const AtA: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const Atb: number[] = new Array(n).fill(0);
  for (const it of items) {
    if (!it.str || it.width <= 0 || it.height <= 0) continue;
    const row = new Array(n).fill(0);
    for (const ch of Array.from(it.str)) row[idx.get(clsOf(ch)) as number] += charW(ch);
    // 归一化到"1 em"：item.width = fontSize/1000 × ΣcharW，除掉字号后各类系数才可比
    const target = (it.width / it.height) * 1000;
    for (let i = 0; i < n; i += 1) {
      if (!row[i]) continue;
      Atb[i] += row[i] * target;
      for (let j = 0; j < n; j += 1) if (row[j]) AtA[i][j] += row[i] * row[j];
    }
  }
  // 岭回归：向 1.0 收缩，避免小样本类跑飞
  const lambda = 1e-4 * AtA.reduce((s, r, i) => s + r[i], 0);
  for (let i = 0; i < n; i += 1) {
    AtA[i][i] += lambda || 1e-6;
    Atb[i] += (lambda || 1e-6) * 1;
  }
  const sol = solve(AtA, Atb);
  const out = {} as Record<Cls, number>;
  CLASSES.forEach((c, i) => {
    const v = sol[i];
    out[c] = Number.isFinite(v) && v > 0.2 && v < 3 ? v : 1;
  });
  return out;
}

function hashKey(seed: string): string {
  return crypto.createHash('sha1').update(seed).digest('hex').slice(0, 20);
}

async function cachePath(filePath: string): Promise<string> {
  const st = await fs.stat(filePath);
  const key = hashKey(`${path.resolve(filePath)}|${st.size}|${st.mtimeMs}`);
  return path.join(CACHE_DIR, `${key}.json`);
}

async function readCache(filePath: string): Promise<PageWords[] | null> {
  try {
    const p = await cachePath(filePath);
    const raw = await fs.readFile(p, 'utf8');
    return JSON.parse(raw) as PageWords[];
  } catch {
    return null;
  }
}

async function writeCache(filePath: string, pages: PageWords[]): Promise<void> {
  try {
    const p = await cachePath(filePath);
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(p, JSON.stringify(pages));
  } catch {
    // 缓存失败不影响主流程
  }
}

/** 把一个 text item 按词切开，并把 item 的总宽按字符宽度表归一化分配 */
function splitItem(
  str: string,
  width: number,
  x0: number,
  baseline: number,
  height: number,
  scale: Record<Cls, number>,
  out: WordBox[]
): void {
  if (!str || width <= 0) return;
  const cw = (ch: string) => charW(ch) * (scale[clsOf(ch)] || 1);
  const total = Array.from(str).reduce((n, ch) => n + cw(ch), 0);
  if (total <= 0) return;
  const k = width / total;

  // 逐词累积 x：只在「非空白段」输出词
  let cursor = 0;
  let i = 0;
  const chars = Array.from(str);
  while (i < chars.length) {
    if (/\s/.test(chars[i])) {
      cursor += cw(chars[i]);
      i += 1;
      continue;
    }
    let j = i;
    let wsum = 0;
    while (j < chars.length && !/\s/.test(chars[j])) {
      wsum += cw(chars[j]);
      j += 1;
    }
    const text = chars.slice(i, j).join('');
    // 去掉纯控制字符/替换字符
    const clean = text.replace(/[\u0000-\u001f\u007f\ufffd]/g, '');
    if (clean.trim()) {
      out.push({
        t: clean,
        x: x0 + cursor * k,
        y: baseline - height * 0.78,
        w: wsum * k,
        h: height,
      });
    }
    cursor += wsum;
    i = j;
  }
}

interface GeometryCache {
  version: 1;
  numPages: number;
  /** 字符类宽度系数（用已提取页的样本拟合，后续页复用） */
  fit: Record<Cls, number> | null;
  /** 按页号索引；null = 尚未提取 */
  pages: Array<PageWords | null>;
}

async function openDoc(filePath: string): Promise<any> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(await fs.readFile(filePath));
  const doc = await pdfjs.getDocument({
    data,
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
  }).promise;
  return { pdfjs, doc };
}

/** 提取一批页：返回 pages 与用于拟合的样本 */
async function extractPages(
  pdfjs: any,
  doc: any,
  fromPage: number,
  toPage: number,
  fit: Record<Cls, number> | null
): Promise<{ pages: PageWords[]; fit: Record<Cls, number>; items: Array<{ str: string; width: number; height: number }> }> {
  const collected: Array<{ page: number; width: number; height: number; items: Array<{ s: string; w: number; x: number; y: number; h: number }> }> = [];
  const samples: Array<{ str: string; width: number; height: number }> = [];

  for (let n = fromPage; n <= toPage; n += 1) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent({ disableCombineTextItems: true });
    const items: Array<{ s: string; w: number; x: number; y: number; h: number }> = [];
    for (const item of tc.items as Array<any>) {
      if (typeof item.str !== 'string' || !item.str.trim()) continue;
      const m = pdfjs.Util.transform(vp.transform, item.transform);
      const height = Math.abs(item.height || m[3] || 10);
      // 只处理水平文本（竖排/旋转文字跳过）
      if (Math.abs(m[1]) > 0.01 || Math.abs(m[2]) > 0.01) continue;
      items.push({ s: item.str, w: Math.abs(item.width || 0), x: m[4], y: m[5], h: height });
      samples.push({ str: item.str, width: Math.abs(item.width || 0), height });
    }
    collected.push({ page: n, width: vp.width, height: vp.height, items });
    page.cleanup();
  }

  const used = fit || fitClassScale(samples);
  const pages = collected.map((p) => {
    const words: WordBox[] = [];
    for (const it of p.items) splitItem(it.s, it.w, it.x, it.y, it.h, used, words);
    words.sort((a, b) => (Math.abs(a.y - b.y) > 2 ? a.y - b.y : a.x - b.x));
    return { width: p.width, height: p.height, words } as PageWords;
  });
  return { pages, fit: used, items: samples };
}

async function readCacheFile(filePath: string): Promise<GeometryCache | null> {
  try {
    const p = await cachePath(filePath);
    const raw = JSON.parse(await fs.readFile(p, 'utf8')) as GeometryCache;
    if (raw?.version !== 1 || !Array.isArray(raw.pages)) return null;
    return raw;
  } catch {
    return null;
  }
}

async function writeCacheFile(filePath: string, cache: GeometryCache): Promise<void> {
  try {
    const p = await cachePath(filePath);
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(p, JSON.stringify(cache));
  } catch {
    // 缓存失败不影响主流程
  }
}

/**
 * 取第 pageNum 页的词框。首次调用只提取前 3 页（快速返回），
 * 后续翻页按需补齐——大部头书目不会因为"先算整本"而卡住首屏。
 */
export async function getPageWords(filePath: string, pageNum: number): Promise<PageWords | null> {
  try {
    let cache = await readCacheFile(filePath);
    if (cache && cache.pages[pageNum - 1]) return cache.pages[pageNum - 1];

    const { pdfjs, doc } = await openDoc(filePath);
    try {
      if (!cache) {
        cache = { version: 1, numPages: doc.numPages, fit: null, pages: new Array(doc.numPages).fill(null) };
      }
      const target = Math.min(Math.max(pageNum, 3), cache.numPages);
      // 已提取到哪一页
      let done = 0;
      for (let i = 0; i < cache.pages.length; i += 1) if (cache.pages[i]) done = i + 1;

      if (done < target) {
        const { pages, fit } = await extractPages(pdfjs, doc, done + 1, target, cache.fit);
        pages.forEach((pg, i) => {
          cache!.pages[done + i] = pg;
        });
        cache.fit = fit;
        await writeCacheFile(filePath, cache);
      }
      return cache.pages[pageNum - 1] || null;
    } finally {
      await doc.destroy();
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[pdf-words] extract failed', filePath, pageNum, e);
    return null;
  }
}
