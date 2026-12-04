'use client';

import { Check, Play, Repeat, Search, SlidersHorizontal, Square, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatMsClock, formatMsToTimestamp, type SubtitleCue } from '@/lib/subtitle';
import { useBackClose } from '@/lib/back-handler';

export interface ABRepeatConfig {
  startMs: number;
  endMs: number;
  label: string;
  maxLoops: number; // 0 = infinite
  pauseSec: number; // pause between loops
}

interface ABRepeatModalProps {
  open: boolean;
  cues: SubtitleCue[];
  durationMs: number;
  currentMs: number;
  subtitleOffsetMs: number;
  activeRange: ABRepeatConfig | null;
  onApply: (config: ABRepeatConfig) => void;
  onClear: () => void;
  onPreviewAtMs: (ms: number) => void;
  onClose: () => void;
}

export function ABRepeatModal({
  open,
  cues,
  durationMs,
  currentMs,
  subtitleOffsetMs,
  activeRange,
  onApply,
  onClear,
  onPreviewAtMs,
  onClose,
}: ABRepeatModalProps) {
  useBackClose(open, onClose);
  const hasCues = cues.length > 0;
  const [tab, setTab] = useState<'subtitle' | 'timeline'>(hasCues ? 'subtitle' : 'timeline');

  // Subtitle multi-select state (对齐 APK dialog_select_ab_repeat_subtitle：可勾选多句)
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const [subSearch, setSubSearch] = useState('');

  // Dual-thumb timeline seek state (dialog_ab_repeat_seek_select)
  const effectiveDuration = Math.max(10_000, durationMs || 60_000);
  const [startMs, setStartMs] = useState(0);
  const [endMs, setEndMs] = useState(Math.min(effectiveDuration, 15_000));
  const [maxLoops, setMaxLoops] = useState(0);
  const [pauseSec, setPauseSec] = useState(0);

  // 注意：这里曾经把 currentMs 放进依赖，导致播放进度每 ~250ms 跳动时
  // 整个弹窗被重置（切到「时间轴」立刻被弹回「按字幕」，已选 A/B 也被清空）。
  // 正确做法：只在打开/配置变化时用「当时」的播放位置初始化一次。
  const initSnapRef = useRef({ currentMs: 0, offsetMs: 0, durationMs: 0 });
  initSnapRef.current = {
    currentMs,
    offsetMs: subtitleOffsetMs,
    durationMs: Math.max(10_000, durationMs || 60_000),
  };

  useEffect(() => {
    if (!open) return;
    const snap = initSnapRef.current;
    if (activeRange) {
      setStartMs(activeRange.startMs);
      setEndMs(activeRange.endMs);
      setMaxLoops(activeRange.maxLoops);
      setPauseSec(activeRange.pauseSec);
    } else {
      const curEff = Math.max(0, Math.round(snap.currentMs - snap.offsetMs));
      const defaultStart = Math.min(curEff, Math.max(0, snap.durationMs - 5000));
      const defaultEnd = Math.min(snap.durationMs, defaultStart + 10_000);
      setStartMs(defaultStart);
      setEndMs(defaultEnd);
      setPicked(new Set());
    }
    setTab(hasCues ? 'subtitle' : 'timeline');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeRange, hasCues]);

  const filteredCues = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    if (!q) return cues;
    return cues.filter(
      (c) =>
        c.primaryText.toLowerCase().includes(q) ||
        c.secondaryText.toLowerCase().includes(q) ||
        String(c.index + 1) === q
    );
  }, [cues, subSearch]);

  /** 已选句子按时间排序，复读区间 = 最早一句的起点 → 最晚一句的终点 */
  const pickedCues = useMemo(
    () => cues.filter((c) => picked.has(c.index)).sort((a, b) => a.startMs - b.startMs),
    [cues, picked]
  );
  const rangeStart = pickedCues.length > 0 ? pickedCues[0].startMs : 0;
  const rangeEnd = pickedCues.length > 0 ? pickedCues[pickedCues.length - 1].endMs : 0;
  const firstPickedIdx = pickedCues.length > 0 ? pickedCues[0].index : -1;
  const lastPickedIdx = pickedCues.length > 0 ? pickedCues[pickedCues.length - 1].index : -1;

  if (!open) return null;

  const handleCueTap = (cue: SubtitleCue) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(cue.index)) next.delete(cue.index);
      else next.add(cue.index);
      return next;
    });
  };


  const handleApplySubtitles = () => {
    if (pickedCues.length === 0) return;
    const s = pickedCues[0].startMs;
    const e = pickedCues[pickedCues.length - 1].endMs;
    const label =
      pickedCues.length === 1
        ? `#${pickedCues[0].index + 1}`
        : `#${pickedCues[0].index + 1}~#${pickedCues[pickedCues.length - 1].index + 1}${
            pickedCues.length > 2 ? ` (${pickedCues.length}句)` : ''
          }`;
    onApply({ startMs: s, endMs: e, label, maxLoops, pauseSec });
    onClose();
  };

  const handleApplyTimeline = () => {
    const s = Math.max(0, Math.min(startMs, endMs - 500));
    const e = Math.max(s + 500, Math.min(effectiveDuration, endMs));
    onApply({
      startMs: s,
      endMs: e,
      label: `${formatMsClock(s)}-${formatMsClock(e)}`,
      maxLoops,
      pauseSec,
    });
    onClose();
  };

  const pctA = Math.min(100, Math.max(0, (startMs / effectiveDuration) * 100));
  const pctB = Math.min(100, Math.max(pctA, (endMs / effectiveDuration) * 100));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-[min(42rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-line-strong bg-panel text-ink shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Repeat className="h-4 w-4 text-accent-ink" />
            <h2 className="text-base font-bold text-ink">A-B 复读设置</h2>
            {activeRange && (
              <span className="rounded-full bg-accent/20 px-2 py-0.5 text-[11px] font-semibold text-accent-ink">
                当前：{activeRange.label}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {activeRange && (
              <button
                type="button"
                onClick={() => {
                  onClear();
                  onClose();
                }}
                className="flex items-center gap-1 rounded-lg bg-red-500/20 px-2.5 py-1 text-xs font-semibold text-red-500 hover:bg-red-500/35"
              >
                <Square className="h-3 w-3 fill-red-300" />
                <span>关闭 A-B</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-ink-2 hover:bg-ink/10 hover:text-ink"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Mode Switch Tabs (按字幕选段 vs 时间轴双滑块) */}
        <div className="flex items-center justify-between gap-2 border-b border-line bg-deep px-5 py-2.5">
          <div className="flex rounded-xl bg-ink/5 p-0.5 text-xs">
            <button
              type="button"
              disabled={!hasCues}
              onClick={() => setTab('subtitle')}
              className={`rounded-lg px-3 py-1.5 font-semibold transition disabled:opacity-40 ${
                tab === 'subtitle' ? 'bg-accent text-white' : 'text-ink-2 hover:text-ink'
              }`}
            >
              按字幕任选两句
            </button>
            <button
              type="button"
              onClick={() => setTab('timeline')}
              className={`flex items-center gap-1 rounded-lg px-3 py-1.5 font-semibold transition ${
                tab === 'timeline' ? 'bg-accent text-white' : 'text-ink-2 hover:text-ink'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>时间轴自由选段</span>
            </button>
          </div>

          {/* Loop count & pause options */}
          <div className="flex items-center gap-2 text-xs">
            <select
              value={maxLoops}
              onChange={(e) => setMaxLoops(Number(e.target.value))}
              className="rounded-lg border border-line-strong bg-panel px-2 py-1 text-xs text-ink"
              title="循环遍数"
            >
              <option value={0}>无限循环</option>
              <option value={2}>循环 2 遍</option>
              <option value={3}>循环 3 遍</option>
              <option value={5}>循环 5 遍</option>
              <option value={10}>循环 10 遍</option>
            </select>
            <select
              value={pauseSec}
              onChange={(e) => setPauseSec(Number(e.target.value))}
              className="rounded-lg border border-line-strong bg-panel px-2 py-1 text-xs text-ink"
              title="每遍间隔停顿"
            >
              <option value={0}>无停顿</option>
              <option value={1.5}>停顿 1.5s</option>
              <option value={3}>停顿 3s</option>
            </select>
          </div>
        </div>

        {/* Tab 1: APK dialog_select_ab_repeat_subtitle */}
        {tab === 'subtitle' && (
          <>
            {/* Top Status Banner matching APK tvDesUnselect / tvDesSelect1 / tvDesSelect2 */}
            <div className="border-b border-line bg-panel px-5 py-3 text-xs">
              {pickedCues.length === 0 ? (
                <div className="text-center font-medium text-accent-ink">
                  点击任意多句字幕加入复读范围（可连续选一段，也可多选后按最早/最晚句复读）
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-ok">
                      已选 {pickedCues.length} 句
                    </span>
                    <span className="font-mono text-[11px] text-accent-ink">
                      {formatMsClock(rangeStart)} → {formatMsClock(rangeEnd)}（{((rangeEnd - rangeStart) / 1000).toFixed(1)}s）
                    </span>
                  </div>
                  <div className="text-ok">
                    起 #{pickedCues[0].index + 1} ：{pickedCues[0].primaryText.slice(0, 40)}
                  </div>
                  {pickedCues.length > 1 && (
                    <div className="text-ok">
                      止 #{pickedCues[pickedCues.length - 1].index + 1} ：{pickedCues[pickedCues.length - 1].primaryText.slice(0, 40)}
                    </div>
                  )}
                  <div className="text-[11px] text-ink-2">
                    复读区间按「最早句起点 → 最晚句终点」计算，中间未勾选的句子会一并包含；再次点击可取消该句。
                  </div>
                </div>
              )}
            </div>

            <div className="border-b border-line px-5 py-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-2" />
                <input
                  type="text"
                  value={subSearch}
                  onChange={(e) => setSubSearch(e.target.value)}
                  placeholder="搜索台词内容或句号..."
                  className="w-full rounded-lg border border-line bg-ink/10 py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 divide-y divide-line overflow-y-auto bg-deep px-2">
              {filteredCues.map((cue) => {
                const isPicked = picked.has(cue.index);
                const inSpan =
                  pickedCues.length > 1 &&
                  cue.startMs >= rangeStart &&
                  cue.endMs <= rangeEnd &&
                  !isPicked;
                const isEdgeStart = isPicked && cue.index === firstPickedIdx;
                const isEdgeEnd = isPicked && cue.index === lastPickedIdx && pickedCues.length > 1;
                return (
                  <button
                    key={cue.index}
                    type="button"
                    onClick={() => handleCueTap(cue)}
                    className={`flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition ${
                      isPicked
                        ? 'bg-ok/25'
                        : inSpan
                          ? 'bg-accent/10'
                          : 'hover:bg-ink/5'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 font-mono text-[11px] text-ok">
                        <span>
                          #{cue.index + 1} · {formatMsClock(cue.startMs)} - {formatMsClock(cue.endMs)}
                        </span>
                        {isEdgeStart && (
                          <span className="rounded bg-ok px-1.5 py-0.2 text-[10px] font-bold text-white">
                            起点
                          </span>
                        )}
                        {isEdgeEnd && (
                          <span className="rounded bg-ok px-1.5 py-0.2 text-[10px] font-bold text-slate-950">
                            终点
                          </span>
                        )}
                        {isPicked && !isEdgeStart && !isEdgeEnd && (
                          <span className="rounded bg-ok/60 px-1.5 py-0.2 text-[10px] font-bold text-ink">
                            已选
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 break-words text-sm text-accent-ink">{cue.primaryText}</div>
                      {cue.secondaryText && (
                        <div className="text-xs text-ink-2">{cue.secondaryText}</div>
                      )}
                    </div>
                    {isPicked ? (
                      <Check className="h-4 w-4 shrink-0 text-ok" />
                    ) : (
                      <span className="h-4 w-4 shrink-0 rounded border border-line-strong" />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between border-t border-line px-5 py-3">
              <button
                type="button"
                onClick={() => setPicked(new Set())}
                className="text-xs text-ink-2 hover:text-ink"
              >
                重置选择
              </button>
              <button
                type="button"
                disabled={pickedCues.length === 0}
                onClick={handleApplySubtitles}
                className="rounded-xl bg-accent px-5 py-2 text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-40"
              >
                完成并开始复读
              </button>
            </div>
          </>
        )}

        {/* Tab 2: APK dialog_ab_repeat_seek_select (Dual-thumb RangeSeekBar) */}
        {tab === 'timeline' && (
          <div className="space-y-5 p-5">
            {/* Amber time range display matching APK tvTimeRange */}
            <div className="rounded-xl border border-accent/30 bg-ink/10 p-4 text-center">
              <div className="font-mono text-lg font-bold text-accent-ink">
                {formatMsToTimestamp(startMs).slice(0, 10)} — {formatMsToTimestamp(endMs).slice(0, 10)}
              </div>
              <div className="mt-1 text-xs text-ink-2">
                区间时长：{((endMs - startMs) / 1000).toFixed(1)} 秒 · 视频总长 {formatMsClock(effectiveDuration)}
              </div>
            </div>

            {/* Visual Dual-Thumb Track */}
            <div className="space-y-3">
              <div className="relative h-3 w-full rounded-full bg-ink/10">
                <div
                  className="absolute top-0 bottom-0 rounded-full bg-accent"
                  style={{ left: `${pctA}%`, width: `${Math.max(1, pctB - pctA)}%` }}
                />
              </div>

              {/* A Start Slider */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-ok">
                    A 起点：{formatMsToTimestamp(startMs).slice(0, 10)}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        setStartMs(Math.max(0, Math.min(endMs - 500, Math.round(currentMs - subtitleOffsetMs))))
                      }
                      className="rounded bg-ink/10 px-2 py-0.5 text-[11px] text-accent-ink hover:bg-ink/20"
                    >
                      设为当前位置
                    </button>
                    <button
                      type="button"
                      onClick={() => onPreviewAtMs(startMs)}
                      className="inline-flex items-center gap-0.5 rounded bg-ink/10 px-2 py-0.5 text-[11px] text-ink hover:bg-ink/20"
                    >
                      <Play className="h-2.5 w-2.5" /> 试听
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(500, endMs - 500)}
                  step={100}
                  value={startMs}
                  onChange={(e) => setStartMs(Number(e.target.value))}
                  className="w-full accent-ok"
                />
                <div className="flex gap-1.5">
                  {[-1000, -500, -100, 100, 500, 1000].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setStartMs((v) => Math.max(0, Math.min(endMs - 500, v + d)))}
                      className="flex-1 rounded-lg border border-line bg-ink/5 py-1 text-[11px] text-ink-2 hover:bg-ink/15"
                    >
                      {d > 0 ? `+${d / 1000}s` : `${d / 1000}s`}
                    </button>
                  ))}
                </div>
              </div>

              {/* B End Slider */}
              <div className="space-y-1.5 pt-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-accent-ink">
                    B 终点：{formatMsToTimestamp(endMs).slice(0, 10)}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        setEndMs(
                          Math.min(
                            effectiveDuration,
                            Math.max(startMs + 500, Math.round(currentMs - subtitleOffsetMs))
                          )
                        )
                      }
                      className="rounded bg-ink/10 px-2 py-0.5 text-[11px] text-accent-ink hover:bg-ink/20"
                    >
                      设为当前位置
                    </button>
                    <button
                      type="button"
                      onClick={() => onPreviewAtMs(Math.max(startMs, endMs - 2000))}
                      className="inline-flex items-center gap-0.5 rounded bg-ink/10 px-2 py-0.5 text-[11px] text-ink hover:bg-ink/20"
                    >
                      <Play className="h-2.5 w-2.5" /> 试听末尾
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  min={Math.min(effectiveDuration, startMs + 500)}
                  max={effectiveDuration}
                  step={100}
                  value={endMs}
                  onChange={(e) => setEndMs(Number(e.target.value))}
                  className="w-full accent-accent-ink"
                />
                <div className="flex gap-1.5">
                  {[-1000, -500, -100, 100, 500, 1000].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() =>
                        setEndMs((v) => Math.max(startMs + 500, Math.min(effectiveDuration, v + d)))
                      }
                      className="flex-1 rounded-lg border border-line bg-ink/5 py-1 text-[11px] text-ink-2 hover:bg-ink/15"
                    >
                      {d > 0 ? `+${d / 1000}s` : `${d / 1000}s`}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-line px-4 py-2 text-xs text-ink-2 hover:bg-ink/5"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleApplyTimeline}
                className="rounded-xl bg-accent px-5 py-2 text-xs font-bold text-white hover:bg-accent/90"
              >
                开始 A-B 复读
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
