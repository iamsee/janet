'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Clapperboard,
  Download,
  LogOut,
  Mic,
  Radio,
  Trash2,
  UserRound,
} from 'lucide-react';
import type { LearnDayPoint, LearnRange, LearnSummary } from '@/lib/learn-types';
import type { AdminLearnOverview } from '@/lib/learn-admin';
import { cn } from '@/lib/utils';
import { saveExport } from '@/lib/app-download';

interface MeViewUser {
  name?: string | null;
  username?: string | null;
  email?: string | null;
  avatar?: string | null;
}

interface MeViewProps {
  initial: LearnSummary;
  admin?: AdminLearnOverview | null;
  /** 账号信息：页面未传入时退化为「已登录账号」占位 */
  user?: MeViewUser | null;
}

const RANGE_LABEL: Record<LearnRange, string> = {
  week: '本周',
  month: '本月',
  year: '近 12 个月',
};

const RANGE_TABS: { key: LearnRange; label: string }[] = [
  { key: 'year', label: '近 12 个月' },
  { key: 'month', label: '本月' },
  { key: 'week', label: '本周' },
];

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function isoLocal(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseLocal(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function shiftDay(iso: string, delta: number): string {
  const d = parseLocal(iso);
  d.setDate(d.getDate() + delta);
  return isoLocal(d);
}

function minutes(ms: number): number {
  return Math.round(ms / 60000);
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h <= 0) return `${m} 分钟`;
  return `${h} 小时 ${pad(m)} 分`;
}

function formatShort(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h <= 0) return `${m}m`;
  return `${h}h ${pad(m)}m`;
}

export function MeView({ initial, admin, user }: MeViewProps) {
  const [summary, setSummary] = useState<LearnSummary>(initial);
  const [range, setRange] = useState<LearnRange>(initial.range);
  const [loading, setLoading] = useState(false);
  const [pendingClear, setPendingClear] = useState(false);
  const [detail, setDetail] = useState<{ date: string; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (clearTimer.current) clearTimeout(clearTimer.current);
    };
  }, []);

  async function switchRange(next: LearnRange) {
    if (next === range || loading) return;
    setRange(next);
    setLoading(true);
    try {
      const res = await fetch(`/api/learn/summary?range=${next}`, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as LearnSummary;
        setSummary({ ...data, range: next });
      } else {
        setNotice('统计加载失败，请稍后重试');
      }
    } catch {
      setNotice('网络异常，统计暂不可用');
    } finally {
      setLoading(false);
    }
  }

  async function saveGoal(minutes: number) {
    const prev = summary.goalMinutesPerDay;
    setSummary((s) => ({ ...s, goalMinutesPerDay: minutes }));
    try {
      const res = await fetch('/api/learn/goal', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setNotice(`每日目标已设为 ${minutes} 分钟`);
    } catch {
      setSummary((s) => ({ ...s, goalMinutesPerDay: prev }));
      setNotice('目标保存失败，请稍后重试');
    }
  }

  async function onSelectDay(date: string) {
    try {
      const res = await fetch(`/api/learn/day?date=${date}`, { cache: 'no-store' });
      const data = (await res.json()) as { day: LearnDayPoint | null };
      if (!data.day) {
        setDetail({ date, text: '当天没有学习记录' });
        return;
      }
      const d = data.day;
      setDetail({
        date,
        text:
          d.effectiveMin > 0
            ? `有效 ${d.effectiveMin} 分钟 · 听力 ${d.listeningMin} · 跟读 ${d.shadowMin} · 查词 ${d.readingMin}${d.hiddenMin ? ` · 泛听 ${d.hiddenMin}` : ''}`
            : '当天没有学习记录',
      });
    } catch {
      setDetail({ date, text: '明细加载失败' });
    }
  }

  async function clearMine() {
    if (!pendingClear) {
      setPendingClear(true);
      if (clearTimer.current) clearTimeout(clearTimer.current);
      clearTimer.current = setTimeout(() => setPendingClear(false), 4000);
      return;
    }
    if (clearTimer.current) clearTimeout(clearTimer.current);
    setPendingClear(false);
    try {
      const res = await fetch('/api/learn/mine', { method: 'DELETE' });
      if (!res.ok) throw new Error(String(res.status));
      const fresh = await fetch('/api/learn/summary?range=year', { cache: 'no-store' });
      if (fresh.ok) setSummary((await fresh.json()) as LearnSummary);
      setNotice('学习记录已清除');
    } catch {
      setNotice('清除失败，请稍后重试');
    }
  }

  const todayPoint = summary.today;
  const yesterdayPoint = summary.yesterday;
  const todayMin = todayPoint?.effectiveMin ?? 0;
  const yesterdayMin = yesterdayPoint?.effectiveMin ?? 0;
  const delta = todayMin - yesterdayMin;

  const weekStart = useMemo(() => {
    const d = new Date();
    const dow = d.getDay();
    const back = dow === 0 ? 6 : dow - 1;
    d.setDate(d.getDate() - back);
    return isoLocal(d);
  }, []);

  const weekMs = useMemo(
    () =>
      summary.days
        .filter((d) => d.date >= weekStart)
        .reduce((acc, d) => acc + d.effectiveMin * 60000, 0),
    [summary.days, weekStart]
  );

  const goalMs = summary.goalMinutesPerDay * 7 * 60000;
  const goalPct = goalMs > 0 ? Math.min(1, weekMs / goalMs) : 0;

  const monthMs = useMemo(() => {
    const now = new Date();
    const prefix = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
    return summary.days
      .filter((d) => d.date.startsWith(prefix))
      .reduce((acc, d) => acc + d.effectiveMin * 60000, 0);
  }, [summary.days]);

  const composition = useMemo(() => {
    const listening = minutes(summary.totals.listeningMs);
    const shadow = minutes(summary.totals.shadowMs);
    const reading = minutes(summary.totals.readingMs);
    const hidden = minutes(summary.totals.hiddenMs);
    const total = Math.max(1, listening + shadow + reading + hidden);
    return { listening, shadow, reading, hidden, total };
  }, [summary.totals]);

  const hourPeak = useMemo(() => {
    const max = Math.max(...summary.hours, 0);
    if (max <= 0) return null;
    let best = 0;
    let bestVal = -1;
    summary.hours.forEach((v, i) => {
      if (v > bestVal) {
        bestVal = v;
        best = i;
      }
    });
    const active = summary.hours.reduce((a, b) => a + b, 0) || 1;
    const windowShare =
      (summary.hours[best] + (summary.hours[(best + 23) % 24] || 0)) / active;
    return { max, best, share: Math.round(windowShare * 100) };
  }, [summary.hours]);

  const isEmpty = summary.totals.effectiveMs <= 0;
  const displayName = user?.name || user?.username || user?.email?.split('@')[0] || '已登录账号';
  const hasName = Boolean(user?.name || user?.username || user?.email);
  const avatarUrl = user?.avatar || null;

  return (
    <div className="mx-auto w-full max-w-[1104px] px-3 pb-20 pt-4 sm:px-6 sm:pb-24 sm:pt-6">
      {/*
        页头只表达一次身份：标题「我的」+ 一行账号。
        以前是「账号卡（含设置/退出）+ 标题 + 身份条（我的 + 三个数字）」，
        同一件事说两遍，手机上首屏就被吃掉了。设置入口统一在顶栏齿轮。
      */}
      <div className="mb-3 sm:mb-5 lg:flex lg:items-start lg:gap-6">
      <header className="lg:min-w-0 lg:flex-1">
        <div className="flex items-center gap-2">
          <h1 className="text-[19px] font-medium leading-6 tracking-[-0.01em] text-ink sm:text-2xl sm:leading-7">
            我的
          </h1>
          <a
            href="/api/auth/sign-out"
            className="-mr-2 ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-control px-2 text-[12px] text-ink-3 transition-colors hover:bg-ink/5 hover:text-ink-2 lg:min-h-8"
          >
            <LogOut className="size-4" strokeWidth={1.5} />
            退出登录
          </a>
        </div>
        <div className="mt-2.5 flex items-center gap-2.5 sm:mt-3.5">
          <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-accent text-[12px] font-medium text-white">
            {avatarUrl ? (
              <img src={avatarUrl} alt="" className="size-full object-cover" />
            ) : hasName ? (
              displayName.slice(0, 1).toUpperCase()
            ) : (
              <UserRound className="size-4" strokeWidth={1.5} />
            )}
          </span>
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium leading-5 text-ink">{displayName}</p>
            <p className="truncate text-[11px] leading-4 text-ink-3">
              已登录 · 设置与学习记录跟着账号走
            </p>
          </div>
        </div>
      </header>

      {/* 三个关键数字一行，替换掉原来那块「身份条」 */}
      <dl className="mt-3 grid grid-cols-3 divide-x divide-line overflow-hidden rounded-panel border border-line bg-surface lg:mt-0 lg:w-[520px] lg:shrink-0">
        <div className="min-w-0 px-3 py-2.5">
          <dt className="truncate text-[11px] leading-4 text-ink-3">累计有效</dt>
          <dd className="mt-0.5 text-[17px] font-medium leading-6 tabular-nums text-ink">
            {formatShort(summary.totals.effectiveMs)}
          </dd>
        </div>
        <div className="min-w-0 px-3 py-2.5">
          <dt className="truncate text-[11px] leading-4 text-ink-3">学习日</dt>
          <dd className="mt-0.5 text-[17px] font-medium leading-6 tabular-nums text-ink">
            {summary.totals.days}
            <span className="ml-0.5 text-[11px] font-normal text-ink-3">天</span>
          </dd>
        </div>
        <div className="min-w-0 px-3 py-2.5">
          <dt className="truncate text-[11px] leading-4 text-ink-3">连续</dt>
          <dd className="mt-0.5 text-[17px] font-medium leading-6 tabular-nums text-ink">
            {summary.streak.current}
            <span className="ml-0.5 text-[11px] font-normal text-ink-3">天</span>
          </dd>
        </div>
      </dl>
      </div>

      {isEmpty && (
        <p className="mb-3 flex flex-wrap items-center gap-2 rounded-panel border border-line bg-deep px-3 py-3 text-xs leading-5 text-ink-2 sm:mb-4">
          还没有学习记录。打开任意视频播放 15 秒以上，这里就会出现第一条心跳数据。
          <Link href="/" className="text-accent-ink hover:underline">
            去媒体库
          </Link>
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-12">
        {/* 今天 */}
        <section className="rounded-panel border border-line bg-surface p-4 sm:p-5 lg:col-span-8">
          <div className="mb-3 flex items-center gap-2 sm:mb-4">
            <h2 className="text-[14px] font-medium leading-5 text-ink sm:text-[15px] sm:leading-6">今天</h2>
            <span className="ml-auto text-[11px] text-ink-3 sm:text-xs">
              {new Date().toLocaleDateString('zh-CN', {
                month: 'long',
                day: 'numeric',
                weekday: 'short',
                timeZone: 'Asia/Shanghai',
              })}
            </span>
          </div>
          <p className="text-[11px] text-ink-3 sm:text-xs">有效学习</p>
          <p className="mt-0.5 text-[28px] font-medium leading-9 tracking-[-0.02em] tabular-nums text-ink sm:mt-1 sm:text-[32px] sm:leading-10">
            {todayMin}
            <span className="ml-1 text-sm font-normal text-ink-2">分钟</span>
          </p>
          <p className="mt-1 text-xs text-ink-2">
            {todayMin === 0 && yesterdayMin === 0 ? (
              <span className="text-ink-3">今天还没有学习记录</span>
            ) : (
              <>
                较昨日{' '}
                <b className={cn('font-medium', delta > 0 ? 'text-ok' : 'text-ink-2')}>
                  {delta > 0 ? '+' : ''}
                  {delta} 分钟
                </b>
              </>
            )}
          </p>

          <div className="mt-3 flex h-2 overflow-hidden rounded-[4px] bg-raised sm:mt-4" aria-hidden>
            {composition.total > 0 && (
              <>
                <i style={{ width: `${(composition.listening / composition.total) * 100}%`, background: 'var(--accent)' }} />
                <i
                  style={{
                    width: `${(composition.shadow / composition.total) * 100}%`,
                    background: 'color-mix(in oklab, var(--accent) 62%, var(--bg-card))',
                    marginLeft: 2,
                  }}
                />
                <i
                  style={{
                    width: `${(composition.reading / composition.total) * 100}%`,
                    background: 'color-mix(in oklab, var(--accent) 36%, var(--bg-card))',
                    marginLeft: 2,
                  }}
                />
                <i
                  style={{
                    width: `${(composition.hidden / composition.total) * 100}%`,
                    background: 'color-mix(in oklab, var(--text-1) 18%, var(--bg-card))',
                    marginLeft: 2,
                  }}
                />
              </>
            )}
          </div>
          <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 sm:mt-3 sm:gap-y-2">
            <LegendItem color="var(--accent)" label="听力" value={composition.listening} />
            <LegendItem
              color="color-mix(in oklab, var(--accent) 62%, var(--bg-card))"
              label="跟读"
              value={composition.shadow}
            />
            <LegendItem
              color="color-mix(in oklab, var(--accent) 36%, var(--bg-card))"
              label="精读"
              value={composition.reading}
            />
            <LegendItem color="color-mix(in oklab, var(--text-1) 18%, var(--bg-card))" label="泛听" value={composition.hidden} />
          </div>

          <div className="mt-3.5 flex flex-wrap gap-x-5 gap-y-1.5 border-t border-line pt-3 text-[11px] text-ink-3 sm:mt-5 sm:gap-y-2 sm:pt-4 sm:text-xs">
            <span>
              内容进度 <b className="ml-1 font-medium tabular-nums text-ink">{minutes(summary.totals.contentMs)} 分钟</b>
            </span>
            <span>
              学习日 <b className="ml-1 font-medium tabular-nums text-ink">{summary.totals.days} 天</b>
            </span>
            <span>
              查词 <b className="ml-1 font-medium tabular-nums text-ink">{summary.totals.lookups} 次</b>
            </span>
          </div>
        </section>

        {/* 本周目标 + 连续 */}
        <section className="rounded-panel border border-line bg-surface p-4 sm:p-5 lg:col-span-4">
          <div className="mb-3 flex items-center gap-2 sm:mb-4">
            <h2 className="text-[14px] font-medium leading-5 text-ink sm:text-[15px] sm:leading-6">本周目标</h2>
            <label className="ml-auto flex items-center gap-1 text-[11px] text-ink-3 sm:text-xs">
              每天
              <select
                id="daily-goal"
                name="dailyGoal"
                value={summary.goalMinutesPerDay}
                onChange={(e) => void saveGoal(Number(e.target.value))}
                aria-label="每日学习目标"
                className="h-9 rounded-[6px] border border-line bg-deep px-2 text-xs tabular-nums text-ink outline-none transition-colors hover:border-line-strong focus:border-line-strong sm:h-6 sm:px-1"
              >
                {[15, 20, 30, 45, 60].map((m) => (
                  <option key={m} value={m}>
                    {m} 分钟
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex items-center gap-4">
            <GoalRing pct={goalPct} label={formatShort(weekMs)} />
            <div className="min-w-0">
              <p className="text-[13px] tabular-nums text-ink-2">
                {formatShort(weekMs)} / {formatShort(goalMs)}
              </p>
              <p className="mt-1 text-[11px] leading-4 text-ink-3 sm:text-xs sm:leading-5">
                {goalPct >= 1 ? '本周目标已达成' : `还差 ${Math.max(0, minutes(goalMs - weekMs))} 分钟`}
              </p>
            </div>
          </div>
          <div className="my-3 h-px bg-line sm:my-4" />
          <p className="flex items-baseline gap-2">
            <b className="text-2xl font-medium leading-7 tabular-nums text-ink">{summary.streak.current}</b>
            <span className="text-[11px] text-ink-3 sm:text-xs">天连续学习 · 最长 {summary.streak.longest} 天</span>
          </p>
          <StreakDots days={summary.days} />
        </section>

        {/* 年轮 */}
        <section className="rounded-panel border border-line bg-surface p-4 sm:p-5 lg:col-span-12">
          <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 sm:mb-4">
            <h2 className="text-[14px] font-medium leading-5 text-ink sm:text-[15px] sm:leading-6">学习年轮</h2>
            <span className="text-[11px] text-ink-3 sm:text-xs">每格一天，颜色越深有效时长越长</span>
            <div className="ml-auto inline-flex gap-0.5 rounded-control border border-line bg-deep p-0.5">
              {RANGE_TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => void switchRange(t.key)}
                  aria-pressed={range === t.key}
                  className={cn(
                    'h-8 rounded-[6px] px-2 text-[11px] transition-colors sm:h-6',
                    range === t.key ? 'bg-raised text-ink' : 'text-ink-3 hover:text-ink'
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <ContributionHeatmap days={summary.days} onSelectDay={onSelectDay} />

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span className="text-[11px] text-ink-3 sm:text-xs">
              {RANGE_LABEL[range]}学习 {summary.days.filter((d) => d.effectiveMin > 0).length} 天，共{' '}
              {formatDuration(summary.totals.effectiveMs)}
            </span>
            <span className="hidden text-[11px] text-ink-3 sm:inline sm:text-xs">
              最长连续 {summary.streak.longest} 天 · 有记录的日均{' '}
              {Math.round(
                summary.totals.effectiveMs /
                  Math.max(1, summary.days.filter((d) => d.effectiveMin > 0).length) /
                  60000
              )}{' '}
              分钟
            </span>
            <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-ink-3" aria-hidden>
              少
              <i className="inline-block size-2.5 rounded-[2px]" style={{ background: 'color-mix(in oklab, var(--text-1) 9%, var(--bg-card))' }} />
              <i className="inline-block size-2.5 rounded-[2px]" style={{ background: 'color-mix(in oklab, var(--accent) 28%, var(--bg-card))' }} />
              <i className="inline-block size-2.5 rounded-[2px]" style={{ background: 'color-mix(in oklab, var(--accent) 48%, var(--bg-card))' }} />
              <i className="inline-block size-2.5 rounded-[2px]" style={{ background: 'color-mix(in oklab, var(--accent) 70%, var(--bg-card))' }} />
              <i className="inline-block size-2.5 rounded-[2px]" style={{ background: 'var(--accent)' }} />
              多
            </span>
          </div>

          {detail && (
            <div className="mt-3 rounded-control border border-line bg-deep p-3 text-xs text-ink-2">
              <b className="font-medium text-ink">{parseLocal(detail.date).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })}</b>
              <span className="mx-2 text-ink-3">·</span>
              {detail.text}
            </div>
          )}
        </section>

        {/* 时段 */}
        <section className="rounded-panel border border-line bg-surface p-4 sm:p-5 lg:col-span-4">
          <div className="mb-2 flex items-center gap-2">
            <h2 className="text-[14px] font-medium leading-5 text-ink sm:text-[15px] sm:leading-6">学习时段</h2>
            <span className="ml-auto text-[11px] text-ink-3 sm:text-xs">近 30 天</span>
          </div>
          <div className="mt-2 flex h-20 items-end gap-1" aria-hidden>
            {summary.hours.map((v, i) => {
              const max = hourPeak?.max ?? 1;
              const h = v <= 0 ? 4 : Math.max(8, Math.round((v / max) * 80));
              const isPeak = hourPeak?.best === i;
              return (
                <i
                  key={i}
                  className="min-w-0 flex-1 rounded-[2px]"
                  style={{
                    height: h,
                    background: v <= 0 ? 'var(--line)' : isPeak ? 'var(--accent)' : 'color-mix(in oklab, var(--accent) 26%, var(--bg-raised))',
                  }}
                />
              );
            })}
          </div>
          <div className="mt-2 flex gap-1 text-[10px] text-ink-3" aria-hidden>
            {[0, 6, 12, 18, 23].map((h) => (
              <span key={h} className="flex-1 text-center first:text-left last:text-right">
                {h}
              </span>
            ))}
          </div>
          <p className="mt-2.5 text-[11px] leading-4 text-ink-2 sm:mt-3 sm:text-xs sm:leading-5">
            {hourPeak ? (
              <>
                <b className="font-medium text-ink">
                  {pad(hourPeak.best)}:00–{pad((hourPeak.best + 1) % 24)}:00
                </b>{' '}
                是最稳定的学习时段，占近 30 天心跳的 {hourPeak.share}%
              </>
            ) : (
              '还没有足够的播放记录来判断学习时段'
            )}
          </p>
          <div className="my-3 h-px bg-line sm:my-4" />
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-ink-3 sm:flex-col sm:gap-2 sm:text-xs">
            <span>
              平均单次{' '}
              <b className="font-medium tabular-nums text-ink">
                {summary.totals.sessions > 0
                  ? Math.round(summary.totals.effectiveMs / summary.totals.sessions / 60000)
                  : 0}{' '}
                分钟
              </b>
            </span>
            <span>
              本周共 <b className="font-medium tabular-nums text-ink">{formatShort(weekMs)}</b>
            </span>
            <span>
              跟读占比{' '}
              <b className="font-medium tabular-nums text-ink">
                {summary.totals.listeningMs + summary.totals.shadowMs > 0
                  ? Math.round(
                      (summary.totals.shadowMs / (summary.totals.listeningMs + summary.totals.shadowMs)) * 100
                    )
                  : 0}
                %
              </b>
            </span>
            <span>
              回看率 <b className="font-medium tabular-nums text-ink">{Math.round(summary.revisitRate * 100)}%</b>
            </span>
            <span>
              文档阅读 <b className="font-medium tabular-nums text-ink">{summary.readingMedia}</b> 份
            </span>
          </div>
        </section>

        {/* 最近在学 */}
        <section className="rounded-panel border border-line bg-surface p-4 sm:p-5 lg:col-span-8">
          <div className="mb-3 flex items-center gap-2 sm:mb-4">
            <h2 className="text-[14px] font-medium leading-5 text-ink sm:text-[15px] sm:leading-6">最近在学</h2>
            <span className="ml-auto text-[11px] text-ink-3 sm:text-xs">按有效时长排序</span>
          </div>
          {summary.topMedia.length === 0 ? (
            <EmptyRow text="还没有学习记录" />
          ) : (
            <div className="flex flex-col gap-3.5 sm:gap-4">
              {summary.topMedia.slice(0, 3).map((m) => (
                <div key={m.mediaId || m.title} className="grid grid-cols-[36px_minmax(0,1fr)] items-start gap-2.5 sm:grid-cols-[40px_minmax(0,1fr)] sm:gap-3">
                  <div className="grid size-9 place-items-center rounded-control bg-raised text-ink-3 sm:size-10">
                    <MediaIcon title={m.title} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Link
                        href={m.mediaId ? `/watch/${encodeURIComponent(m.mediaId)}` : '/me'}
                        className="min-w-0 flex-1 truncate text-[13px] text-ink hover:text-accent-ink"
                      >
                        {m.title}
                      </Link>
                      <span className="shrink-0 text-[11px] tabular-nums text-ink-3">
                        {formatShort(m.effectiveMs)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-ink-3">
                      <span>{m.sessions} 次</span>
                      {m.completion > 0 && <span>完成 {Math.round(m.completion * 100)}%</span>}
                    </div>
                    {m.completion > 0 && (
                      <div className="mt-1.5 h-1 overflow-hidden rounded-[2px] bg-raised">
                        <i
                          className="block h-full"
                          style={{
                            width: `${Math.max(2, Math.round(m.completion * 100))}%`,
                            background: 'color-mix(in oklab, var(--accent) 70%, var(--bg-card))',
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 词汇：只留数字，入口交给一级导航（生词本 / 句式本 / 收藏与笔记各只有一处） */}
        <section className="rounded-panel border border-line bg-surface p-4 sm:p-5 lg:col-span-5">
          <div className="mb-3 flex items-center gap-2 sm:mb-4">
            <h2 className="text-[14px] font-medium leading-5 text-ink sm:text-[15px] sm:leading-6">词汇与句式</h2>
            <span className="ml-auto text-[11px] text-ink-3 sm:text-xs">当前账号</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <SmallStat label="生词" value={summary.vocab.words} note={`新词 ${summary.vocab.weak}`} />
            <SmallStat label="已掌握" value={summary.vocab.mastered} note="掌握度 ≥ 2" />
            <SmallStat label="句式" value={summary.vocab.patterns} note="已收藏" />
          </div>
        </section>

        {/* 数据 */}
        <section className="rounded-panel border border-line bg-surface p-4 sm:p-5 lg:col-span-7">
          <div className="mb-3 flex items-center gap-2 sm:mb-4">
            <h2 className="text-[14px] font-medium leading-5 text-ink sm:text-[15px] sm:leading-6">数据</h2>
            <span className="ml-auto text-[11px] text-ink-3 sm:text-xs">只统计登录账号</span>
          </div>
          <p className="rounded-control border border-line bg-deep px-3 py-2 text-[11px] leading-5 text-ink-2 sm:text-xs">
            本周小结：<b className="font-medium text-ink">{formatShort(summary.weekly.effectiveMs)}</b>
            {' · '}
            {summary.weekly.days} 个学习日
            {summary.weekly.topTitle ? ` · 最常学 ${summary.weekly.topTitle}` : ''}
            {' · 跟读占比 '}
            {Math.round(summary.weekly.shadowRatio * 100)}%
            {summary.weekly.deltaPct === null
              ? ''
              : ` · 较上周 ${summary.weekly.deltaPct >= 0 ? '+' : ''}${summary.weekly.deltaPct}%`}
          </p>
          <div className="mt-2.5 grid grid-cols-3 gap-2">
            <PeriodStat label="本周" value={formatDuration(weekMs)} />
            <PeriodStat label="本月" value={formatDuration(monthMs)} />
            <PeriodStat label="近 12 个月" value={formatDuration(summary.totals.effectiveMs)} />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void saveExport('/api/learn/export', 'janet-learn.csv')}
              className="inline-flex h-10 items-center gap-1.5 rounded-control border border-line px-3 text-xs text-ink-2 transition-colors hover:border-line-strong hover:text-ink sm:h-8"
            >
              <Download className="size-4" strokeWidth={1.5} />
              导出 CSV
            </button>
            <button
              type="button"
              onClick={() => void clearMine()}
              className={cn(
                'inline-flex h-10 items-center gap-1.5 rounded-control border px-3 text-xs transition-colors sm:h-8',
                pendingClear
                  ? 'border-accent/40 bg-accent/10 text-accent-ink'
                  : 'border-line text-ink-2 hover:border-line-strong hover:text-ink'
              )}
            >
              <Trash2 className="size-4" strokeWidth={1.5} />
              {pendingClear ? '确认清除' : '清除记录'}
            </button>
          </div>
          {pendingClear && (
            <p className="mt-2 text-[11px] leading-5 text-accent-ink">
              清除学习记录（时长/连击/词汇进度），不影响网页缓存
            </p>
          )}
          <p className="mt-2.5 text-[11px] text-ink-3">
            最后同步 {new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })} ·
            心跳间隔 30 秒 · 原始事件保留 90 天
          </p>
          {notice && <p className="mt-2 text-xs text-accent-ink">{notice}</p>}
          <details className="mt-2.5 text-xs text-ink-3">
            <summary className="cursor-pointer text-[11px] text-ink-2 sm:text-xs">统计口径与完整定义</summary>
            <p className="mt-2 text-[11px] leading-5 text-ink-3 sm:text-xs">
              有效学习 = 播放时长 × 1.0 + 跟读时长 × 1.2 + 查词与笔记时长 × 1.0 + 后台泛听 × 0.4。
              页面不可见超过 30 秒后不计入；单次心跳最多计 30 秒，超过 90 秒的空档视为离开。
            </p>
            <dl className="mt-2 grid grid-cols-[76px_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-control border border-line bg-deep p-3 text-[11px] leading-5 sm:grid-cols-[88px_minmax(0,1fr)]">
              <dt className="text-ink">听力</dt>
              <dd>播放器处于播放态且页面可见，按时钟累计；倍速只影响内容进度，不放大时长</dd>
              <dt className="text-ink">跟读</dt>
              <dd>跟读模式开启期间的播放与复读时间，权重 1.2</dd>
              <dt className="text-ink">精读</dt>
              <dd>暂停态下 15 秒内发生过查词、选词或笔记编辑的时间；文档/PDF 阅读页按可见阅读时间计</dd>
              <dt className="text-ink">泛听</dt>
              <dd>页面隐藏或 App 退到后台仍在播放，权重 0.4，单独列出不做主要指标</dd>
              <dt className="text-ink">学习日</dt>
              <dd>当天有效时长 ≥ 5 分钟；连续天数按学习日计算</dd>
              <dt className="text-ink">完成度</dt>
              <dd>已推进的内容时长 ÷ 总时长，拖动跳过的区间不计</dd>
            </dl>
          </details>
        </section>
      </div>

      {admin && admin.rows.length > 0 && (
        <section className="mt-3 rounded-panel border border-line bg-surface p-4 sm:mt-4 sm:p-5" aria-labelledby="admin-title">
          <div className="mb-3 flex flex-wrap items-center gap-2 sm:mb-4">
            <h2 className="text-[14px] font-medium leading-5 text-ink sm:text-[15px] sm:leading-6" id="admin-title">全员近 30 天</h2>
            <span className="ml-auto text-[11px] text-ink-3 sm:text-xs">
              {admin.totals.users} 人 · 今日活跃 {admin.totals.activeToday} · 合计{' '}
              {formatDuration(admin.totals.effectiveMs)}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse text-left text-[13px]">
              <thead>
                <tr className="text-[11px] text-ink-3">
                  <th className="pb-2 font-normal">账号</th>
                  <th className="pb-2 text-right font-normal">有效时长</th>
                  <th className="pb-2 text-right font-normal">学习日</th>
                  <th className="pb-2 text-right font-normal">会话</th>
                </tr>
              </thead>
              <tbody>
                {admin.rows.slice(0, 8).map((r) => (
                  <tr key={r.userId} className="border-t border-line text-ink-2">
                    <td className="max-w-[240px] truncate py-2 pr-3 text-ink">{r.label}</td>
                    <td className="py-2 text-right tabular-nums">{formatShort(r.effectiveMs)}</td>
                    <td className="py-2 text-right tabular-nums">{r.days}</td>
                    <td className="py-2 text-right tabular-nums">{r.sessions}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function LegendItem({ color, label, value }: { color: string; label: string; value: number }) {
  return (
    <span className="flex items-center gap-1.5 text-xs text-ink-2">
      <i className="inline-block size-2 rounded-[2px]" style={{ background: color }} aria-hidden />
      {label}
      <span className="tabular-nums text-ink">
        {value}
        <span className="ml-0.5 text-ink-3">分</span>
      </span>
    </span>
  );
}

function GoalRing({ pct, label }: { pct: number; label: string }) {
  const C = 2 * Math.PI * 38;
  return (
    <div className="relative size-[88px] shrink-0">
      <svg viewBox="0 0 88 88" className="size-[88px] -rotate-90" aria-hidden>
        <circle cx="44" cy="44" r="38" fill="none" stroke="color-mix(in oklab, var(--text-1) 14%, var(--bg-card))" strokeWidth="6" />
        <circle
          cx="44"
          cy="44"
          r="38"
          fill="none"
          stroke="var(--accent)"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={C.toFixed(1)}
          strokeDashoffset={(C * (1 - pct)).toFixed(1)}
          style={{ transition: 'stroke-dashoffset 400ms cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <b className="text-base font-medium leading-5 tabular-nums text-ink">{Math.round(pct * 100)}%</b>
        <span className="text-[11px] tabular-nums text-ink-3">{label}</span>
      </div>
    </div>
  );
}

function StreakDots({ days }: { days: LearnDayPoint[] }) {
  const map = new Map(days.map((d) => [d.date, d]));
  const today = isoLocal(new Date());
  const cells = Array.from({ length: 7 }, (_, i) => {
    const date = shiftDay(today, i - 6);
    const point = map.get(date);
    const on = (point?.effectiveMin ?? 0) > 0;
    const isToday = date === today;
    return { date, on, isToday };
  });
  return (
    <div className="mt-3 flex gap-2" aria-label="最近七天">
      {cells.map((c) => (
        <div key={c.date} className="min-w-0 flex-1 text-center">
          <i
            className="block h-6 rounded-[4px] border border-transparent"
            style={{
              background: c.on
                ? c.isToday
                  ? 'var(--accent)'
                  : 'color-mix(in oklab, var(--accent) 34%, var(--bg-raised))'
                : 'color-mix(in oklab, var(--text-1) 8%, var(--bg-card))',
              boxShadow: c.isToday ? 'inset 0 0 0 2px color-mix(in oklab, var(--bg-card) 55%, transparent)' : undefined,
            }}
            aria-hidden
          />
          <span className="mt-1 block text-[11px] text-ink-3">
            {'日一二三四五六'[parseLocal(c.date).getDay()]}
          </span>
        </div>
      ))}
    </div>
  );
}

function SmallStat({ label, value, note }: { label: string; value: number; note: string }) {
  return (
    <div className="min-w-0 rounded-control border border-line bg-deep p-3">
      <div className="text-[11px] text-ink-3">{label}</div>
      <div className="mt-1 text-xl font-medium leading-6 tabular-nums text-ink">{value}</div>
      <div className="mt-0.5 truncate text-[11px] text-ink-3">{note}</div>
    </div>
  );
}

function PeriodStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-control border border-line bg-deep p-3">
      <span className="block text-[11px] text-ink-3">{label}</span>
      <b className="mt-1 block truncate text-[13px] font-medium text-ink">{value}</b>
    </div>
  );
}

function EmptyRow({ text }: { text: string }) {
  return <p className="rounded-control border border-dashed border-line px-3 py-6 text-center text-xs text-ink-3">{text}</p>;
}

function MediaIcon({ title }: { title: string }) {
  const lower = title.toLowerCase();
  if (lower.includes('radio') || lower.includes('world') || lower.includes('news')) {
    return <Radio className="size-[18px]" strokeWidth={1.5} />;
  }
  if (lower.includes('interview') || lower.includes('访谈')) {
    return <Mic className="size-[18px]" strokeWidth={1.5} />;
  }
  return <Clapperboard className="size-[18px]" strokeWidth={1.5} />;
}

/** 年轮：54 周 × 7 天，12px 方块 + 2px 间隙，颜色按活跃日四分位 */
function ContributionHeatmap({
  days,
  onSelectDay,
}: {
  days: LearnDayPoint[];
  onSelectDay: (date: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  const { weeks, q1, q2, q3, monthLabels } = useMemo(() => {
    const map = new Map(days.map((d) => [d.date, d.effectiveMin]));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(today);
    start.setDate(start.getDate() - 364);
    start.setDate(start.getDate() - start.getDay());

    const values = days
      .map((d) => d.effectiveMin)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const q = (p: number) => values[Math.min(values.length - 1, Math.floor(p * values.length))] ?? 1;

    const total = Math.round((today.getTime() - start.getTime()) / 86400000) + 1;
    const cols = Math.ceil(total / 7);
    const out: { date: string; min: number; isToday: boolean }[][] = [];
    const labels: { left: number; text: string }[] = [];
    let lastMonth = -1;
    let lastLabelLeft = -100;

    for (let c = 0; c < cols; c++) {
      const col: { date: string; min: number; isToday: boolean }[] = [];
      for (let r = 0; r < 7; r++) {
        const d = new Date(start);
        d.setDate(start.getDate() + c * 7 + r);
        const date = isoLocal(d);
        col.push({
          date,
          min: map.get(date) ?? 0,
          isToday: date === isoLocal(today),
        });
      }
      out.push(col);
      const first = new Date(start);
      first.setDate(start.getDate() + c * 7);
      const nearLast = c * 14 - lastLabelLeft < 36;
      if (c === 0) {
        labels.push({ left: 0, text: String(first.getFullYear()) });
        // 年份标签很窄，不参与「太近就跳过」的判断，否则紧跟的 12 月会被吞掉
        lastLabelLeft = -100;
      } else if (first.getMonth() !== lastMonth && first.getDate() <= 7 && c < cols - 1 && !nearLast) {
        labels.push({ left: c * 14, text: `${first.getMonth() + 1}月` });
        lastLabelLeft = c * 14;
      }
      lastMonth = first.getMonth();
    }

    return { weeks: out, q1: q(0.25), q2: q(0.5), q3: q(0.75), monthLabels: labels };
  }, [days]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [days]);

  function level(min: number): number {
    if (min <= 0) return 0;
    if (min <= q1) return 1;
    if (min <= q2) return 2;
    if (min <= q3) return 3;
    return 4;
  }

  const levels = [
    'color-mix(in oklab, var(--text-1) 9%, var(--bg-card))',
    'color-mix(in oklab, var(--accent) 34%, var(--bg-card))',
    'color-mix(in oklab, var(--accent) 52%, var(--bg-card))',
    'color-mix(in oklab, var(--accent) 72%, var(--bg-card))',
    'var(--accent)',
  ];

  return (
    <div className="flex justify-center">
      <div
        ref={scrollRef}
        className="max-w-full overflow-x-auto overflow-y-hidden pb-1"
        onScroll={() => setTip(null)}
      >
        <div className="flex w-max gap-2">
          <div className="grid grid-rows-7 gap-0.5 pt-5" aria-hidden>
            <span className="h-3 text-[10px] leading-3 text-ink-3" />
            <span className="h-3 text-[10px] leading-3 text-ink-3">一</span>
            <span className="h-3 text-[10px] leading-3 text-ink-3" />
            <span className="h-3 text-[10px] leading-3 text-ink-3">三</span>
            <span className="h-3 text-[10px] leading-3 text-ink-3" />
            <span className="h-3 text-[10px] leading-3 text-ink-3">五</span>
            <span className="h-3 text-[10px] leading-3 text-ink-3" />
          </div>
          <div>
            <div className="relative mb-1 h-3.5">
              {monthLabels.map((m) => (
                <span
                  key={`${m.left}-${m.text}`}
                  className="absolute top-0 whitespace-nowrap text-[10px] leading-3 text-ink-3"
                  style={{ left: m.left }}
                >
                  {m.text}
                </span>
              ))}
            </div>
            <div className="flex gap-0.5">
              {weeks.map((col, ci) => (
                <div key={ci} className="grid grid-rows-7 gap-0.5">
                  {col.map((cell) => {
                    const l = level(cell.min);
                    return (
                      <button
                        key={cell.date}
                        type="button"
                        onClick={() => {
                          setPicked(cell.date);
                          onSelectDay(cell.date);
                        }}
                        onPointerEnter={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          setTip({
                            x: Math.min(window.innerWidth - 140, r.left - 8),
                            y: r.top - 32,
                            text: `${parseLocal(cell.date).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} · ${
                              cell.min > 0 ? `${cell.min} 分钟` : '未学习'
                            }`,
                          });
                        }}
                        onPointerLeave={() => setTip(null)}
                        aria-label={`${cell.date}，${cell.min > 0 ? `${cell.min} 分钟` : '未学习'}`}
                        className={cn(
                          'size-3 rounded-[3px] transition-[outline-color] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                          cell.isToday && 'outline outline-1 outline-ink',
                          picked === cell.date && 'outline outline-2 outline-ink'
                        )}
                        style={{ background: levels[l] }}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      {tip && (
        <div
          className="pointer-events-none fixed z-50 whitespace-nowrap rounded-[6px] border border-line-strong bg-raised px-2 py-1.5 text-[11px] leading-4 text-ink"
          style={{ left: tip.x, top: tip.y }}
        >
          {tip.text}
        </div>
      )}
    </div>
  );
}