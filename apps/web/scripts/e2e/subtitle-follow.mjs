#!/usr/bin/env node
/**
 * 字幕跟随交互的端到端回归（真实浏览器，通过 CDP 驱动）。
 *
 * 依赖一个已开着的 Chromium：默认 http://browser-session:9222
 * 用法：
 *   node scripts/e2e/subtitle-follow.mjs
 *   JANET_BASE=http://localhost:3000 JANET_MEDIA=<id> node scripts/e2e/subtitle-follow.mjs
 *
 * 覆盖场景：
 *   1. 深链 ?t=&cue= 精确落句（不落到别的句子）
 *   2. 播放中滚轮上翻 → 接管、出现「回到当前句」，8 秒内不被抢回
 *   3. 点「回到当前句」→ 恢复跟随
 *   4. 接管中点某一句 → seek 并恢复跟随
 *   5. 选中文字 → 接管（避免选区被滚动带走）
 *   6. 接管中拖进度条 → 恢复跟随
 *   7. 全程无未捕获异常
 */

const CDP_HTTP = process.env.CDP_HTTP || 'http://127.0.0.1:9222';
const BASE = process.env.JANET_BASE || 'http://localhost:3000';
const MEDIA = process.env.JANET_MEDIA || '';
const DEEP_CUE = Number(process.env.JANET_CUE || 30);
const CLICK_CUE = Number(process.env.JANET_CLICK_CUE || 60);

const results = [];
const errors = [];
let restoreShadow = null;
let restored = false;

function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  const tag = ok ? 'PASS' : 'FAIL';
  console.log(`${tag}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
  const page = list.find((p) => p.type === 'page') || list[0];
  if (!page) throw new Error('没有可用的浏览器页面');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (raw) => {
    const msg = JSON.parse(raw.data.toString());
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params?.exceptionDetails?.exception?.description || 'unknown exception');
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const mid = ++id;
      pending.set(mid, resolve);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.result?.exceptionDetails) {
      throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed');
    }
    return r.result?.result?.value;
  };
  const waitFor = async (expression, timeout = 15000, interval = 250) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const v = await ev(expression).catch(() => null);
      if (v) return v;
      await sleep(interval);
    }
    return null;
  };

  /**
   * 字幕列表是窗口化的（只挂载活跃句附近的行），所以按 data-cue-index 找行，
   * 找不到就点「加载更多 / 加载前面」把窗口扩到目标句。
   */
  const cueRowExpr = (idx) =>
    `document.querySelector('[data-testid="cue-row"][data-cue-index="${idx}"]')`;
  const ensureCueMounted = async (idx, tries = 12) => {
    for (let i = 0; i < tries; i++) {
      const state = await ev(`(() => {
        if (document.querySelector('[data-testid="cue-row"][data-cue-index="${idx}"]')) return 'ok';
        const rows = [...document.querySelectorAll('[data-testid="cue-row"]')];
        const first = Number(rows[0]?.dataset.cueIndex ?? -1);
        const btn = ${idx} < first
          ? document.querySelector('[data-testid="cue-load-earlier"]')
          : document.querySelector('[data-testid="cue-load-more"]');
        if (!btn) return 'blocked';
        btn.click();
        return 'expand';
      })()`);
      if (state === 'ok') return true;
      if (state === 'blocked') return false;
      await sleep(150);
    }
    return false;
  };

  const goto = async (url) => {
    const before = await ev(`performance.timeOrigin`).catch(() => 0);
    await send('Page.navigate', { url });
    // 同路径换 query 时旧 DOM 还在，先等新文档（timeOrigin 变化）
    await waitFor(`Math.abs(performance.timeOrigin - ${before}) > 1`, 30000);
    const ok = await waitFor(
      `(() => { const v = document.querySelector('video'); return Boolean(v && v.readyState >= 1 && document.querySelectorAll('[data-testid="cue-row"]').length > 10); })()`,
      30000
    );
    if (!ok) throw new Error(`页面未就绪：${url}`);
    await sleep(1200);
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });

  // 跟随开关是用户真实偏好：测试会点它，结束后必须回到原值
  const followState = `(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('title') || '').includes('自动居中当前播放句'));
    return b ? b.className.includes('bg-ok/20') : null;
  })()`;
  let followBefore = null;

  // 跟读模式（shadowMode）会自动开启「逐句复读」，会把任何 seek 拉回句首；
  // 测试期间临时关掉，结束后恢复用户的原值。
  const shadowBefore = await ev(`(() => {
    try { return window.localStorage.getItem('janet.shadowMode'); } catch { return null; }
  })()`);
  await ev(`(() => { try { window.localStorage.setItem('janet.shadowMode', '0'); } catch {} return true; })()`);
  restoreShadow = async () => {
    if (restored) return;
    restored = true;
    await ev(
      shadowBefore === null
        ? `(() => { try { window.localStorage.removeItem('janet.shadowMode'); } catch {} return true; })()`
        : `(() => { try { window.localStorage.setItem('janet.shadowMode', ${JSON.stringify(shadowBefore)}); } catch {} return true; })()`
    ).catch(() => {});
  };

  // ---------- 1. 深链落句 ----------
  await goto(`${BASE}/watch/${MEDIA}`);
  followBefore = await ev(followState).catch(() => null);
  if (followBefore === false) {
    // 后续用例默认「跟随开启」；先打开，结束时再按原值恢复
    await ev(`(() => {
      const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('title') || '').includes('自动居中当前播放句'));
      b?.click();
      return true;
    })()`);
    await waitFor(`(() => {
      const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('title') || '').includes('自动居中当前播放句'));
      return Boolean(b && b.className.includes('bg-ok/20'));
    })()`, 3000);
    await sleep(700);
  }
  await ensureCueMounted(DEEP_CUE);
  const startMs = await ev(
    `Number(${cueRowExpr(DEEP_CUE)}?.dataset.startMs || 0)`
  );
  if (!startMs) throw new Error(`取不到第 ${DEEP_CUE} 句的开始时间`);

  await goto(`${BASE}/watch/${MEDIA}?t=${startMs}&cue=${DEEP_CUE}`);
  await sleep(1200);
  // 窗口化列表：深链目标句必须落在初始窗口内（窗口按 ?t= / ?cue= 锚定）
  const deepMounted = await ensureCueMounted(DEEP_CUE);
  check('深链目标句在初始窗口内', deepMounted, `cue=${DEEP_CUE}`);
  // 定位是否落到「第 DEEP_CUE 句」：不依赖 active（句间空隙时 active=-1），
  // 直接看该行是否被滚进视口，以及播放时间是否落在该句附近。
  await waitFor(`(() => {
    const row = ${cueRowExpr(DEEP_CUE)}?.getBoundingClientRect();
    const box = document.querySelector('[data-testid="cue-list"]')?.getBoundingClientRect();
    return Boolean(row && box && row.top >= box.top - 1 && row.bottom <= box.bottom + 1);
  })()`, 4000);
  const deep = await ev(`(() => {
    const v = document.querySelector('video');
    const row = ${cueRowExpr(DEEP_CUE)}?.getBoundingClientRect();
    const box = document.querySelector('[data-testid="cue-list"]')?.getBoundingClientRect();
    return {
      t: v?.currentTime,
      rowStart: Number(${cueRowExpr(DEEP_CUE)}?.dataset.startMs || -1),
      rowEnd: Number(${cueRowExpr(DEEP_CUE)}?.dataset.endMs || -1),
      visible: Boolean(row && box && row.top >= box.top - 1 && row.bottom <= box.bottom + 1),
      relTop: row && box ? Math.round(row.top - box.top) : -1,
      relBottom: row && box ? Math.round(row.bottom - box.top) : -1,
      viewport: box?.height ?? -1,
    };
  })()`);
  check(
    '深链 ?t=&cue= 落到目标句',
    Math.abs(deep.rowStart - startMs) < 500 &&
      deep.t * 1000 >= deep.rowStart - 1000 &&
      deep.t * 1000 <= deep.rowEnd + 3000,
    `t=${Number(deep.t).toFixed(1)}s rowStart=${(deep.rowStart / 1000).toFixed(1)}s`
  );
  check('深链目标句亮在视野内', deep.visible, `row=${deep.relTop}..${deep.relBottom}/${deep.viewport}`);

  // ---------- 2. 滚轮上翻 → 接管，且不被定时抢回 ----------
  const wheelUp = `(() => {
    const list = document.querySelector('[data-testid="cue-list"]');
    list.scrollTop -= 400;
    list.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true, cancelable: true }));
    return list.scrollTop;
  })()`;
  await ev(wheelUp);
  const pill = await waitFor(`Boolean(document.querySelector('[data-testid="follow-resume"]'))`, 3000);
  check('用户滚动后出现「回到当前句」', Boolean(pill));

  const before = await ev(`document.querySelector('[data-testid="cue-list"]').scrollTop`);
  await sleep(8000); // 旧实现会在 6 秒时强行拉回
  const after = await ev(`(() => ({
    top: document.querySelector('[data-testid="cue-list"]').scrollTop,
    pill: Boolean(document.querySelector('[data-testid="follow-resume"]')),
  }))()`);
  check('接管后 8 秒不被自动抢回', Math.abs(after.top - before) < 4, `${before} → ${after.top}`);
  check('「回到当前句」持续可见', after.pill);

  // ---------- 3. 自己滚回当前句 → 自动恢复跟随 ----------
  const backToActive = `(() => {
    const rows = [...document.querySelectorAll('[data-testid="cue-row"]')];
    const active = rows.find((r) => r.dataset.active === 'true');
    const list = document.querySelector('[data-testid="cue-list"]');
    if (!active) return false;
    const row = active.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    const delta = row.top + row.height / 2 - (box.top + box.height / 2);
    list.scrollTop += delta;
    list.dispatchEvent(new WheelEvent('wheel', { deltaY: delta, bubbles: true, cancelable: true }));
    return true;
  })()`;
  await ev(backToActive);
  const reattached = await waitFor(
    `!document.querySelector('[data-testid="follow-resume"]')`,
    3000
  );
  check('用户自己滚回当前句后自动恢复跟随', Boolean(reattached));

  // ---------- 3b. 点「回到当前句」恢复跟随 ----------
  await ev(wheelUp);
  await waitFor(`Boolean(document.querySelector('[data-testid="follow-resume"]'))`, 3000);
  await ev(`document.querySelector('[data-testid="follow-resume"]')?.click()`);
  await sleep(900);
  const back = await ev(`(() => {
    const rows = [...document.querySelectorAll('[data-testid="cue-row"]')];
    const active = rows.find((r) => r.dataset.active === 'true');
    const list = document.querySelector('[data-testid="cue-list"]');
    const row = active?.getBoundingClientRect();
    const box = list?.getBoundingClientRect();
    return {
      pill: Boolean(document.querySelector('[data-testid="follow-resume"]')),
      visible: Boolean(row && box && row.top >= box.top && row.bottom <= box.bottom),
    };
  })()`);
  check('点「回到当前句」后浮标消失', !back.pill);
  check('点「回到当前句」后当前句在视野内', back.visible);

  // ---------- 3c. 关闭 / 重新开启跟随 ----------
  const toggleFollow = `(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('title') || '').includes('自动居中当前播放句'));
    btn?.click();
    return Boolean(btn);
  })()`;
  await ev(toggleFollow);
  await waitFor(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('title') || '').includes('自动居中当前播放句'));
    return Boolean(b && !b.className.includes('bg-ok/20'));
  })()`, 3000);
  await ev(wheelUp);
  await sleep(600);
  check(
    '关闭跟随后滚动不再出现浮标',
    !(await ev(`Boolean(document.querySelector('[data-testid="follow-resume"]'))`))
  );
  await ev(toggleFollow);
  await waitFor(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('title') || '').includes('自动居中当前播放句'));
    return Boolean(b && b.className.includes('bg-ok/20'));
  })()`, 3000);
  await sleep(900);
  const reenabled = await ev(`(() => {
    const rows = [...document.querySelectorAll('[data-testid="cue-row"]')];
    const active = rows.find((r) => r.dataset.active === 'true');
    const list = document.querySelector('[data-testid="cue-list"]');
    const row = active?.getBoundingClientRect();
    const box = list?.getBoundingClientRect();
    return {
      pill: Boolean(document.querySelector('[data-testid="follow-resume"]')),
      visible: Boolean(row && box && row.top >= box.top && row.bottom <= box.bottom),
    };
  })()`);
  check('重新开启跟随后定位当前句', !reenabled.pill && reenabled.visible);

  // ---------- 4. 接管中点某一句 → seek + 恢复跟随 ----------
  await ev(wheelUp);
  await waitFor(`Boolean(document.querySelector('[data-testid="follow-resume"]'))`, 3000);
  // 目标句可能还在窗口外：先展开窗口（点「加载更多」不会恢复跟随）
  await ensureCueMounted(CLICK_CUE);
  const clickedStart = await ev(`(() => {
    const row = ${cueRowExpr(CLICK_CUE)};
    row.click();
    return Number(row.dataset.startMs);
  })()`);
  await sleep(2200);
  const jumped = await ev(`(() => ({
    t: document.querySelector('video').currentTime,
    pill: Boolean(document.querySelector('[data-testid="follow-resume"]')),
  }))()`);
  check(
    `点第 ${CLICK_CUE} 句后跳转正确`,
    Math.abs(jumped.t * 1000 - clickedStart) < 2500,
    `${jumped.t.toFixed(1)}s vs ${(clickedStart / 1000).toFixed(1)}s`
  );
  check('点句后恢复跟随', !jumped.pill);

  // ---------- 5. 选中文字 → 接管 ----------
  await ev(wheelUp);
  await waitFor(`Boolean(document.querySelector('[data-testid="follow-resume"]'))`, 3000);
  await ev(`(() => {
    const row = [...document.querySelectorAll('[data-testid="cue-row"]')].find((r) => r.dataset.active === 'true')
      || document.querySelector('[data-testid="cue-row"]');
    const sel = window.getSelection();
    sel.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(row);
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return true;
  })()`);
  const selectPill = await waitFor(`Boolean(document.querySelector('[data-testid="follow-resume"]'))`, 3000);
  check('选中文字后不自动滚动（浮标出现）', Boolean(selectPill));
  await ev(`window.getSelection()?.removeAllRanges()`);

  // ---------- 6. 拖进度条 → 恢复跟随 ----------
  await ev(`document.querySelector('[data-testid="follow-resume"]')?.click()`);
  await sleep(600);
  await ev(wheelUp);
  await waitFor(`Boolean(document.querySelector('[data-testid="follow-resume"]'))`, 3000);
  const seekOk = await ev(`(() => {
    const v = document.querySelector('video');
    const input = document.querySelector('input[type="range"]');
    if (!input) return false;
    const target = Math.max(1, (v.duration || 0) * 0.5);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, String(Math.round(target * 1000)));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(1500);
  const afterSeek = await ev(`(() => ({
    t: document.querySelector('video').currentTime,
    dur: document.querySelector('video').duration,
    pill: Boolean(document.querySelector('[data-testid="follow-resume"]')),
  }))()`);
  check('进度条拖动可用', Boolean(seekOk) && afterSeek.dur > 0);
  check(
    '拖进度条后恢复跟随',
    !afterSeek.pill && Math.abs(afterSeek.t / afterSeek.dur - 0.5) < 0.06,
    `t=${afterSeek.t.toFixed(1)}/${afterSeek.dur.toFixed(1)}`
  );

  // ---------- 7. 异常 ----------
  check('无未捕获异常', errors.length === 0, errors.slice(0, 2).join(' | '));

  // 恢复用户的跟随偏好（PUT 是异步的，等状态真正回到原值）
  if (followBefore !== null) {
    const current = await ev(followState).catch(() => null);
    if (current !== followBefore) {
      await ev(toggleFollow).catch(() => {});
      await waitFor(
        `(() => {
          const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('title') || '').includes('自动居中当前播放句'));
          return Boolean(b && b.className.includes('bg-ok/20') === ${followBefore});
        })()`,
        3000
      );
      await sleep(800);
    }
  }
  await restoreShadow?.();
  ws.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch(async (e) => {
  console.error('E2E ERROR:', e.message);
  await restoreShadow?.().catch(() => {});
  process.exitCode = 1;
});
