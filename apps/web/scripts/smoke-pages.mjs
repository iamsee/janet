#!/usr/bin/env node
/**
 * 部署后冒烟：用 CDP 打开关键页面，任何未捕获异常 / React "Application error" 都算失败。
 *
 * 为什么需要：JanetPlayer.tsx 顶部有 `// @ts-nocheck`，tsc 不会报「未定义变量」，
 * 2026-12-01 就因为一次误删把 watch 页打挂（ReferenceError）而构建仍然成功。
 *
 * 用法：node scripts/smoke-pages.mjs [chromePort]
 *   默认端口从环境变量 CDP_PORT 读，或用 9222。
 */
// 用 Node 22+ 内置 WebSocket，避免依赖 ws

const PORT = process.argv[2] || process.env.CDP_PORT || '9222';
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = process.env.JANET_BASE || 'http://localhost:3000';
const PAGES = [
  ['home', ORIGIN + '/'],
  ['watch', ORIGIN + '/watch/' + (process.env.JANET_MEDIA || '')],
  ['wordbook', ORIGIN + '/wordbook'],
];

const list = await (await fetch(`${BASE}/json`)).json();
const page = list.find((t) => t.type === 'page') || list[0];
if (!page) {
  console.error('no page target');
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
let errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push((m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '').split('\n')[0].slice(0, 160));
  }
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const i = ++id;
    pending.set(i, resolve);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Page.enable');
await send('Runtime.enable');

let failed = 0;
for (const [name, url] of PAGES) {
  errors = [];
  await send('Page.navigate', { url: `${url}?smoke=${Date.now()}` });
  for (let i = 0; i < 400; i += 1) {
    if ((await evaluate('document.readyState')) === 'complete') break;
    await sleep(100);
  }
  await sleep(6000);
  const body = await evaluate('document.body.innerText.slice(0, 120)');
  const appError = /Application error|client-side exception/i.test(String(body || ''));
  const ok = errors.length === 0 && !appError;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${errors.length ? ' :: ' + errors.slice(0, 2).join(' | ') : ''}`);
}

ws.close();
process.exit(failed === 0 ? 0 : 2);
