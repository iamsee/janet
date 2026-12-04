/**
 * 字幕列表「跟随播放」的纯逻辑：状态机 + 滚动几何 + 深链落点解析。
 *
 * 设计依据（见报告「字幕跟随交互规范」）：
 * - 三态：跟随 / 被用户接管（detached） / 关闭。滚动条、滚轮、触摸、键盘滚动、
 *   选中文字都算「接管」；我们自己的程序化滚动不算。
 * - 接管后**不再按定时器强行拉回**，只留一个「回到当前句」的浮标；用户点它、
 *   拖进度条、点某一句（=seek）才重新跟随；用户自己滚回当前句附近也会软恢复。
 * - 只在当前句离开「舒适带」时滚动，且把句子放在视口 42% 处，避免每句都动。
 * - 远距离跳转（>1.2 屏）与 seek 后首次定位一律瞬时，避免长距离平滑滚动「飞屏」。
 *
 * 这里不碰 DOM，所有尺寸由调用方量好后传入，便于用 vitest 覆盖各种交互组合。
 */

export type FollowState = {
  /** 用户在设置里是否开启「自动居中当前句」 */
  enabled: boolean;
  /** 用户是否已接管滚动（此时不自动滚，但仍算开启） */
  detached: boolean;
};

export type FollowEvent =
  | { type: 'toggle'; enabled: boolean }
  /** 滚轮 / 触摸 / 拖动滚动条 / 键盘滚动 / 选中文字 */
  | { type: 'user-intent' }
  /** 当前句重新进入舒适带（用户自己滚回来） */
  | { type: 'active-comfortable' }
  /** 任何显式跳转：进度条、快捷键、点某一句、上一句/下一句 */
  | { type: 'seek' }
  | { type: 'media-change' };

export const COMFORT_BAND_TOP = 0.26;
export const COMFORT_BAND_BOTTOM = 0.74;
/** 让当前句落在视口 42% 处：上方留一点上一句做语境，下方留更多待读内容 */
export const FOLLOW_ANCHOR = 0.42;
export const BIG_JUMP_SCREENS = 1.2;

export function initialFollowState(enabled: boolean): FollowState {
  return { enabled, detached: false };
}

export function reduceFollow(state: FollowState, event: FollowEvent): FollowState {
  switch (event.type) {
    case 'toggle':
      // 关掉时顺手清掉接管态：再打开时应该直接跟住当前句
      return { enabled: event.enabled, detached: false };
    case 'user-intent':
      if (!state.enabled || state.detached) return state;
      return { ...state, detached: true };
    case 'active-comfortable':
      if (!state.detached) return state;
      return { ...state, detached: false };
    case 'seek':
    case 'media-change':
      return state.detached ? { ...state, detached: false } : state;
    default:
      return state;
  }
}

export function isFollowing(state: FollowState): boolean {
  return state.enabled && !state.detached;
}

export function shouldShowResumePill(state: FollowState, hasActiveCue: boolean): boolean {
  return state.enabled && state.detached && hasActiveCue;
}

export type ScrollMetrics = {
  /** 当前句在滚动内容里的偏移（scrollTop 坐标系） */
  rowTop: number;
  rowHeight: number;
  scrollTop: number;
  viewportHeight: number;
  /** 可滚动总高度，用于夹取目标值 */
  scrollHeight?: number;
  reducedMotion?: boolean;
  /** 刚发生 seek：首次定位必须瞬时 */
  justSought?: boolean;
};

export type ScrollPlan = { top: number; behavior: 'auto' | 'smooth' };

export function isRowComfortable(m: ScrollMetrics): boolean {
  if (m.viewportHeight <= 0) return true;
  const slack = 1; // 亚像素取整容差，避免反复判定「不在带内」触发无意义滚动
  const relTop = m.rowTop - m.scrollTop;
  const relBottom = relTop + m.rowHeight;
  return (
    relTop >= m.viewportHeight * COMFORT_BAND_TOP - slack &&
    relBottom <= m.viewportHeight * COMFORT_BAND_BOTTOM + slack
  );
}

/**
 * 返回 null 表示「当前句已经在舒适带里，不要动」。
 * 否则给出目标 scrollTop 与滚动方式。
 */
export function computeFollowScroll(m: ScrollMetrics): ScrollPlan | null {
  if (m.viewportHeight <= 0) return null;
  if (isRowComfortable(m)) return null;

  // 理想位置：句子中心落在视口 42%；但句行较高/视口较矮时，42% 会让行顶滑出舒适带，
  // 所以再把目标夹进「整行都落在舒适带内」的 scrollTop 区间。
  const desired = m.rowTop + m.rowHeight / 2 - m.viewportHeight * FOLLOW_ANCHOR;
  const lower = m.rowTop + m.rowHeight - m.viewportHeight * COMFORT_BAND_BOTTOM;
  const upper = m.rowTop - m.viewportHeight * COMFORT_BAND_TOP;
  let anchored: number;
  if (lower <= upper) {
    // 整行能放进舒适带：夹进带内
    anchored = Math.min(Math.max(desired, lower), upper);
  } else {
    // 句行比舒适带还高（矮视口/长句）：退而求其次，保证整行尽量完整可见（上下留 4px）
    const fitLower = m.rowTop + m.rowHeight - (m.viewportHeight - 4);
    const fitUpper = m.rowTop - 4;
    anchored = fitLower <= fitUpper
      ? Math.min(Math.max(desired, fitLower), fitUpper)
      : desired;
  }
  const max = m.scrollHeight != null ? Math.max(0, m.scrollHeight - m.viewportHeight) : Number.POSITIVE_INFINITY;
  const top = Math.max(0, Math.min(max, Math.round(anchored)));

  const distance = Math.abs(top - m.scrollTop);
  const far = distance > m.viewportHeight * BIG_JUMP_SCREENS;
  const instant = Boolean(m.reducedMotion) || Boolean(m.justSought) || far;

  return { top, behavior: instant ? 'auto' : 'smooth' };
}

export type CueLike = { startMs: number; endMs: number };

export type InitialTargetInput = {
  cues: CueLike[];
  cueIndex?: number | null;
  /** URL 的 ?t=，属于字幕时间轴（不是视频时间） */
  subtitleTimeMs?: number | null;
  /** 断点续播位置，属于视频时间 */
  savedVideoTimeMs?: number | null;
  subtitleOffsetMs: number;
  durationMs: number;
  /** cue 下标与 ?t= 相差多少毫秒就认为下标过期（字幕重建过） */
  maxCueDriftMs?: number;
};

export type InitialTarget = {
  /** 视频时间（毫秒），可直接赋给 video.currentTime */
  videoTimeMs: number;
  cueIndex: number | null;
  source: 'cue' | 'subtitle-time' | 'saved' | 'start';
};

/** 找到包含 ms 的句子；落在两句空隙时返回下一句；超出末尾返回最后一句。 */
export function findCueIndexAt(cues: CueLike[], ms: number): number {
  if (cues.length === 0) return -1;
  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].startMs <= ms) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (candidate === -1) return 0;
  if (ms <= cues[candidate].endMs + 150) return candidate;
  return candidate + 1 < cues.length ? candidate + 1 : cues.length - 1;
}

function clampToDuration(ms: number, durationMs: number): number {
  if (!Number.isFinite(ms) || ms < 0) return 0;
  if (durationMs > 0) return Math.min(ms, durationMs);
  return ms;
}

/**
 * 解析进入播放页时的落点。
 *
 * 关键规则：`?cue=` 只是提示——字幕重建后下标可能错位，所以一旦它与 `?t=` 相差超过
 * maxCueDriftMs，就以 `?t=` 为准。`?t=` 与 `?cue=` 都在字幕时间轴上，需要加上
 * subtitleOffsetMs 才是视频时间；断点续播保存的是视频时间，不能再加偏移。
 */
export function resolveInitialTarget(input: InitialTargetInput): InitialTarget {
  const {
    cues,
    cueIndex,
    subtitleTimeMs,
    savedVideoTimeMs,
    subtitleOffsetMs,
    durationMs,
    maxCueDriftMs = 3000,
  } = input;

  const hasSubtitleTime = typeof subtitleTimeMs === 'number' && Number.isFinite(subtitleTimeMs) && subtitleTimeMs >= 0;
  const hasCue = typeof cueIndex === 'number' && Number.isInteger(cueIndex) && cueIndex >= 0 && cueIndex < cues.length;

  if (hasCue) {
    const cueStart = cues[cueIndex as number].startMs;
    const drift = hasSubtitleTime ? Math.abs(cueStart - (subtitleTimeMs as number)) : 0;
    if (!hasSubtitleTime || drift <= maxCueDriftMs) {
      return {
        videoTimeMs: clampToDuration(cueStart + subtitleOffsetMs, durationMs),
        cueIndex: cueIndex as number,
        source: 'cue',
      };
    }
  }

  if (hasSubtitleTime) {
    const t = subtitleTimeMs as number;
    const idx = findCueIndexAt(cues, t);
    return {
      videoTimeMs: clampToDuration(t + subtitleOffsetMs, durationMs),
      cueIndex: idx >= 0 ? idx : null,
      source: 'subtitle-time',
    };
  }

  if (typeof savedVideoTimeMs === 'number' && savedVideoTimeMs > 1000) {
    const endGuard = durationMs > 0 ? durationMs - 2000 : Number.POSITIVE_INFINITY;
    if (savedVideoTimeMs < endGuard) {
      return {
        videoTimeMs: clampToDuration(savedVideoTimeMs, durationMs),
        cueIndex: cues.length ? findCueIndexAt(cues, savedVideoTimeMs - subtitleOffsetMs) : null,
        source: 'saved',
      };
    }
  }

  return { videoTimeMs: 0, cueIndex: cues.length ? 0 : null, source: 'start' };
}
