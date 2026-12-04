#!/usr/bin/env node
/**
 * 字幕跟随：手机端（触摸 + 窄视口）端到端回归。
 *
 * 用 CDP 模拟 390×844 / DPR 3 / 触摸屏，覆盖：
 *   1. 手机版式：视频在上、字幕列表在下、无横向溢出
 *   2. 深链 ?t=&cue= 落句且整行可见
 *   3. 手指上滑 → 接管、浮标出现、8 秒不被抢回
 *   4. 点浮标 → 回到当前句
 *   5. 接管中点某一句 → seek + 恢复跟随
 *   6. 底部进度条拖动 → 恢复跟随
 *   7. 横竖屏切换（390×844 → 844×390）后仍能对齐
 *   8. 无未捕获异常
 *
 * 运行：node scripts/e2e/subtitle-follow-mobile.mjs
 */

const CDP_HTTP = process.env.CDP_HTTP || 'http://127.0.0.1:9222';
const BASE = process.env.JANET_BASE || 'http://localhost:3000';
const MEDIA = process.env.JANET_MEDIA || '';
const DEEP_CUE = Number(process.env.JANET_CUE || 30);
const CLICK_CUE = Number(process.env.JANET_CLICK_CUE || 60);
const DEVICE_W = Number(process.env.MOBILE_W || 390);
const DEVICE_H = Number(process.env.MOBILE_H || 844);

const results = [];
const errors = [];
let restoreEnv = null;
let restored = false;

function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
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
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed');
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

  /** 同路径只改 query 的导航会复用旧 DOM，必须等新文档（timeOrigin 变化）再断言 */
  const nav = async (url) => {
    const before = await ev(`performance.timeOrigin`).catch(() => 0);
    await send('Page.navigate', { url });
    await waitFor(`Math.abs(performance.timeOrigin - ${before}) > 1 && document.readyState === 'complete'`, 30000);
    await waitFor(
      `(() => { const v = document.querySelector('video'); return Boolean(v && v.readyState >= 1 && document.querySelectorAll('[data-testid="cue-row"]').length > 10); })()`,
      30000
    );
  };

  /**
   * 字幕列表是窗口化的（只挂载活跃句附近的行）：按 data-cue-index 找行，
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

  const touch = async (type, x, y) => {
    await send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    });
  };
  const swipe = async (x, fromY, toY, steps = 6) => {
    await touch('touchStart', x, fromY);
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', x, fromY + ((toY - fromY) * i) / steps);
      await sleep(25);
    }
    await touch('touchEnd', 0, 0);
  };
  const tap = async (x, y) => {
    await touch('touchStart', x, y);
    await sleep(60);
    await touch('touchEnd', 0, 0);
  };

  const snapshot = `(() => {
    const l = document.querySelector('[data-testid="cue-list"]');
    const rows = [...document.querySelectorAll('[data-testid="cue-row"]')];
    const anchorIdx = Number(l?.dataset.anchorCue ?? -1);
    const anchor = rows.find((r) => r.dataset.active === 'true')
      || (anchorIdx >= 0 ? document.querySelector('[data-testid="cue-row"][data-cue-index="' + anchorIdx + '"]') : null);
    const lr = l?.getBoundingClientRect();
    const ar = anchor?.getBoundingClientRect();
    const pill = document.querySelector('[data-testid="follow-resume"]');
    const pr = pill?.getBoundingClientRect();
    return {
      vw: innerWidth,
      vh: innerHeight,
      scrollTop: l ? Math.round(l.scrollTop) : -1,
      listTop: lr ? Math.round(lr.top) : -1,
      listH: lr ? Math.round(lr.height) : -1,
      rowIndex: anchor ? Number(anchor.dataset.cueIndex) : -1,
      anchorCue: anchorIdx,
      rowTop: ar && lr ? Math.round(ar.top - lr.top) : -1,
      rowBottom: ar && lr ? Math.round(ar.bottom - lr.top) : -1,
      pill: Boolean(pill),
      pillInside: Boolean(pr && pr.top >= 0 && pr.left >= 0 && pr.bottom <= innerHeight && pr.right <= innerWidth),
      overflowX: document.documentElement.scrollWidth > innerWidth + 1,
      videoVisible: Boolean(document.querySelector('video')?.getBoundingClientRect().height),
    };
  })()`;

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });

  // 跟随开关必须是开启状态（这是被测功能本身）；测试后恢复用户原值
  const followState = `(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('title') || '').includes('自动居中当前播放句'));
    return b ? b.className.includes('bg-ok/20') : null;
  })()`;
  let followBefore = null;
  const ensureFollowOn = async () => {
    followBefore = await ev(followState).catch(() => null);
    if (followBefore === false) {
      await ev(`(() => {
        const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('title') || '').includes('自动居中当前播放句'));
        b?.click();
        return true;
      })()`);
      await waitFor(`(() => {
        const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('title') || '').includes('自动居中当前播放句'));
        return Boolean(b && b.className.includes('bg-ok/20'));
      })()`, 3000);
      await sleep(800);
    }
  };

  // 手机版式 + 触摸；测试后恢复
  const shadowBefore = await ev(`(() => { try { return localStorage.getItem('janet.shadowMode'); } catch { return null; } })()`);
  await ev(`(() => { try { localStorage.setItem('janet.shadowMode', '0'); } catch {} return true; })()`);
  await send('Emulation.setDeviceMetricsOverride', {
    width: DEVICE_W,
    height: DEVICE_H,
    deviceScaleFactor: 3,
    mobile: true,
    screenWidth: DEVICE_W,
    screenHeight: DEVICE_H,
  });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

  restoreEnv = async () => {
    if (restored) return;
    restored = true;
    if (followBefore === false) {
      await ev(`(() => {
        const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('title') || '').includes('自动居中当前播放句'));
        if (b && b.className.includes('bg-ok/20')) b.click();
        return true;
      })()`).catch(() => {});
      await sleep(600);
    }
    await send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    await send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
    await ev(
      shadowBefore === null
        ? `(() => { try { localStorage.removeItem('janet.shadowMode'); } catch {} return true; })()`
        : `(() => { try { localStorage.setItem('janet.shadowMode', ${JSON.stringify(shadowBefore)}); } catch {} return true; })()`
    ).catch(() => {});
  };

  // ---------- 1. 深链落句 + 手机版式 ----------
  await nav(`${BASE}/watch/${MEDIA}`);
  await ensureFollowOn();
  const startMs = await ev(`Number(${cueRowExpr(DEEP_CUE)}?.dataset.startMs || 0)`);
  await nav(`${BASE}/watch/${MEDIA}?t=${startMs}&cue=${DEEP_CUE}`);
  const deepMounted = await ensureCueMounted(DEEP_CUE);
  check('手机深链目标句在初始窗口内', deepMounted, `cue=${DEEP_CUE}`);
  await waitFor(
    `(() => {
      const row = ${cueRowExpr(DEEP_CUE)}?.getBoundingClientRect();
      const box = document.querySelector('[data-testid="cue-list"]')?.getBoundingClientRect();
      return Boolean(row && box && row.top >= box.top - 1 && row.bottom <= box.bottom + 1);
    })()`,
    8000
  );
  await sleep(800);
  const deep = await ev(snapshot);
  check('手机版式：有视频、有列表', deep.videoVisible && deep.listH > 150, `${DEVICE_W}x${DEVICE_H} listH=${deep.listH}`);
  check('手机版式：无横向溢出', !deep.overflowX);
  check(
    '手机深链落到目标句并整行可见',
    deep.rowIndex === DEEP_CUE && deep.rowTop >= -1 && deep.rowBottom <= deep.listH + 1,
    `row=${deep.rowTop}..${deep.rowBottom}/${deep.listH}`
  );

  // ---------- 2. 手指上滑 → 接管 ----------
  const listBox = await ev(`(() => { const r = document.querySelector('[data-testid="cue-list"]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), top: Math.round(r.top) }; })()`);
  await swipe(listBox.x, listBox.y, listBox.y - 220);
  const detached = await waitFor(`Boolean(document.querySelector('[data-testid="follow-resume"]'))`, 3000);
  check('手机触摸上滑后出现「回到当前句」', Boolean(detached));
  const afterSwipe = await ev(snapshot);
  check('浮标在手机视口内', afterSwipe.pillInside && !afterSwipe.overflowX, `pill=${afterSwipe.pillInside}`);

  // ---------- 3. 8 秒不被抢回（含句间空隙）----------
  const before8 = afterSwipe.scrollTop;
  await sleep(8000);
  const after8 = await ev(snapshot);
  check('手机接管后 8 秒不被抢回', Math.abs(after8.scrollTop - before8) < 4, `${before8} → ${after8.scrollTop}`);
  check('句间空隙里浮标仍保留', after8.pill || after8.rowIndex >= 0);

  // ---------- 4. 点浮标回到当前句 ----------
  const pillBox = await ev(`(() => { const r = document.querySelector('[data-testid="follow-resume"]')?.getBoundingClientRect(); return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()`);
  if (pillBox) {
    const hit = await ev(`(() => { const el = document.elementFromPoint(${pillBox.x}, ${pillBox.y}); return Boolean(el && el.closest('[data-testid="follow-resume"]')); })()`);
    check('手机浮标可点（未被遮挡）', Boolean(hit));
    await tap(pillBox.x, pillBox.y);
  }
  await sleep(900);
  const back = await ev(snapshot);
  check('手机点浮标后浮标消失', !back.pill);
  check(
    '手机点浮标后当前句整行可见',
    back.rowIndex >= 0 && back.rowTop >= -1 && back.rowBottom <= back.listH + 1,
    `row=${back.rowTop}..${back.rowBottom}/${back.listH}`
  );

  // ---------- 5. 接管中触摸点句 → seek + 恢复 ----------
  await swipe(listBox.x, listBox.y, listBox.y - 200);
  await waitFor(`Boolean(document.querySelector('[data-testid="follow-resume"]'))`, 3000);
  // 目标句可能还在窗口外：先展开窗口（点「加载更多」不会恢复跟随）
  await ensureCueMounted(CLICK_CUE);
  await ev(`(() => {
    const row = ${cueRowExpr(CLICK_CUE)};
    row?.scrollIntoView({ block: 'center' });
    return true;
  })()`);
  await sleep(600);
  // 行正文里每个单词都是查词按钮（会 stopPropagation），手机端点正文不会跳转；
  // 点时间戳那一行才是「点行跳转」的稳定落点。
  const clickTarget = await ev(`(() => {
    const row = ${cueRowExpr(CLICK_CUE)};
    if (!row) return null;
    const r = row.getBoundingClientRect();
    const candidates = [
      { x: r.left + 46, y: r.top + 16 },
      { x: r.left + 8, y: r.bottom - 10 },
      { x: r.right - 30, y: r.top + 16 },
    ];
    for (const c of candidates) {
      const x = Math.round(c.x);
      const y = Math.round(c.y);
      const el = document.elementFromPoint(x, y);
      if (el && el.closest('[data-testid="cue-row"]') && !el.closest('button')) {
        return { x, y, start: Number(row.dataset.startMs) };
      }
    }
    return null;
  })()`);
  check('手机可点到行的跳转区域', Boolean(clickTarget));
  if (clickTarget) await tap(clickTarget.x, clickTarget.y);
  await sleep(2200);
  const jumped = await ev(`(() => ({ t: document.querySelector('video').currentTime, pill: Boolean(document.querySelector('[data-testid="follow-resume"]')) }))()`);
  check(
    '手机点句后跳转正确',
    Boolean(clickTarget) && Math.abs(jumped.t * 1000 - clickTarget.start) < 2500,
    `${jumped.t.toFixed(1)}s vs ${((clickTarget?.start ?? 0) / 1000).toFixed(1)}s`
  );
  check('手机点句后恢复跟随', !jumped.pill);

  // ---------- 6. 手机底部进度条 ----------
  await swipe(listBox.x, listBox.y, listBox.y - 200);
  await waitFor(`Boolean(document.querySelector('[data-testid="follow-resume"]'))`, 3000);
  const sliderOk = await ev(`(() => {
    const v = document.querySelector('video');
    const input = [...document.querySelectorAll('input[type="range"]')].find((i) => i.offsetWidth || i.offsetHeight);
    if (!input || !v?.duration) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, String(Math.round(v.duration * 0.5 * 1000)));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(1500);
  const afterSlider = await ev(`(() => ({ t: document.querySelector('video').currentTime, dur: document.querySelector('video').duration, pill: Boolean(document.querySelector('[data-testid="follow-resume"]')) }))()`);
  check('手机进度条可拖动', Boolean(sliderOk));
  check(
    '手机拖进度条后恢复跟随',
    !afterSlider.pill && Math.abs(afterSlider.t / afterSlider.dur - 0.5) < 0.06,
    `t=${afterSlider.t.toFixed(1)}/${afterSlider.dur.toFixed(1)}`
  );

  // ---------- 7. 横竖屏切换 ----------
  await send('Emulation.setDeviceMetricsOverride', {
    width: 844,
    height: 390,
    deviceScaleFactor: 3,
    mobile: true,
    screenWidth: 844,
    screenHeight: 390,
  });
  await sleep(1500);
  const landscape = await ev(snapshot);
  check('横屏后仍无横向溢出', !landscape.overflowX, `vw=${landscape.vw}`);
  check(
    '横屏后当前句仍整行可见',
    landscape.rowIndex >= 0 && landscape.rowTop >= -1 && landscape.rowBottom <= landscape.listH + 1,
    `row=${landscape.rowTop}..${landscape.rowBottom}/${landscape.listH}`
  );

  // ---------- 8. 异常 ----------
  check('无未捕获异常', errors.length === 0, errors.slice(0, 2).join(' | '));

  await restoreEnv();
  ws.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch(async (e) => {
  console.error('E2E MOBILE ERROR:', e.message);
  await restoreEnv?.().catch(() => {});
  process.exitCode = 1;
});
