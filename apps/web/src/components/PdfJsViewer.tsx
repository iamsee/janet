'use client';

import { Loader2, Minus, Plus, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cleanWordToken, generateLemmaCandidates } from '@/lib/lemma';
// 官方 pdf_viewer.css：文本层的 font-size / transform / --min-font-size 补偿规则
// 都与 pdf.js TextLayer 严格配套，自己手写容易出现基线偏移。
import 'pdfjs-dist/web/pdf_viewer.css';

/**
 * 自建 pdf.js 阅读器：canvas 画页面 + 透明文本层按词切分。
 *
 * 关键设计（都是手机端实测踩出来的）：
 * 1) 用 legacy 构建 + ES2024 polyfill：Android WebView < 119 没有
 *    Promise.withResolvers / Map.getOrInsertComputed / URL.parse。
 * 2) DPR 只通过 render({transform}) 作用一次，绝不 ctx.setTransform（否则 DPR>1 时整页空白）。
 * 3) 渲染全局串行队列：手机 GPU/Canvas 并发的两帧（缩放前后）会互相清空画布，
 *    表现为"只剩高亮条、文字没了"。
 * 4) 只在真正落笔前才清空 canvas；过期任务直接丢弃。
 */

interface PdfJsViewerProps {
  fileUrl: string;
  title?: string;
  savedWords?: Set<string>;
  examWords?: Set<string>;
  activeWord?: string | null;
  onWordClick: (word: string, rect: DOMRect, page: number) => void;
  /** 正在朗读的句子：在画布上按词框标出，跟着语音走 */
  readingText?: string | null;
}

interface PageSlot {
  num: number;
  width: number;
  height: number;
  rendered: boolean;
}

const STYLE_ID = 'janet-pdfjs-style';
/** 服务端返回的一页词框（单位：pdf.js scale=1 的 viewport 坐标） */
interface WordBox {
  t: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
interface PageGeom {
  page: number;
  width: number;
  height: number;
  words: WordBox[];
}

const PDF_STYLE = `
.janet-pdf-scroll { height:100%; overflow:auto; background: var(--bg-deep); -webkit-overflow-scrolling:touch; }
.janet-pdf-page {
  position: relative; margin: 0 auto 14px; background: #fff;
  box-shadow: 0 6px 24px rgba(0,0,0,.45); border-radius: 2px;
}
.janet-pdf-page > canvas { display:block; border-radius:2px; }
/* 高亮覆盖层：位置完全由服务端词框 × 缩放决定，不参与命中，不挡点击 */
.janet-pdf-page > canvas.janet-pdf-hl {
  position: absolute; left: 0; top: 0; pointer-events: none; z-index: 2;
}
.janet-pdf-placeholder {
  position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
  color: var(--text-3); font-size:12px; background:#fff;
}
`;
let styleInjected = false;
/** 注入阅读器样式（一次） */
function ensureStyle(): void {
  if (styleInjected || typeof document === 'undefined') return;
  styleInjected = true;
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = PDF_STYLE;
  document.head.appendChild(el);
}

let polyfilled = false;
/**
 * pdf.js 的 legacy 构建仍用到这些 ES2024 API；Android WebView 113 一类内核没有，
 * 缺了会直接抛 TypeError（表现为 PDF 一片空白）。
 */
function ensurePdfPolyfills(): void {
  if (polyfilled || typeof window === 'undefined') return;
  polyfilled = true;

  type AnyRec = Record<string, unknown>;
  const P = Promise as unknown as AnyRec & typeof Promise;
  if (typeof P.withResolvers !== 'function') {
    (P as AnyRec).withResolvers = function withResolvers<T>() {
      let resolve!: (v: T | PromiseLike<T>) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
  }

  const mapProto = Map.prototype as unknown as AnyRec;
  if (typeof mapProto.getOrInsertComputed !== 'function') {
    (mapProto as AnyRec).getOrInsertComputed = function getOrInsertComputed<K, V>(
      this: Map<K, V>,
      key: K,
      fn: (k: K) => V
    ): V {
      if (this.has(key)) return this.get(key) as V;
      const value = fn(key);
      this.set(key, value);
      return value;
    };
  }
}

function wordMatches(set: Set<string> | undefined, token: string): boolean {
  if (!set || set.size === 0) return false;
  const lower = token.toLowerCase();
  if (set.has(lower)) return true;
  const clean = cleanWordToken(token) || lower;
  if (set.has(clean)) return true;
  for (const cand of generateLemmaCandidates(clean)) {
    if (set.has(cand)) return true;
  }
  return false;
}

/**
 * 把一句朗读文本对齐到该页的词框，返回命中词的下标集合。
 *
 * 做法：把整页词框归一化成 token 序列，用「滑动窗口逐位比对」找最匹配的一段。
 * 比"从 0 开始向后贪心"稳得多——句子通常从段落中间开始，贪心会一路错位。
 */
function matchReadingWords(words: WordBox[], text: string): Set<number> {
  const out = new Set<number>();
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9']/g, '');
  const tokens = (text.toLowerCase().match(/[a-z0-9']+/g) || []).map(norm).filter(Boolean);
  if (!tokens.length || !words.length) return out;

  const page = words.map((w) => norm(w.t));
  let bestStart = -1;
  let bestScore = 0;
  for (let start = 0; start < page.length; start += 1) {
    if (page[start] !== tokens[0]) continue;
    let score = 0;
    let j = start;
    for (const tk of tokens) {
      if (j >= page.length) break;
      if (page[j] === tk) {
        score += 1;
        j += 1;
      } else if (page[j + 1] === tk) {
        // 容忍一个"多出来的词"（页码、脚注、连字符断开等）
        score += 0.8;
        j += 2;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
  }

  if (bestStart < 0 || bestScore < tokens.length * 0.6) return out;
  // 按同样的推进方式标出真正命中的词
  let j = bestStart;
  let matched = 0;
  for (const tk of tokens) {
    if (j >= page.length) break;
    if (page[j] === tk) {
      out.add(j);
      matched += 1;
      j += 1;
    } else if (page[j + 1] === tk) {
      out.add(j + 1);
      matched += 1;
      j += 2;
    }
  }
  return matched >= tokens.length * 0.6 ? out : new Set<number>();
}

export function PdfJsViewer({
  fileUrl,
  title,
  savedWords,
  examWords,
  activeWord,
  onWordClick,
  readingText,
}: PdfJsViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjsRef = useRef<any>(null);

  /** 已渲染 {@code page@scale} 集合 */
  const renderedRef = useRef<Set<string>>(new Set());
  /** 每页的词框几何（服务端算好，设备无关）；null = 该页没有文字层 */
  const geomRef = useRef<Map<number, PageGeom | null>>(new Map());
  const geomInflight = useRef<Map<number, Promise<PageGeom | null>>>(new Map());
  const queueRef = useRef<number[]>([]);
  const runningRef = useRef(false);
  const scaleRef = useRef(1.2);
  const baseWidthRef = useRef(0);
  const baseHeightRef = useRef(0);
  const autoFitRef = useRef(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState<PageSlot[]>([]);
  const [scale, setScale] = useState(1.2);
  const [containerWidth, setContainerWidth] = useState(0);
  const [highlightSaved, setHighlightSaved] = useState(true);
  /** 构建号：用于确认手机上跑的是不是最新前端 */
  const [buildId, setBuildId] = useState('');

  const activeNorm = useMemo(
    () => (activeWord ? cleanWordToken(activeWord) || activeWord.toLowerCase() : null),
    [activeWord]
  );

  useEffect(() => {
    ensureStyle();
    fetch('/api/version', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: { short?: string }) => setBuildId(d.short || ''))
      .catch(() => undefined);
  }, []);

  /** 串行渲染：一次只画一页，避免并发清空画布 */
  const drainQueue = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      while (queueRef.current.length > 0) {
        const num = queueRef.current.shift()!;
        // eslint-disable-next-line no-await-in-loop
        await renderPageNow(num);
      }
    } finally {
      runningRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const enqueue = useCallback(
    (num: number) => {
      if (!queueRef.current.includes(num)) queueRef.current.push(num);
      void drainQueue();
    },
    [drainQueue]
  );

  const renderPageNow = useCallback(async (num: number) => {
    const pdf = pdfRef.current;
    const pdfjs = pdfjsRef.current;
    const host = pageRefs.current.get(num);
    const useScale = scaleRef.current;
    const key = `${num}@${useScale}`;
    if (!pdf || !pdfjs || !host || renderedRef.current.has(key)) return;
    renderedRef.current.add(key);

    try {
      const page = await pdf.getPage(num);
      if (scaleRef.current !== useScale) return;

      const viewport = page.getViewport({ scale: useScale });
      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
      const cssW = Math.round(viewport.width);
      const cssH = Math.round(viewport.height);

      let canvas = host.querySelector('canvas') as HTMLCanvasElement | null;
      if (!canvas) {
        canvas = document.createElement('canvas');
        host.appendChild(canvas);
      }
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      host.style.width = `${cssW}px`;
      host.style.height = `${cssH}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      // DPR 只在这里作用一次
      await page.render({
        canvasContext: ctx,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      }).promise;
      if (scaleRef.current !== useScale) return;

      // —— 词框几何来自服务端（与设备字体无关），不再渲染 DOM 文本层 ——
      // 文本层用系统字体排版，不同手机算出来的词宽不同，正是"that 分离 / 下划线横移 /
      // 点击命中错词"的根因。这里只用 PDF 自身的文本度量，坐标对任何设备都一样。
      await ensurePageWords(num);
      if (scaleRef.current !== useScale) return;
      paintPage(num);
      setPages((prev) => prev.map((p) => (p.num === num ? { ...p, rendered: true } : p)));
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[JanetPDF] render page failed', num, useScale, e);
      renderedRef.current.delete(key);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 词框几何（懒加载 + 去重） */
  const ensurePageWords = useCallback(
    async (num: number): Promise<PageGeom | null> => {
      if (geomRef.current.has(num)) return geomRef.current.get(num) || null;
      const inflight = geomInflight.current.get(num);
      if (inflight) return inflight;
      const m = fileUrl.match(/\/api\/docs\/([^/]+)\/file/);
      if (!m) {
        geomRef.current.set(num, null);
        return null;
      }
      const task = fetch(`/api/docs/${m[1]}/words?page=${num}`)
        .then((r) => (r.ok ? (r.json() as Promise<PageGeom>) : null))
        .then((d) => {
          geomRef.current.set(num, d);
          return d;
        })
        .catch(() => {
          geomRef.current.set(num, null);
          return null;
        })
        .finally(() => geomInflight.current.delete(num));
      geomInflight.current.set(num, task);
      return task;
    },
    [fileUrl]
  );

  /** 在页面顶部画一层高亮 canvas：位置完全由词框 × 缩放决定 */
  const paintPage = useCallback(
    (num: number) => {
      const host = pageRefs.current.get(num);
      if (!host) return;
      const geom = geomRef.current.get(num) || null;
      const scaleNow = scaleRef.current;
      const cssW = Math.max(1, Math.round((geom?.width || baseWidthRef.current || 1) * scaleNow));
      const cssH = Math.max(1, Math.round((geom?.height || baseHeightRef.current || 1) * scaleNow));
      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);

      let ov = host.querySelector('canvas.janet-pdf-hl') as HTMLCanvasElement | null;
      if (!ov) {
        ov = document.createElement('canvas');
        ov.className = 'janet-pdf-hl';
        host.appendChild(ov);
      }
      if (ov.width !== Math.floor(cssW * dpr) || ov.height !== Math.floor(cssH * dpr)) {
        ov.width = Math.floor(cssW * dpr);
        ov.height = Math.floor(cssH * dpr);
      }
      ov.style.width = `${cssW}px`;
      ov.style.height = `${cssH}px`;

      const ctx = ov.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);
      if (!geom) return;

      const s = cssW / geom.width;
      const line = (x0: number, x1: number, y: number, color: string, width: number, dash?: number[]) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        if (dash) ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(x1, y);
        ctx.stroke();
        ctx.restore();
      };

      // 朗读跟随：在词框上铺一层淡蓝底 + 行首竖条
      const reading =
        readingText && readingText.trim() ? matchReadingWords(geom.words, readingText) : null;
      if (reading && reading.size > 0) {
        let lastLineY = Number.NaN;
        geom.words.forEach((word, i) => {
          if (!reading.has(i)) return;
          const x = word.x * s;
          const y = word.y * s;
          const w = word.w * s;
          const h = word.h * s;
          ctx.fillStyle = 'rgba(19,113,230,0.12)';
          ctx.fillRect(x, y, w, h);
          if (!(Math.abs(word.y - lastLineY) < 2)) {
            ctx.fillStyle = 'rgba(19,113,230,0.55)';
            ctx.fillRect(x - Math.max(1.5, h * 0.12), y, Math.max(1.5, h * 0.12), h);
            lastLineY = word.y;
          }
        });
      }

      for (const word of geom.words) {
        const isSaved = highlightSaved && wordMatches(savedWords, word.t);
        const isExam = !isSaved && wordMatches(examWords, word.t);
        const norm = cleanWordToken(word.t) || word.t.toLowerCase();
        const isActive = Boolean(activeNorm) && norm === activeNorm;
        if (!isSaved && !isExam && !isActive) continue;

        const x = word.x * s;
        const y = word.y * s;
        const w = word.w * s;
        const h = word.h * s;
        // 下划线画在**下伸部（g/y/p 的尾巴）之下**：
        // 词框底边 y+h 已经包含约 0.22em 的下伸空间，再留一点空隙，
        // 手机小字号下也不会压住 "apology / Throughout / privacy" 这类字。
        const baseY = y + h + Math.max(1.5, h * 0.18);

        if (isActive) {
          ctx.fillStyle = 'rgba(19,113,230,0.30)';
          ctx.fillRect(x, y, w, h);
          line(x, x + w, baseY, '#a0dcff', Math.max(1.5, h * 0.075));
        } else if (isSaved) {
          ctx.fillStyle = 'rgba(255,138,21,0.10)';
          ctx.fillRect(x, y, w, h);
          line(x, x + w, baseY, 'rgba(255,138,21,0.95)', Math.max(1.5, h * 0.075));
        } else {
          line(x, x + w, baseY, 'rgba(111,190,100,0.95)', Math.max(1, h * 0.05), [2, 2]);
        }
      }
    },
    [savedWords, examWords, activeNorm, highlightSaved, readingText]
  );

  /** 词集/选中词/显隐变化：只重画覆盖层 */
  const applyHighlights = useCallback(() => {
    for (const num of geomRef.current.keys()) paintPage(num);
  }, [paintPage]);

  // 载入 PDF
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPages([]);
    renderedRef.current.clear();
    queueRef.current = [];

    (async () => {
      try {
        ensurePdfPolyfills();
        const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        pdfjsRef.current = pdfjs;

        const doc = await pdfjs.getDocument({
          url: fileUrl,
          withCredentials: false,
          // 关键：提供标准字体与 CMap，文本层才能用与 PDF 一致的字宽度量，
          // 否则长句里的单词会横向漂移（高亮偏移、点击命中错词）。
          standardFontDataUrl: '/standard_fonts/',
          cMapUrl: '/cmaps/',
          cMapPacked: true,
        }).promise;
        if (cancelled) {
          void doc.destroy();
          return;
        }
        pdfRef.current = doc;

        const first = await doc.getPage(1);

        const base = first.getViewport({ scale: 1 });
        baseWidthRef.current = base.width;
        baseHeightRef.current = base.height;
        autoFitRef.current = false;

        const slots: PageSlot[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          slots.push({ num: i, width: base.width * scale, height: base.height * scale, rendered: false });
        }
        if (!cancelled) {
          setPages(slots);
          setLoading(false);
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      const doc = pdfRef.current;
      pdfRef.current = null;
      queueRef.current = [];
      if (doc) void doc.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileUrl]);

  // 容器宽度
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setContainerWidth(el.clientWidth));
    ro.observe(el);
    setContainerWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // 首次适配宽度（只自动执行一次）
  useEffect(() => {
    if (autoFitRef.current || !pages.length || !containerWidth || !baseWidthRef.current) return;
    autoFitRef.current = true;
    const next = Math.max(0.35, Math.min(2.5, (containerWidth - 24) / baseWidthRef.current));
    setScale(Number(next.toFixed(2)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages.length, containerWidth]);

  // 缩放变化：清空已渲染记录与队列，更新占位尺寸
  useEffect(() => {
    scaleRef.current = scale;
    renderedRef.current.clear();
    queueRef.current = [];
    setPages((prev) =>
      prev.map((p) => ({
        ...p,
        width: baseWidthRef.current ? baseWidthRef.current * scale : p.width,
        height: baseHeightRef.current ? baseHeightRef.current * scale : p.height,
        rendered: false,
      }))
    );
  }, [scale]);

  // 可见页懒渲染
  useEffect(() => {
    if (pages.length === 0) return;
    const root = scrollRef.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const num = Number((entry.target as HTMLElement).dataset.pageNum || '0');
          if (num > 0) enqueue(num);
        }
      },
      { root, rootMargin: '500px 0px' }
    );
    pageRefs.current.forEach((el) => io.observe(el));
    enqueue(1);
    enqueue(2);
    return () => io.disconnect();
  }, [pages.length, scale, enqueue]);

  // 高亮/开关变化：只改 class，不重渲染
  useEffect(() => {
    applyHighlights();
  }, [applyHighlights, pages]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const pageEl = (e.target as HTMLElement).closest('.janet-pdf-page') as HTMLElement | null;
    if (!pageEl) return;
    const num = Number(pageEl.getAttribute('data-page-num') || '0');
    const geom = geomRef.current.get(num);
    if (!geom) return;

    // 屏幕坐标 → 页坐标（scale=1 的 viewport 坐标），再在词框里找最近的词
    const box = pageEl.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(geom.width * scaleRef.current));
    const s = cssW / geom.width;
    const px = (e.clientX - box.left) / s;
    const py = (e.clientY - box.top) / s;

    let best: WordBox | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const word of geom.words) {
      const dy = py < word.y ? word.y - py : py > word.y + word.h ? py - (word.y + word.h) : 0;
      // 允许点在行内上下 60% 字高的范围内（手指比鼠标粗）
      if (dy > word.h * 0.6) continue;
      const dx = px < word.x ? word.x - px : px > word.x + word.w ? px - (word.x + word.w) : 0;
      if (dx > word.w * 0.6 + word.h * 0.35) continue;
      const cost = dx + dy * 2;
      if (cost < bestCost) {
        bestCost = cost;
        best = word;
      }
    }
    if (typeof window !== 'undefined') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__janetHit = {
        num, px: Number(px.toFixed(1)), py: Number(py.toFixed(1)), s: Number(s.toFixed(3)),
        boxTop: Number(box.top.toFixed(1)), boxLeft: Number(box.left.toFixed(1)),
        scale: scaleRef.current, geomW: geom.width, word: best ? best.t : null,
      };
    }
    if (!best) return;

    const rect = new DOMRect(box.left + best.x * s, box.top + best.y * s, best.w * s, best.h * s);
    e.stopPropagation();
    onWordClick(best.t, rect, num);
  };

  const fitScale = useCallback(() => {
    if (!containerWidth || !baseWidthRef.current) return;
    const next = Math.max(0.35, Math.min(2.5, (containerWidth - 24) / baseWidthRef.current));
    setScale(Number(next.toFixed(2)));
  }, [containerWidth]);

  return (
    <div className="flex h-full min-w-0 flex-col bg-deep">
      <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-1 border-b border-line px-2 py-1.5 text-xs text-ink-2">
        <span className="min-w-0 truncate text-[11px] text-ink-2">
          {pages.length > 0 ? `${pages.length} 页 · 原文点词` : title || 'PDF'}
          {buildId && <span className="ml-1.5 opacity-50">v{buildId}</span>}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setHighlightSaved((v) => !v)}
            className={`mr-0.5 rounded border px-1.5 py-1 text-[11px] transition ${
              highlightSaved
                ? 'border-accent/50 bg-accent/15 text-accent'
                : 'border-line bg-ink/5 text-ink-2'
            }`}
            title="显示/隐藏已学生词高亮"
          >
            生词
          </button>
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.35, Number((s - 0.15).toFixed(2))))}
            className="rounded border border-line bg-ink/5 p-1 hover:bg-ink/10"
            title="缩小"
          >
            <Minus className="h-3 w-3" />
          </button>
          <span className="w-9 text-center text-[11px] tabular-nums">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(3, Number((s + 0.15).toFixed(2))))}
            className="rounded border border-line bg-ink/5 p-1 hover:bg-ink/10"
            title="放大"
          >
            <Plus className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={fitScale}
            className="rounded border border-line bg-ink/5 p-1 hover:bg-ink/10"
            title="适应宽度"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="janet-pdf-scroll min-w-0 flex-1 px-1.5 py-2">
        {loading && (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-ink-2">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在解析 PDF…
          </div>
        )}
        {error && (
          <div className="m-3 rounded-lg border border-red-500/30 bg-red-950/40 p-3 text-xs text-red-200">
            PDF 加载失败：{error}
          </div>
        )}
        {!loading && !error && (
          <div className="mx-auto w-full" style={{ maxWidth: containerWidth ? `${containerWidth}px` : undefined }}>
            {pages.map((p) => (
              <div
                key={p.num}
                data-page-num={p.num}
                ref={(el) => {
                  if (el) pageRefs.current.set(p.num, el);
                  else pageRefs.current.delete(p.num);
                }}
                className="janet-pdf-page"
                style={{ width: `${Math.round(p.width)}px`, height: `${Math.round(p.height)}px` }}
                onClick={handleClick}
              >
                {!p.rendered && (
                  <div className="janet-pdf-placeholder" style={{ width: '100%', height: '100%' }}>
                    第 {p.num} 页
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
