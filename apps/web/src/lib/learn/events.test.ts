import { describe, expect, it } from 'vitest';
import { SESSION_GAP_LIMIT_MS, foldEvents, type EventRow } from './events';

const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);

function heartbeat(offsetMs: number, overrides: Partial<EventRow> = {}): EventRow {
  return {
    kind: 'heartbeat',
    at: new Date(t0 + offsetMs),
    pos_ms: offsetMs,
    dur_ms: 600_000,
    rate: 1,
    shadow: false,
    state: 'playing',
    payload: null,
    ...overrides,
  };
}

describe('90 秒空档切会话', () => {
  it('恰好 90 秒的空档仍计入（边界包含）', () => {
    const folded = foldEvents([heartbeat(0), heartbeat(SESSION_GAP_LIMIT_MS)]);
    // 单次心跳最多折 30 秒
    expect(folded.listeningMs).toBe(30_000);
  });

  it('超过 90 秒的空档不计入任何时间桶', () => {
    const folded = foldEvents([heartbeat(0), heartbeat(SESSION_GAP_LIMIT_MS + 1)]);
    expect(folded.listeningMs).toBe(0);
    expect(folded.effectiveMs).toBe(0);
  });

  it('正常 20 秒心跳按实际间隔累计', () => {
    const folded = foldEvents([heartbeat(0), heartbeat(20_000), heartbeat(40_000)]);
    expect(folded.listeningMs).toBe(40_000);
    expect(folded.effectiveMs).toBe(40_000);
  });

  it('单次心跳超过 30 秒只折 30 秒（防止挂机刷时长）', () => {
    const folded = foldEvents([heartbeat(0), heartbeat(60_000)]);
    expect(folded.listeningMs).toBe(30_000);
  });
});

describe('时间桶与权重', () => {
  it('跟读按 1.2 权重、后台按 0.4 权重折算有效时长', () => {
    const folded = foldEvents([
      heartbeat(0, { shadow: true }),
      heartbeat(10_000, { shadow: true }),
      heartbeat(20_000, { shadow: true }),
      heartbeat(30_000, { state: 'hidden' }),
      heartbeat(40_000, { state: 'hidden' }),
    ]);
    // 跟读 3 段（0→10→20→30），后台 1 段（30→40）
    expect(folded.shadowMs).toBe(30_000);
    expect(folded.hiddenMs).toBe(10_000);
    expect(folded.effectiveMs).toBe(Math.round(30_000 * 1.2 + 10_000 * 0.4));
  });

  it('暂停态必须有 15 秒内的查词/笔记/复读才算精读', () => {
    const idle = foldEvents([
      heartbeat(0, { state: 'paused' }),
      heartbeat(10_000, { state: 'paused' }),
    ]);
    expect(idle.readingMs).toBe(0);

    const interacted = foldEvents([
      { ...heartbeat(0, { state: 'paused' }), kind: 'lookup' },
      heartbeat(10_000, { state: 'paused' }),
    ]);
    expect(interacted.readingMs).toBe(10_000);
    expect(interacted.lookups).toBe(1);
  });

  it('拖动超过 120 秒不算内容推进，但仍算收听', () => {
    const folded = foldEvents([
      heartbeat(0, { pos_ms: 0 }),
      heartbeat(20_000, { pos_ms: 300_000 }),
    ]);
    expect(folded.listeningMs).toBe(20_000);
    expect(folded.contentMs).toBe(0);
    expect(folded.watchedMs).toBe(0);
    expect(folded.maxPosMs).toBe(300_000);
  });

  it('watchedMs 不超过时长，复用同一时间轴的多段进度取并集前的上限', () => {
    const folded = foldEvents([
      heartbeat(0, { pos_ms: 0, dur_ms: 15_000 }),
      heartbeat(10_000, { pos_ms: 10_000, dur_ms: 15_000 }),
      heartbeat(20_000, { pos_ms: 20_000, dur_ms: 15_000 }),
    ]);
    expect(folded.watchedMs).toBe(15_000);
  });
});
