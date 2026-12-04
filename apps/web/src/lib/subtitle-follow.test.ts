import { describe, expect, it } from 'vitest';
import {
  computeFollowScroll,
  findCueIndexAt,
  initialFollowState,
  isFollowing,
  isRowComfortable,
  reduceFollow,
  resolveInitialTarget,
  shouldShowResumePill,
} from './subtitle-follow';

const cues = [
  { startMs: 0, endMs: 2000 },
  { startMs: 3000, endMs: 5000 },
  { startMs: 6000, endMs: 8000 },
  { startMs: 9000, endMs: 11000 },
];

describe('follow state machine', () => {
  it('跟随中滚轮/触摸/选中文字 → 接管，不再自动滚', () => {
    const s = reduceFollow(initialFollowState(true), { type: 'user-intent' });
    expect(s).toEqual({ enabled: true, detached: true });
    expect(isFollowing(s)).toBe(false);
    expect(shouldShowResumePill(s, true)).toBe(true);
  });

  it('重复的 user-intent 是幂等的', () => {
    let s = reduceFollow(initialFollowState(true), { type: 'user-intent' });
    s = reduceFollow(s, { type: 'user-intent' });
    expect(s.detached).toBe(true);
  });

  it('接管后从不定时自动恢复：只有显式 seek / 回到当前句 / 自己滚回去才恢复', () => {
    let s = reduceFollow(initialFollowState(true), { type: 'user-intent' });
    expect(s.detached).toBe(true);
    s = reduceFollow(s, { type: 'active-comfortable' });
    expect(s.detached).toBe(false);
  });

  it('seek（进度条、快捷键、点某句）→ 立刻恢复跟随', () => {
    let s = reduceFollow(initialFollowState(true), { type: 'user-intent' });
    s = reduceFollow(s, { type: 'seek' });
    expect(s).toEqual({ enabled: true, detached: false });
  });

  it('换集 → 重置为跟随', () => {
    let s = reduceFollow(initialFollowState(true), { type: 'user-intent' });
    s = reduceFollow(s, { type: 'media-change' });
    expect(s.detached).toBe(false);
  });

  it('关闭跟随后即使有 seek 也不会自动滚', () => {
    let s = reduceFollow(initialFollowState(true), { type: 'user-intent' });
    s = reduceFollow(s, { type: 'toggle', enabled: false });
    expect(s).toEqual({ enabled: false, detached: false });
    expect(isFollowing(s)).toBe(false);
    expect(shouldShowResumePill(s, true)).toBe(false);
  });

  it('重新打开跟随 → 立即跟住当前句', () => {
    let s = reduceFollow(initialFollowState(false), { type: 'user-intent' });
    s = reduceFollow(s, { type: 'toggle', enabled: true });
    expect(s).toEqual({ enabled: true, detached: false });
  });

  it('没有当前句时不显示浮标', () => {
    const s = reduceFollow(initialFollowState(true), { type: 'user-intent' });
    expect(shouldShowResumePill(s, false)).toBe(false);
  });
});

describe('scroll geometry', () => {
  const viewportHeight = 500;
  const base = { viewportHeight, scrollHeight: 10000, rowHeight: 60 };

  it('当前句在舒适带内 → 不动（避免每句都抖一下）', () => {
    expect(isRowComfortable({ ...base, rowTop: 2600, scrollTop: 2450 })).toBe(true);
    expect(computeFollowScroll({ ...base, rowTop: 2600, scrollTop: 2450 })).toBeNull();
  });

  it('当前句掉到下方带外 → 放到 42% 处', () => {
    const plan = computeFollowScroll({ ...base, rowTop: 9000, scrollTop: 1000 });
    expect(plan?.top).toBe(Math.round(9000 + 30 - 500 * 0.42));
    expect(plan?.behavior).toBe('auto'); // 远距离 → 瞬时
  });

  it('当前句跑到上方带外 → 同样回锚点', () => {
    const plan = computeFollowScroll({ ...base, rowTop: 1200, scrollTop: 4000 });
    expect(plan?.top).toBe(Math.round(1200 + 30 - 500 * 0.42));
  });

  it('短距离滚动用平滑，长距离用瞬时（不飞屏）', () => {
    const near = computeFollowScroll({ ...base, rowTop: 900, scrollTop: 800 });
    expect(near?.behavior).toBe('smooth');
    const far = computeFollowScroll({ ...base, rowTop: 5000, scrollTop: 800 });
    expect(far?.behavior).toBe('auto');
  });

  it('刚 seek 后首次定位必须瞬时', () => {
    const plan = computeFollowScroll({ ...base, rowTop: 780, scrollTop: 700, justSought: true });
    expect(plan?.behavior).toBe('auto');
  });

  it('prefers-reduced-motion → 一律瞬时', () => {
    const plan = computeFollowScroll({ ...base, rowTop: 900, scrollTop: 800, reducedMotion: true });
    expect(plan?.behavior).toBe('auto');
  });

  it('目标值夹在 [0, scrollHeight - viewport]', () => {
    expect(computeFollowScroll({ ...base, rowTop: 0, scrollTop: 400 })?.top).toBe(0);
    expect(
      computeFollowScroll({ ...base, scrollHeight: 1000, rowTop: 990, scrollTop: 100 })?.top
    ).toBe(500);
  });

  it('句行较高时：夹进舒适带，保证滚完就真的「在带内」', () => {
    const m = { ...base, viewportHeight: 200, rowTop: 5000, rowHeight: 70, scrollTop: 4950 };
    const plan = computeFollowScroll(m);
    expect(plan).not.toBeNull();
    expect(isRowComfortable({ ...m, scrollTop: plan!.top })).toBe(true);
    expect(plan!.top).toBe(4948); // rowTop - 26% * 200
  });

  it('矮视口 + 高句行：优先保证整行可见（不硬贴 42%）', () => {
    const m = { ...base, viewportHeight: 196, rowTop: 5000, rowHeight: 172, scrollTop: 4900 };
    const plan = computeFollowScroll(m);
    expect(plan).not.toBeNull();
    expect(plan!.top).toBe(4996); // rowTop - 4
    const after = { ...m, scrollTop: plan!.top };
    expect(after.rowTop - after.scrollTop).toBe(4);
    expect(after.rowTop - after.scrollTop + after.rowHeight).toBe(176);
  });

  it('亚像素取整不让状态在边界抖动', () => {
    const m = { ...base, viewportHeight: 200, rowTop: 5000, rowHeight: 70, scrollTop: 4948.6 };
    expect(isRowComfortable(m)).toBe(true);
  });

  it('视口高度为 0（面板收起）时不滚动', () => {
    expect(computeFollowScroll({ ...base, viewportHeight: 0, rowTop: 100, scrollTop: 0 })).toBeNull();
  });
});

describe('findCueIndexAt', () => {
  it('命中句内', () => {
    expect(findCueIndexAt(cues, 3500)).toBe(1);
  });
  it('落在两句空隙 → 下一句', () => {
    expect(findCueIndexAt(cues, 5000 + 200)).toBe(2);
  });
  it('末尾之后 → 最后一句', () => {
    expect(findCueIndexAt(cues, 999999)).toBe(3);
  });
  it('开头之前 → 第一句', () => {
    expect(findCueIndexAt(cues, -100)).toBe(0);
  });
  it('没有字幕 → -1', () => {
    expect(findCueIndexAt([], 1000)).toBe(-1);
  });
});

describe('resolveInitialTarget：从收藏句/深链进入', () => {
  const durationMs = 600_000;

  it('cue 与 t 一致 → 用 cue（避免浮点误差）', () => {
    const r = resolveInitialTarget({
      cues,
      cueIndex: 2,
      subtitleTimeMs: 6000,
      subtitleOffsetMs: 0,
      durationMs,
    });
    expect(r).toEqual({ videoTimeMs: 6000, cueIndex: 2, source: 'cue' });
  });

  it('字幕重建后 cue 下标过期 → 以 t 为准，不落到错误句', () => {
    const r = resolveInitialTarget({
      cues,
      cueIndex: 0, // 旧下标指向 0s
      subtitleTimeMs: 9500, // 实际收藏的是 9.5s
      subtitleOffsetMs: 0,
      durationMs,
    });
    expect(r.source).toBe('subtitle-time');
    expect(r.videoTimeMs).toBe(9500);
    expect(r.cueIndex).toBe(3);
  });

  it('cue 越界但 t 有效 → 用 t', () => {
    const r = resolveInitialTarget({
      cues,
      cueIndex: 99,
      subtitleTimeMs: 3500,
      subtitleOffsetMs: 0,
      durationMs,
    });
    expect(r).toMatchObject({ source: 'subtitle-time', cueIndex: 1, videoTimeMs: 3500 });
  });

  it('只有 t → t 属于字幕时间轴，要加字幕偏移', () => {
    const r = resolveInitialTarget({
      cues,
      cueIndex: null,
      subtitleTimeMs: 6000,
      subtitleOffsetMs: 500,
      durationMs,
    });
    expect(r.videoTimeMs).toBe(6500);
    expect(r.cueIndex).toBe(2);
  });

  it('cue 也要加字幕偏移', () => {
    const r = resolveInitialTarget({
      cues,
      cueIndex: 1,
      subtitleTimeMs: 3000,
      subtitleOffsetMs: -250,
      durationMs,
    });
    expect(r.videoTimeMs).toBe(2750);
  });

  it('断点续播是视频时间，不再加偏移', () => {
    const r = resolveInitialTarget({
      cues,
      cueIndex: null,
      subtitleTimeMs: null,
      savedVideoTimeMs: 120_000,
      subtitleOffsetMs: 800,
      durationMs,
    });
    expect(r).toMatchObject({ source: 'saved', videoTimeMs: 120_000 });
  });

  it('断点太靠近结尾 → 从头开始', () => {
    const r = resolveInitialTarget({
      cues,
      cueIndex: null,
      savedVideoTimeMs: 599_000,
      subtitleOffsetMs: 0,
      durationMs,
    });
    expect(r.source).toBe('start');
    expect(r.videoTimeMs).toBe(0);
  });

  it('超出时长会被夹住', () => {
    const r = resolveInitialTarget({
      cues,
      cueIndex: null,
      subtitleTimeMs: 999_999,
      subtitleOffsetMs: 0,
      durationMs,
    });
    expect(r.videoTimeMs).toBe(durationMs);
  });

  it('没有字幕也没有参数 → 从头', () => {
    const r = resolveInitialTarget({
      cues: [],
      cueIndex: null,
      subtitleTimeMs: null,
      savedVideoTimeMs: null,
      subtitleOffsetMs: 0,
      durationMs,
    });
    expect(r).toEqual({ videoTimeMs: 0, cueIndex: null, source: 'start' });
  });
});
