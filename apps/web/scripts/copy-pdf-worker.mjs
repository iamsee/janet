import fs from 'node:fs';
import path from 'node:path';

/**
 * 把 pdfjs-dist 的 worker 复制到 public/，供浏览器端 new Worker() 使用。
 * 同时注入 ES2024 polyfill：pdf.js 5.x 用了 Promise.withResolvers / Promise.try /
 * AbortSignal.any，这些 API 在 Android WebView < 119 上不存在，会直接抛
 * "Promise.withResolvers is not a function" 导致 PDF 完全加载失败。
 * 放在构建前置步骤里，避免把 1.2MB 第三方产物提交进仓库。
 */

const POLYFILL = `/* polly-web polyfill for older mobile WebViews (Android Chrome/WebView < 119) */
if (typeof Promise.withResolvers !== "function") {
  Promise.withResolvers = function () {
    var resolve, reject;
    var promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
    return { promise: promise, resolve: resolve, reject: reject };
  };
}
if (typeof Promise.try !== "function") {
  Promise.try = function (fn) {
    var args = Array.prototype.slice.call(arguments, 1);
    return new Promise(function (resolve) { resolve(fn.apply(null, args)); });
  };
}
if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any !== "function") {
  AbortSignal.any = function (signals) {
    var controller = new AbortController();
    var onAbort = function () {
      var aborted = signals.filter(function (s) { return s.aborted; })[0];
      controller.abort(aborted ? aborted.reason : undefined);
      signals.forEach(function (s) { s.removeEventListener("abort", onAbort); });
    };
    signals.forEach(function (s) {
      if (s.aborted) { onAbort(); return; }
      s.addEventListener("abort", onAbort, { once: true });
    });
    return controller.signal;
  };
}

if (typeof URL.parse !== "function") {
  URL.parse = function (url, base) {
    try { return new URL(url, base); } catch (e) { return null; }
  };
}
if (typeof Uint8Array !== "undefined" && typeof Uint8Array.prototype.toBase64 !== "function") {
  Object.defineProperty(Uint8Array.prototype, "toBase64", {
    value: function () {
      var s = "";
      for (var i = 0; i < this.length; i++) s += String.fromCharCode(this[i]);
      return btoa(s);
    },
    writable: true, configurable: true
  });
}
if (typeof Uint8Array !== "undefined" && typeof Uint8Array.prototype.toHex !== "function") {
  Object.defineProperty(Uint8Array.prototype, "toHex", {
    value: function () {
      var s = "";
      for (var i = 0; i < this.length; i++) s += this[i].toString(16).padStart(2, "0");
      return s;
    },
    writable: true, configurable: true
  });
}
`;

const root = process.cwd();
const srcDir = path.join(root, 'node_modules', 'pdfjs-dist', 'legacy', 'build');
const outDir = path.join(root, 'public');
const files = ['pdf.worker.min.mjs'];

fs.mkdirSync(outDir, { recursive: true });

// pdf.js 需要标准字体与 CMap 资源，否则文本层只能用 sans-serif 兜底，
// 每个单词的字宽与 PDF 内嵌字体不一致 → 高亮/点击在长行上横向漂移。
function copyDir(fromDir, toDir) {
  if (!fs.existsSync(fromDir)) {
    console.warn(`[pdf-fonts] missing ${fromDir}, skipped`);
    return 0;
  }
  fs.mkdirSync(toDir, { recursive: true });
  let n = 0;
  for (const name of fs.readdirSync(fromDir)) {
    const from = path.join(fromDir, name);
    const to = path.join(toDir, name);
    if (fs.statSync(from).isDirectory()) {
      n += copyDir(from, to);
    } else {
      fs.copyFileSync(from, to);
      n += 1;
    }
  }
  return n;
}

const fontCount = copyDir(
  path.join(root, 'node_modules', 'pdfjs-dist', 'standard_fonts'),
  path.join(outDir, 'standard_fonts')
);
const cmapCount = copyDir(
  path.join(root, 'node_modules', 'pdfjs-dist', 'cmaps'),
  path.join(outDir, 'cmaps')
);
console.log(`[pdf-fonts] standard_fonts ${fontCount} files, cmaps ${cmapCount} files`);
for (const f of files) {
  const from = path.join(srcDir, f);
  const to = path.join(outDir, f);
  if (!fs.existsSync(from)) {
    console.warn(`[pdf-worker] missing ${from}, skipped`);
    continue;
  }
  const body = fs.readFileSync(from, 'utf8');
  fs.writeFileSync(to, POLYFILL + body);
  const size = (fs.statSync(to).size / 1024 / 1024).toFixed(2);
  console.log(`[pdf-worker] ${f} -> public/ (${size} MB, polyfilled)`);
}
