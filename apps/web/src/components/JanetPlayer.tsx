// @ts-nocheck
'use client';

/**
 * 兼容旧 WebView 的超时信号：没有 AbortSignal.timeout 时返回 undefined，
 * 让 fetch 正常发出（绝不因为兼容性问题把朗读整条链打断）。
 */
function safeTimeoutSignal(ms: number): AbortSignal | undefined {
  try {
    const AS = globalThis.AbortSignal as unknown as { timeout?: (n: number) => AbortSignal };
    return typeof AS?.timeout === 'function' ? AS.timeout(ms) : undefined;
  } catch {
    return undefined;
  }
}



/** 预生成释义音频的出口（同源代理：避免 PNA/跨域限制，文件可缓存一年） */
const GLOSS_AUDIO_PATH = '/api/words/gloss-audio';
const GLOSS_MANIFEST_KEY = 'janet.glossManifest.v1';
/** 清单优先直连静态站（nginx 会 gzip，~300KB → ~80KB）；失败再走同源代理 */
const GLOSS_MANIFEST_URLS = [
  process.env.NEXT_PUBLIC_GLOSS_MANIFEST_URL || '/api/words/gloss-audio',
];
/** 音色 id ↔ Edge 音色名（运行时兜底与预生成必须一致） */
const GLOSS_VOICE_FILES: Record<string, string> = {
  xiaoxiao: 'zh-CN-XiaoxiaoNeural',
  xiaoyi: 'zh-CN-XiaoyiNeural',
  yunxi: 'zh-CN-YunxiNeural',
  yunyang: 'zh-CN-YunyangNeural',
};

import Link from 'next/link';
import {
  ArrowLeft,
  AudioLines,
  BookMarked,
  Captions,
  Languages,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Crosshair,
  EyeOff,
  FastForward,
  FileSliders,
  Gauge,
  GraduationCap,
  ListFilter,
  ListVideo,
  LocateFixed,
  LogIn,
  Maximize,
  MessageSquarePlus,
  Minimize,
  MonitorPlay,
  MoreHorizontal,
  NotebookPen,
  Pause,
  Play,
  Repeat1,
  Repeat2,
  Settings,
  SkipBack,
  SkipForward,
  Star,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { goSignIn } from '@/lib/signin';
import { hasBrowserVoice, speakWithBrowser, warmUpVoices } from '@/lib/audio';
import { ensureRendition } from '@/lib/offline-ensure';
import {
    getOfflinePlugin,
    isAppShell,
    localVideoSrc,
    subscribeProgress,
} from '@/lib/offline-client';
import { PresenceBadge } from '@/components/PresenceBadge';
import { createLearnTracker, type LearnTracker } from '@/lib/learn-client';
import { cleanWordToken, generateLemmaCandidates } from '@/lib/lemma';
import { DEFAULT_PREFERENCES, type PlayerPreferences, type SessionUser } from '@/lib/types';
import { readGuestPrefs, writeGuestPrefs } from '@/lib/guest-prefs';
import { formatMsClock, type SubtitleCue } from '@/lib/subtitle';
import { oxfordLookup, type OxfordListId } from '@/lib/oxford';

import dynamic from 'next/dynamic';
import type { ABRepeatConfig } from './ABRepeatModal';
import type { WordPopupContext } from './WordDictPopup';
import { PatternPanel } from './PatternPanel';
import { ClickableSubtitleLine } from './ClickableSubtitleLine';
import { CoreStandardBadge } from './CoreStandardBadge';
import { WordPopCards } from './WordPopCards';
import { useBackClose } from '@/lib/back-handler';
import {
  computeFollowScroll,
  isRowComfortable,
  reduceFollow,
  resolveInitialTarget,
  shouldShowResumePill,
  type FollowEvent,
} from '@/lib/subtitle-follow';

// 这几个弹层只在用户点击时才需要，改成动态加载，减小播放页首屏 JS
const ABRepeatModal = dynamic(() => import('./ABRepeatModal').then((m) => m.ABRepeatModal), { ssr: false });
const ExamWordsModal = dynamic(() => import('./ExamWordsModal').then((m) => m.ExamWordsModal), { ssr: false });
const NoteEditorModal = dynamic(() => import('./NoteEditorModal').then((m) => m.NoteEditorModal), { ssr: false });
const PlayerSettingsModal = dynamic(() => import('./PlayerSettingsModal').then((m) => m.PlayerSettingsModal), { ssr: false });
const SubtitleToolsModal = dynamic(() => import('./SubtitleToolsModal').then((m) => m.SubtitleToolsModal), { ssr: false });
const WordDictPopup = dynamic(() => import('./WordDictPopup').then((m) => m.WordDictPopup), { ssr: false });

export interface PlayerMediaDetail {
  id: string;
  title: string;
  series: string;
  seriesSlug: string;
  episodeNumber: number | null;
  filename: string;
  ext: string;
  durationSec: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number | null;
  height: number | null;
  sizeBytes?: number;
  hasSubtitle: boolean;
  subtitleFilename: string | null;
  /** 字幕词汇统计（列表页同一份数据） */
  vocab?: {
    uniqueWords: number;
    core3000: number;
    core5000: number;
    levels: Record<string, number>;
    tokenLevels?: Record<string, number> | null;
    contentLevels?: Record<string, number> | null;
    contentTokens?: number;
    offLexical?: number;
    offProper?: number;
    offFiller?: number;
    offTypes?: number;
    statsVersion?: number;
    gain?: { new3000: number; gain3000: number; new5000: number; gain5000: number } | null;
  } | null;
}

export interface PlayerEpisodeItem {
  id: string;
  title: string;
  episodeNumber: number | null;
  durationSec: number | null;
  hasSubtitle: boolean;
}

interface JanetPlayerProps {
  media: PlayerMediaDetail;
  episodes: PlayerEpisodeItem[];
  initialCues: SubtitleCue[];
  initialSavedWords: string[];
  initialPositionMs: number;
  initialPlaybackRate: number;
  initialSubtitleOffsetMs: number;
  initialPreferences: PlayerPreferences;
  initialCueIndex?: number | null;
  /** 首屏就带上的 480p 转码状态：首帧未就绪时立刻显示「正在转码 N%」 */
  initialRendition?: { status: string; progress: number; ready: boolean } | null;
  /** 兼容旧链接的 ?q=（原画/480p）：公网播放固定 480p，这里只作为「换集/换 URL 重新排队」的触发条件 */
  initialQuality?: 'original' | '480p' | null;
  initialPositionFromUrl?: boolean;
  canEdit?: boolean;
  user: SessionUser;
}

/** 剩余时间提示：秒 → 人话（只做粗估，避免给出假精度） */
function formatEtaHint(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '几秒';
  if (sec < 60) return `${Math.round(sec)} 秒`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} 分钟` : `${Math.round(min / 60)} 小时`;
}

const SPEED_OPTIONS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

/** 480p 播放缓存状态：播放页据此显示「正在准备 480p 画质 · 42%」 */
type PlaybackRendition = {
  status: string;
  progress: number;
  ready: boolean;
  message?: string | null;
  requestedBy?: { id: string; name: string } | null;
  etaHint?: number | null;
};

/** 字幕列表窗口分档大小：活跃句所在档 + 上下各一档 = 最多 48 行（避免整片字幕一次性进 DOM） */
const CUE_WINDOW_BLOCK = 16;
/** 「加载前面 / 加载更多」每次追加的行数（3 档） */
const CUE_WINDOW_STEP = 48;

/** 句内「单词针」用的词时间片（字幕只有句级时间戳，按音节权重均分） */
type WordTiming = { text: string; speak: string; startMs: number; endMs: number };

type WordRailState = { words: WordTiming[]; index: number } | null;

/**
 * 单词模式（跟读内的「逐词」层）：长按进入后**锁存**，松手不退出，
 * 靠音量键切词、点屏幕退出。cueIndex 用于退出时把「重复本句」的锁指回原句。
 */
type WordMode = { cueIndex: number; words: WordTiming[]; index: number };

/** Capacitor 原生音量键桥（只有 Android 壳里存在，浏览器为 null） */
type JanetKeysBridge = {
  setWordMode?: (opts: { active: boolean }) => Promise<void> | void;
  addListener?: (
    event: string,
    cb: (data: { direction?: string }) => void,
  ) => Promise<{ remove?: () => void }> | { remove?: () => void };
};

let janetKeysBridge: JanetKeysBridge | null | undefined;
function getJanetKeysBridge(): JanetKeysBridge | null {
  if (janetKeysBridge !== undefined) return janetKeysBridge;
  try {
    // Capacitor 8 原生侧会注入 window.Capacitor.Plugins（见 JSExport，和 JanetOffline 同一机制）
    const cap = (window as unknown as {
      Capacitor?: { isNativePlatform?: unknown; Plugins?: Record<string, JanetKeysBridge | undefined> };
    }).Capacitor;
    janetKeysBridge = cap?.isNativePlatform && cap.Plugins ? cap.Plugins.JanetKeys ?? null : null;
  } catch {
    janetKeysBridge = null;
  }
  return janetKeysBridge;
}

/** 告诉原生：当前是否处于单词模式（只在单词模式内劫持音量键） */
function setNativeWordMode(active: boolean) {
  const bridge = getJanetKeysBridge();
  if (!bridge?.setWordMode) return;
  try {
    const ret = bridge.setWordMode({ active });
    // 不同 Capacitor 版本/注入方式下可能是 Promise，也可能同步返回
    if (ret && typeof (ret as Promise<void>).then === 'function') {
      void (ret as Promise<void>).catch(() => undefined);
    }
  } catch { /* ignore */ }
}

/** 拖动时只让词轨这一小块重渲染：否则每过一格都重渲染整个播放器（字幕上百行）→ 手感发涩 */
type WordRailStore = {
  get: () => WordRailState;
  set: (v: WordRailState) => void;
  subscribe: (cb: () => void) => () => void;
};

function createWordRailStore(): WordRailStore {
  let value: WordRailState = null;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set: (v) => {
      value = v;
      subs.forEach((f) => f());
    },
    subscribe: (cb) => {
      subs.add(cb);
      return () => { subs.delete(cb); };
    },
  };
}

function WordRail({ store }: { store: WordRailStore }) {
  const rail = useSyncExternalStore(store.subscribe, store.get, () => null);
  if (!rail) return null;
  const total = rail.words.length;
  const from = Math.max(0, rail.index - 4);
  const to = Math.min(total - 1, rail.index + 4);
  return (
    <div
      className="pointer-events-none absolute inset-x-4"
      style={{ bottom: 'calc(env(safe-area-inset-bottom) + 6.4rem)' }}
    >
      <div className="flex w-full items-center justify-center gap-1.5 overflow-hidden whitespace-nowrap rounded-full bg-black/92 px-3 py-1.5 shadow-xl ring-1 ring-white/12">
        {from > 0 && <span className="text-[12px] text-white/35">…</span>}
        {rail.words.slice(from, to + 1).map((w, k) => {
          const i = from + k;
          return (
            <span
              key={`${i}-${w.text}`}
              className={
                i === rail.index
                  ? 'rounded-md bg-accent px-2 py-0.5 text-[15px] font-medium text-white'
                  : i < rail.index
                    ? 'text-[13px] text-white/38'
                    : 'text-[13px] text-white/72'
              }
            >
              {w.text}
            </span>
          );
        })}
        {to < total - 1 && <span className="text-[12px] text-white/35">…</span>}
        <span className="ml-1 shrink-0 font-mono text-[10px] text-white/40">
          {rail.index + 1}/{total}
        </span>
      </div>
    </div>
  );
}

function approxSyllables(word: string): number {
  const w = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 1;
  const groups = w.match(/[aeiouy]+/g);
  return Math.max(1, groups ? groups.length : 1);
}

/** 把一句切成词，并把整句时长按音节权重分配给每个词 */
/** 去掉首尾标点/空白，但保留中文/日文（否则 CJK 词会被清空 → 读不出来） */
function cleanWordToken(raw: string): string {
  return String(raw || '').replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '');
}
function hasCJK(s: string): boolean {
  return /[\u3400-\u9fff\u3040-\u30ff]/.test(s);
}

function buildWordTimings(text: string, startMs: number, endMs: number): WordTiming[] {
  const raw = String(text || '').split(/\s+/).filter(Boolean);
  if (!raw.length) return [];
  const weights = raw.map((w) => approxSyllables(w));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const span = Math.max(300, endMs - startMs);
  let acc = 0;
  return raw.map((w, i) => {
    const st = startMs + (span * acc) / total;
    acc += weights[i];
    const en = startMs + (span * acc) / total;
    return {
      text: w,
      speak: cleanWordToken(w),
      startMs: Math.round(st),
      endMs: Math.round(en),
    };
  });
}

export function JanetPlayer({ media, episodes, initialCues, initialSavedWords, initialPositionMs, initialPlaybackRate, initialSubtitleOffsetMs, initialPreferences, initialCueIndex, initialRendition = null, initialQuality = null, initialPositionFromUrl = false, canEdit = false, user }: JanetPlayerProps) {
    const shellRef = useRef(null);
    const videoRef = useRef(null);
    const listContainerRef = useRef(null);
    /** 上次字幕列表的滚动位置：用于「下滑收起顶栏 / 上滑展开」 */ const lastListScrollRef = useRef(0);
    const cueRowRefs = useRef(new Map());
    /** 跟随状态机：用户接管滚动后不设定时器抢回（规则见 subtitle-follow.ts） */
    const [followDetached, setFollowDetached] = useState(false);
    const followDetachedRef = useRef(false);
    const centerActiveCueRef = useRef<((opts?: { smooth?: boolean }) => void) | null>(null);
    /** 供 rAF / 事件回调读取「渲染后的最新当前句」，避免闭包拿到旧下标 */
    const anchorCueIndexRef = useRef(-1);
    const initialTargetAppliedRef = useRef(false);
    /** 唯一真源：用户希望"播"还是"停"；自动循环/停顿都必须尊重它 */
    const transportRef = useRef<'playing' | 'paused'>('paused');
    /** 只由用户/锁屏控制写入的“想不想播”，不被系统暂停（切后台）覆盖 */
    const wantsPlayRef = useRef(false);
    /** 每次用户改意图 +1；过期的定时器直接作废 */
    const epochRef = useRef(0);
    /** 我们自己调用的 v.pause()（句间停顿/AB 停顿）不该被当成"用户暂停" */
    const expectPauseCountRef = useRef(0);
    const sentencePausingRef = useRef(false);
    const abPausingRef = useRef(false);
    /** 我们自己的平滑滚动期间，忽略 onScroll 里的"用户滚动"判断 */
    const programmaticScrollUntilRef = useRef(0);
    /** 最近一次 seek / 拖动进度条的时间：拖完后的第一次居中必须瞬时，不能平滑漂移 */
    const lastSeekAtRef = useRef(0);
    const lastCenterAtRef = useRef(0);
    /** 触摸起点 Y：只有真正上下滑动超过阈值才算"手动滚动" */
    const listTouchStartYRef = useRef<number | null>(null);
    const [cues, setCues] = useState(initialCues);
    const [savedWords, setSavedWords] = useState(()=>new Set(initialSavedWords.map((w)=>w.toLowerCase())));
    /** 生词飘卡：右上角队列（最多 3 张，其余排队；每张 2.6s 自动退场） */
    const [popCards, setPopCards] = useState<Array<{ id: number; word: string; gloss: string }>>([]);
    const popSeqRef = useRef(0);
    const popPendingRef = useRef<Array<{ id: number; word: string; gloss: string }>>([]);
    /** 同一个词 15s 内只飘一次（循环播放/回看同一句不刷屏） */
    const popSeenRef = useRef<Map<string, number>>(new Map());
    const popGlossRef = useRef<Map<string, string>>(new Map());
    /** 手动标记「我认识」的核心词（词头） */
    const [knownWords, setKnownWords] = useState<Set<string>>(()=>new Set());
    /** 当前目标词表（生词本抽屉里选，默认 3000） */
    const coreListRef = useRef<OxfordListId>('ox3000');
    const [examWords, setExamWords] = useState(()=>new Set());
    const [prefs, setPrefs] = useState({
        ...DEFAULT_PREFERENCES,
        ...initialPreferences
    });
    /** 跟随状态机的唯一入口：接管 / 恢复 / seek / 换集都走这里 */
    const dispatchFollow = useCallback((event: FollowEvent, enabled = prefs.autoCenter)=>{
        const next = reduceFollow({ enabled: Boolean(enabled), detached: followDetachedRef.current }, event);
        followDetachedRef.current = next.detached;
        setFollowDetached(next.detached);
        return next;
    }, [
        prefs.autoCenter
    ]);
    // Playback state
    const [isPlaying, setIsPlaying] = useState(false);
    const [isMuted, setIsMuted] = useState(false);
    const [currentMs, setCurrentMs] = useState(initialPositionMs);
    const [durationMs, setDurationMs] = useState((media.durationSec || 0) * 1000);
    const [playbackRate, setPlaybackRate] = useState(initialPlaybackRate || 1.0);
    const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
    const [netKBps, setNetKBps] = useState<number | null>(null);
    const [netMbps, setNetMbps] = useState<number | null>(null);
    const [bufferAhead, setBufferAhead] = useState<number | null>(null);
    const [offlineSrc, setOfflineSrc] = useState<string | null>(null);
    /** 在线卡顿时的一键离线提示：ask → prep(480p) → download → done */
    const [offlineHint, setOfflineHint] = useState<{ stage: 'ask' | 'prep' | 'download' | 'done' | 'error'; pct?: number } | null>(null);
    const offlineHintDismissedRef = useRef(false);
    const stallRef = useRef<{ count: number; firstAt: number }>({ count: 0, firstAt: 0 });
    /** 480p 就绪后换 src 时递增：强制浏览器重新取 302（?v= 只做缓存破坏） */
    const [streamVersion, setStreamVersion] = useState(0);
    /** 首帧是否就绪：未就绪时隐藏原生 <video>，避免 WebView 绘出巨大的默认播放图标 */
    const [frameReady, setFrameReady] = useState(false);
    const resumeAfterSwitchRef = useRef<{ time: number; playing: boolean; rate: number; toast?: string } | null>(null);
    /** 本次进入播放页是否已自动排过队：避免每次状态轮询都 POST */
    const renditionRequestedRef = useRef(false);
    useEffect(() => {
      setFrameReady(false);
    }, [media.id, offlineSrc, streamVersion]);
    const [rendition, setRendition] = useState<PlaybackRendition | null>(
      initialRendition ? { ...initialRendition, requestedBy: null } : null
    );
    const renditionRef = useRef<PlaybackRendition | null>(rendition);
    renditionRef.current = rendition;
    const [regenJob, setRegenJob] = useState<{ status: string; progress: number; message?: string | null } | null>(null);
    /** 只有「本次会话里从运行变为完成」才刷新，避免打开已完成任务的视频时无限 reload */
    const regenWasRunningRef = useRef(false);
    const videoOptimized = Boolean(
      videoDims && media.width && media.height &&
      (videoDims.w < media.width - 1 || videoDims.h < media.height - 1)
    );
    const renditionReady = Boolean(rendition?.status === 'done' && rendition.ready);
    /** 源本身 ≤480p：服务端直接给源，不需要等转码 */
    const sourceSmall = Boolean((media.height && media.height <= 480) || (media.width && media.width <= 480));
    const playingOffline = Boolean(offlineSrc);
    /** 公网播放只有 480p：没有缓存就必须等，不再回落原片 */
    const renditionPending = !playingOffline && !sourceSmall && !renditionReady;
    const renditionPct = Math.max(0, Math.min(100, Math.round(rendition?.progress ?? 0)));
    const renditionFailed = rendition?.status === 'error';
    const renditionRequester = rendition?.requestedBy?.name || null;
    const canPlaySrc = playingOffline || sourceSmall || renditionReady;
    const qualityLabel = playingOffline ? '离线' : renditionReady || sourceSmall ? '480p' : `转码 ${renditionPct}%`;
    const qualityHint = playingOffline
      ? '离线副本'
      : renditionReady || sourceSmall
        ? '公网播放固定 480p'
        : renditionFailed
          ? '转码排队失败，点画面里的重试'
          : `正在准备 480p · ${renditionPct}%`;
    const statusSource = playingOffline ? '离线' : '在线';
    const statusDims = videoDims ? `${videoDims.w}×${videoDims.h}` : '';
    const statusQuality = playingOffline ? '' : qualityLabel;
    const statusDot = playingOffline
      ? 'bg-amber-400'
      : renditionReady || sourceSmall
        ? 'bg-emerald-400'
        : 'bg-accent';
    // 320px 只放得下「在线 · 480p」或「转码 58%」，完整尺寸放在 tooltip
    const mobileStatus = playingOffline ? '离线' : renditionReady || sourceSmall ? '在线 · 480p' : `转码 ${renditionPct}%`;
    const statusTooltip = playingOffline
      ? '离线'
      : `${statusSource}${statusDims ? ` · ${statusDims}` : ''} · ${statusQuality}`;

    // 流地址：公网只给 480p，不再带 q=（?v= 仅做缓存破坏）
    const streamSrc = `/api/media/${encodeURIComponent(media.id)}/stream${
      streamVersion ? `?v=${streamVersion}` : ''
    }`;

    // 在线播放速度：优先用「缓冲增长 × 平均码率」估算实际拉流；没有 size 时退回浏览器 downlink 估值。
    useEffect(() => {
      if (playingOffline || !media.sizeBytes || !media.durationSec) {
        setNetKBps(null);
        setBufferAhead(null);
        return;
      }
      const ratio = videoOptimized && media.height && videoDims ? Math.min(1, videoDims.h / media.height) : 1;
      const avgBps = (media.sizeBytes / media.durationSec) * ratio * ratio;
      let lastEnd: number | null = null;
      let lastAt = 0;
      let lastGrowth = 0;
      const timer = window.setInterval(() => {
        const v = videoRef.current;
        if (!v || v.paused || !v.buffered.length) return;
        const end = v.buffered.end(v.buffered.length - 1);
        const now = performance.now();
        setBufferAhead(Math.max(0, end - v.currentTime));
        if (v.duration && Number.isFinite(v.duration) && end >= v.duration - 1) {
          setNetKBps(0);
          lastEnd = end;
          lastAt = now;
          return;
        }
        if (lastEnd !== null && end > lastEnd + 0.05) {
          const bytes = (end - lastEnd) * avgBps;
          const dt = Math.max(0.25, (now - lastAt) / 1000);
          setNetKBps(bytes / dt / 1024);
          lastGrowth = now;
        } else if (lastGrowth && now - lastGrowth > 5000) {
          setNetKBps(0);
        }
        lastEnd = end;
        lastAt = now;
      }, 1000);
      return () => window.clearInterval(timer);
    }, [playingOffline, media.sizeBytes, media.durationSec, media.height, videoOptimized, videoDims]);

    useEffect(() => {
      const conn = (navigator as Navigator & { connection?: { downlink?: number; addEventListener?: (t: string, cb: () => void) => void; removeEventListener?: (t: string, cb: () => void) => void } }).connection;
      if (!conn) return;
      const update = () => setNetMbps(typeof conn.downlink === 'number' ? conn.downlink : null);
      update();
      conn.addEventListener?.('change', update);
      return () => conn.removeEventListener?.('change', update);
    }, []);

    const speedLabel = playingOffline || !isPlaying
      ? null
      : netKBps != null
        ? netKBps <= 0
          ? bufferAhead != null && bufferAhead < 120
            ? `缓冲 ${Math.round(bufferAhead)}s`
            : '已缓冲'
          : netKBps >= 1024
            ? `≈ ${(netKBps / 1024).toFixed(1)} MB/s`
            : `≈ ${Math.round(netKBps)} KB/s`
        : netMbps != null
          ? `网络 ≈ ${netMbps} Mbps`
          : null;

    useEffect(() => {
      const v = videoRef.current;
      if (!v) return;
      const update = () => {
        if (v.videoWidth > 0 && v.videoHeight > 0) {
          setVideoDims((prev) => (prev && prev.w === v.videoWidth && prev.h === v.videoHeight ? prev : { w: v.videoWidth, h: v.videoHeight }));
        }
      };
      update();
      v.addEventListener('loadedmetadata', update);
      v.addEventListener('resize', update);
      return () => {
        v.removeEventListener('loadedmetadata', update);
        v.removeEventListener('resize', update);
      };
    }, [media.id]);

    // 480p 排队 / 进度轮询见下方「公网播放只给 480p」段落（需要 showToast，放在后面）

    // 字幕重生成进度（仅 owner/admin 有权限轮询）
    useEffect(() => {
      if (!canEdit) return;
      let alive = true;
      let timer: ReturnType<typeof setInterval> | null = null;
      let finishedReload: ReturnType<typeof setTimeout> | null = null;
      const load = async () => {
        try {
          const r = await fetch(`/api/media/${encodeURIComponent(media.id)}/subtitles/regen`);
          if (!r.ok) return;
          const d = await r.json();
          if (!alive) return;
          setRegenJob(d);
          if (d.status === 'queued' || d.status === 'running') regenWasRunningRef.current = true;
          if (d.status === 'done' && regenWasRunningRef.current) {
            regenWasRunningRef.current = false;
            if (timer) clearInterval(timer);
            showToast('双语字幕已重新生成，正在刷新…');
            finishedReload = setTimeout(() => window.location.reload(), 1500);
          }
        } catch { /* ignore */ }
      };
      void load();
      timer = setInterval(load, 3000);
      return () => {
        alive = false;
        if (timer) clearInterval(timer);
        if (finishedReload) clearTimeout(finishedReload);
      };
    }, [media.id, canEdit]);

    const startSubtitleRegen = async () => {
      if (!window.confirm('重新生成这一集的双语字幕？\n\n整片重新识别 + 翻译，约几分钟；旧字幕会自动备份。')) return;
      try {
        const r = await fetch(`/api/media/${encodeURIComponent(media.id)}/subtitles/regen`, { method: 'POST' });
        const d = await r.json();
        if (r.ok || r.status === 409) {
          regenWasRunningRef.current = true;
          setRegenJob({ status: d.status || 'queued', progress: d.progress || 0 });
          showToast('已加入字幕生成队列');
        } else {
          showToast(d.error || '提交失败');
        }
      } catch {
        showToast('提交失败');
      }
    };
    const [subtitleOffsetMs, setSubtitleOffsetMs] = useState(initialSubtitleOffsetMs || 0);
    const [videoError, setVideoError] = useState(null);
    /** 首帧未就绪且用户已请求播放：盖住视频区，隐藏中心播放键，避免两个状态叠加 */
    const showLoadingOverlay = !frameReady && !videoError && !renditionPending && isPlaying;
    const [isFullscreen, setIsFullscreen] = useState(false);
    // Study mode controls
    const [singleLoop, setSingleLoop] = useState(false);
    const [loopIteration, setLoopIteration] = useState(1);
    const [isSentencePausing, setIsSentencePausing] = useState(false);
    const sentencePauseTimerRef = useRef(null);
    const singleLoopLockRef = useRef(null);
    const [abRange, setAbRange] = useState(null);
    const [abLoopCount, setAbLoopCount] = useState(1);
    const [abModalOpen, setAbModalOpen] = useState(false);
    const [abPausing, setAbPausing] = useState(false);
    const abPauseTimerRef = useRef(null);
    const abSeekCooldownRef = useRef(0);
    const [abPendingStart, setAbPendingStart] = useState(null);
    const [skipSpace, setSkipSpace] = useState(false);
    const [collectOnly, setCollectOnly] = useState(false);
    const [filterMarkedInList, setFilterMarkedInList] = useState(false);
    // Layout & Panels
    const [drawerOpen, setDrawerOpen] = useState(true);
    /** 移动端顶栏浮层是否展开（收起后只看得到一条细提示） */ const [headerOpen, setHeaderOpen] = useState(true);
    /** 进入播放页后 2.8s 自动收起顶栏；用户手动展开/滚动后不再自动收起 */
    const headerAutoHideRef = useRef<number | null>(null);
    const headerTouchedRef = useRef(false);
    /** 移动端底栏「更多」底部弹层（跳过空白/遮挡板/声音/播放设置入口） */ const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  /** 字幕面板：<lg 时内容工具收进浮层 */ const [panelMenuOpen, setPanelMenuOpen] = useState(false);
    const [episodesOpen, setEpisodesOpen] = useState(false);
    const episodesOpenRef = useRef(false);
    episodesOpenRef.current = episodesOpen;
    // 首次进入（含切集）先给 2.8s 看完整标题+状态，然后退回只显示标题的胶囊
    useEffect(() => {
      if (typeof window === 'undefined') return;
      if (!window.matchMedia('(max-width: 767px)').matches) return;
      headerTouchedRef.current = false;
      setHeaderOpen(true);
      if (headerAutoHideRef.current) window.clearTimeout(headerAutoHideRef.current);
      headerAutoHideRef.current = window.setTimeout(() => {
        if (!headerTouchedRef.current && !episodesOpenRef.current) setHeaderOpen(false);
      }, 2800);
      return () => {
        if (headerAutoHideRef.current) window.clearTimeout(headerAutoHideRef.current);
      };
    }, [media.id]);
    const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [toolsOpen, setToolsOpen] = useState(false);
  const [patternOpen, setPatternOpen] = useState(false);
    const [examModalOpen, setExamModalOpen] = useState(false);
    // 返回手势：先关闭选集弹层/倍速菜单/更多弹层，再退回列表
    useBackClose(episodesOpen, () => setEpisodesOpen(false));
    useBackClose(speedMenuOpen, () => setSpeedMenuOpen(false));
    useBackClose(mobileMoreOpen, () => setMobileMoreOpen(false));
    // Esc 关闭「更多」底部弹层（桌面键盘 + 外接键盘场景）
    useEffect(() => {
      if (!mobileMoreOpen) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setMobileMoreOpen(false);
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }, [mobileMoreOpen]);
    const [editingNoteCue, setEditingNoteCue] = useState(null);
    const [savingNote, setSavingNote] = useState(false);
    const [showNoteOverlay, setShowNoteOverlay] = useState(false);
    // Shelter (硬字幕遮挡板)
    const [shelterOn, setShelterOn] = useState(false);
    const [shelterTopPct, setShelterTopPct] = useState(76);
    const [shelterHeightPct, setShelterHeightPct] = useState(18);
    const shelterDragRef = useRef(null);
    // Long press 2x speed
    const [longPress2x, setLongPress2x] = useState(false);
    const longPressTimerRef = useRef(null);
    const prevRateBeforeHoldRef = useRef(1.0);
    // Word Dictionary Popup
    const [wordPopup, setWordPopup] = useState(null);
    const wordPopupOpenRef = useRef(false);
    const suppressNextVideoClickRef = useRef(false);
    wordPopupOpenRef.current = Boolean(wordPopup);
    // App 壳离线源：已下载的资源优先播本地文件，否则保持在线流
    useEffect(()=>{
        let alive = true;
        const cap = typeof window !== 'undefined' ? window.Capacitor : null;
        const plugin = cap && cap.isNativePlatform && cap.Plugins ? cap.Plugins.JanetOffline : null;
        if (!plugin || !plugin.getVideoPath) return;
        plugin.getVideoPath({ mediaId: media.id }).then((r)=>{
            if (!alive) return;
            const p = r && r.path;
            if (!p) return;
            try { setOfflineSrc(cap.convertFileSrc(p)); } catch(e) {}
        }).catch(()=>{});
        return ()=>{ alive = false; };
    }, [media.id]);
    // 在线播放卡顿检测：App 内、在线、未下载、未忽略时提示“一键离线”
    useEffect(() => {
        const v = videoRef.current;
        if (!v || playingOffline || !isAppShell() || offlineHintDismissedRef.current) return;
        let longTimer: number | null = null;
        const ask = () => {
            if (offlineHintDismissedRef.current) return;
            setOfflineHint((cur) => cur ?? { stage: 'ask' });
        };
        const onWaiting = () => {
            const now = Date.now();
            const s = stallRef.current;
            if (!s.firstAt || now - s.firstAt > 90_000) { s.firstAt = now; s.count = 0; }
            s.count += 1;
            if (s.count >= 2) ask();
            if (longTimer) window.clearTimeout(longTimer);
            longTimer = window.setTimeout(() => {
                const vv = videoRef.current;
                if (vv && vv.readyState < 3 && !vv.paused) ask();
            }, 5000);
        };
        const onPlaying = () => {
            if (longTimer) { window.clearTimeout(longTimer); longTimer = null; }
        };
        v.addEventListener('waiting', onWaiting);
        v.addEventListener('stalled', onWaiting);
        v.addEventListener('playing', onPlaying);
        v.addEventListener('canplay', onPlaying);
        return () => {
            if (longTimer) window.clearTimeout(longTimer);
            v.removeEventListener('waiting', onWaiting);
            v.removeEventListener('stalled', onWaiting);
            v.removeEventListener('playing', onPlaying);
            v.removeEventListener('canplay', onPlaying);
        };
    }, [playingOffline, offlineHint]);

    const startOfflineDownload = useCallback(async () => {
        const plugin = getOfflinePlugin();
        if (!plugin) return;
        const needs480 = !sourceSmall && !(media.width && media.width <= 480) && !(media.height && media.height <= 480);
        setOfflineHint({ stage: 'prep', pct: 0 });
        const ready = await ensureRendition(media.id, needs480, (p) => setOfflineHint({ stage: 'prep', pct: p.progress }));
        if (!ready) { setOfflineHint({ stage: 'error' }); return; }

        setOfflineHint({ stage: 'download', pct: 0 });
        const unsub = subscribeProgress((e) => {
            if (e.mediaId !== media.id) return;
            if (e.status === 'done') setOfflineHint({ stage: 'download', pct: 100 });
            else if (e.status === 'error') setOfflineHint({ stage: 'error' });
            else setOfflineHint({ stage: 'download', pct: e.progress });
        });
        try {
            await plugin.download({
                mediaId: media.id,
                title: media.title,
                series: media.series,
                sizeBytes: media.sizeBytes,
                hasSubtitle: media.hasSubtitle,
            });
        } catch {
            /* 失败交给下面的本地文件检查 */
        }

        let local: string | null = null;
        for (let i = 0; i < 120 && !local; i++) {
            local = await localVideoSrc(media.id);
            if (!local) await new Promise((r) => setTimeout(r, 1000));
        }
        unsub();
        if (!local) { setOfflineHint({ stage: 'error' }); return; }

        const v = videoRef.current;
        resumeAfterSwitchRef.current = {
            time: v?.currentTime ?? 0,
            playing: Boolean(v && !v.paused),
            rate: v?.playbackRate ?? 1,
            toast: '已切换到离线播放',
        };
        setOfflineSrc(local);
        setOfflineHint(null);
    }, [media.id, media.title, media.series, media.sizeBytes, media.hasSubtitle, media.width, media.height, sourceSmall]);

    useEffect(()=>{
        const onDocPointerDown = (e)=>{
            if (!wordPopupOpenRef.current) return;
            const target = e.target;
            if (!target) return;
            if (target.closest('[data-word-popup="true"]')) return;
            if (target.closest('[data-word-token="true"]')) return;
            // Dismiss popup on any click outside the dictionary card & word tokens
            if (target.closest('video') || target.closest('[data-video-stage="true"]')) {
                suppressNextVideoClickRef.current = true;
                setTimeout(()=>{
                    suppressNextVideoClickRef.current = false;
                }, 400);
            }
            setWordPopup(null);
        };
        // 用 click 而不是 pointerdown：移动端滚动词幕列表时 pointerdown 会先触发，
        // 词卡会在用户还没读完时就被关掉
        document.addEventListener('click', onDocPointerDown, true);
        return ()=>document.removeEventListener('click', onDocPointerDown, true);
    }, []);
    const [toastMsg, setToastMsg] = useState(null);
    const toastTimerRef = useRef(null);
    const showToast = useCallback((msg)=>{
        setToastMsg(msg);
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(()=>setToastMsg(null), 2200);
    }, []);
    // Load exam highlight words when highlightExamTag changes
    useEffect(()=>{
        if (!prefs.highlightExamTag) {
            setExamWords(new Set());
            return;
        }
        let cancelled = false;
        fetch(`/api/dict/analyze?mediaId=${encodeURIComponent(media.id)}`).then((r)=>r.json()).then((data)=>{
            if (cancelled) return;
            const set = new Set();
            for (const w of data.words || []){
                if (w.examTypes.includes(prefs.highlightExamTag)) {
                    set.add(w.word.toLowerCase());
                }
            }
            setExamWords(set);
        }).catch(()=>{});
        return ()=>{
            cancelled = true;
        };
    }, [
        prefs.highlightExamTag,
        media.id
    ]);
    // Persist preference changes
    /** 串行化偏好写入：快速连点开关时，避免先发的请求后到、把最新状态覆盖掉 */
    const prefsSaveRef = useRef<Promise<unknown>>(Promise.resolve());
    const updatePrefs = useCallback((next)=>{
        setPrefs(next);
        // 未登录没有可写的账号：落到本机，至少刷新后不还原
        if (!user.isAuthenticated) {
            writeGuestPrefs(next);
            return;
        }
        const body = JSON.stringify(next);
        prefsSaveRef.current = prefsSaveRef.current
            .catch(()=>{})
            .then(()=>fetch('/api/preferences', {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json'
                },
                body
            }))
            .catch(()=>{});
    }, [
        user.isAuthenticated
    ]);
    /** 已标记「我认识」的核心词 + 目标词表（字幕标注用） */
    useEffect(()=>{
        try {
            coreListRef.current = window.localStorage.getItem('janet.oxford.list') === 'ox5000' ? 'ox5000' : 'ox3000';
        } catch { /* ignore */ }
        if (!user.isAuthenticated) return;
        let alive = true;
        void fetch('/api/words/known', { cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
                if (!alive || !Array.isArray(d?.words)) return;
                setKnownWords(new Set(d.words.map((w: string) => String(w).toLowerCase())));
            })
            .catch(() => { /* ignore */ });
        return () => { alive = false; };
    }, [user.isAuthenticated]);

    /**
     * 字幕标注：该词是否值得提示。
     * 只标 B1 及以上——A1/A2 太基础（the/and/go），全标等于整篇下划线，反而没有信息量。
     */
    const isCoreWord = useCallback((raw: string) => {
        const info = oxfordLookup(raw);
        if (!info) return false;
        const level = coreListRef.current === 'ox5000' ? info.level5000 : info.level3000;
        if (!level || level === 'a1' || level === 'a2') return false;
        return !knownWords.has(info.lemma);
    }, [knownWords]);

    const markKnown = useCallback((raw: string) => {
        const info = oxfordLookup(raw);
        if (!info) return;
        setKnownWords((prev) => new Set(prev).add(info.lemma));
        void fetch('/api/words/known', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ word: raw, known: true }),
        })
            .then((r) => {
                if (!r.ok) throw new Error(String(r.status));
                showToast(`已标记认识「${info.lemma}」`);
            })
            .catch(() => {
                setKnownWords((prev) => {
                    const next = new Set(prev);
                    next.delete(info.lemma);
                    return next;
                });
                showToast('标记失败，稍后重试');
            });
    }, []);

    /** 提前加载系统语音列表：第一次点词就有声音，不用等 voiceschanged */
    useEffect(()=>{
        warmUpVoices();
    }, []);
    /** 未登录：进入播放页时套用本机保存的播放偏好（登录用户由服务端 initialPreferences 提供） */
    useEffect(()=>{
        if (user.isAuthenticated) return;
        const guest = readGuestPrefs();
        if (guest) setPrefs((prev)=>({
            ...prev,
            ...guest
        }));
    }, [
        user.isAuthenticated
    ]);
    // Active cue calculation using subtitleOffsetMs
    const activeCueIndex = useMemo(()=>{
        if (cues.length === 0) return -1;
        const effective = currentMs - subtitleOffsetMs;
        // Binary search for last cue with startMs <= effective
        let lo = 0;
        let hi = cues.length - 1;
        let candidate = -1;
        while(lo <= hi){
            const mid = lo + hi >> 1;
            if (cues[mid].startMs <= effective) {
                candidate = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        if (candidate !== -1 && effective <= cues[candidate].endMs + 150) {
            return candidate;
        }
        return -1;
    }, [
        cues,
        currentMs,
        subtitleOffsetMs
    ]);
    const activeCue = activeCueIndex >= 0 ? cues[activeCueIndex] : null;
    // 句间空隙里 activeCueIndex 会是 -1：沿用上一句作为锚点，浮标/「回到当前句」才不会被空隙吞掉
    const anchorCueIndex = activeCueIndex >= 0 ? activeCueIndex : anchorCueIndexRef.current;
    anchorCueIndexRef.current = anchorCueIndex;
    const anchorCue = anchorCueIndex >= 0 ? cues[anchorCueIndex] : null;
    // Next upcoming cue index (for Pre/Next + SkipSpace)
    const nearestCueIndex = useMemo(()=>{
        if (cues.length === 0) return -1;
        if (activeCueIndex >= 0) return activeCueIndex;
        const effective = currentMs - subtitleOffsetMs;
        const idx = cues.findIndex((c)=>c.startMs >= effective);
        return idx === -1 ? cues.length - 1 : idx;
    }, [
        cues,
        activeCueIndex,
        currentMs,
        subtitleOffsetMs
    ]);
    // 换集/换媒体：倍速回到 1x（倍速是「当下的选择」，不该跟着视频走）
    useEffect(()=>{
        setPlaybackRate(1.0);
        dispatchFollow({ type: 'media-change' });
        initialTargetAppliedRef.current = false;
        setStreamVersion(0);
        resumeAfterSwitchRef.current = null;
    }, [
        media.id,
        dispatchFollow
    ]);
    // Sync video rate
    useEffect(()=>{
        const v = videoRef.current;
        if (!v) return;
        v.playbackRate = longPress2x ? 2.0 : playbackRate;
    }, [
        playbackRate,
        longPress2x
    ]);
    // Seek helper
    const seekToMs = useCallback((targetMs, autoPlay = true, opts: { attach?: boolean } = {})=>{
        const { attach = true } = opts;
        lastSeekAtRef.current = Date.now();
        const v = videoRef.current;
        if (!v) return;
        if (sentencePauseTimerRef.current) {
            clearTimeout(sentencePauseTimerRef.current);
            sentencePauseTimerRef.current = null;
            setIsSentencePausing(false);
        }
        const clampedSec = Math.max(0, (targetMs + subtitleOffsetMs) / 1000);
        v.currentTime = clampedSec;
        setCurrentMs(clampedSec * 1000);
        if (autoPlay && v.paused) {
            void v.play().catch(()=>{});
        }
        if (attach) {
            // 用户明确跳转 = 想听这里的音频，顺便恢复跟随
            dispatchFollow({ type: 'seek' });
            requestAnimationFrame(()=>centerActiveCueRef.current?.({ smooth: false }));
        }
    }, [
        subtitleOffsetMs,
        dispatchFollow
    ]);
    // Initial resume position / deep-link landing (?t= & ?cue=)
    useEffect(()=>{
        const v = videoRef.current;
        if (!v) return;
        initialTargetAppliedRef.current = false;
        const onLoadedMeta = ()=>{
            if (initialTargetAppliedRef.current) return;
            initialTargetAppliedRef.current = true;
            if (v.duration && Number.isFinite(v.duration)) {
                setDurationMs(Math.round(v.duration * 1000));
            }
            // cue 下标可能因字幕重建而错位：与 ?t= 相差过大时以 ?t= 为准
            const target = resolveInitialTarget({
                cues,
                cueIndex: initialCueIndex,
                subtitleTimeMs: initialPositionFromUrl ? initialPositionMs : null,
                savedVideoTimeMs: initialPositionFromUrl ? null : initialPositionMs,
                subtitleOffsetMs: initialSubtitleOffsetMs,
                durationMs: v.duration && Number.isFinite(v.duration) ? v.duration * 1000 : 0,
            });
            if (target.videoTimeMs > 0) {
                v.currentTime = target.videoTimeMs / 1000;
                setCurrentMs(target.videoTimeMs);
            }
            lastSeekAtRef.current = Date.now();
            dispatchFollow({ type: 'media-change' });
            // 自动播放：定位完成后再起播，避免从 0 开始闪一下
            if (v.paused && (!v.duration || v.currentTime < v.duration - 0.5)) {
                const p = v.play();
                if (p && typeof p.catch === 'function') {
                    p.catch(() => { /* 下面统一用「起播是否成功」判定，见 setTimeout */ });
                }
                // 部分浏览器不 reject 而是静默保持 paused：延迟检查一次，给可操作提示
                window.setTimeout(() => {
                    if (!v.paused || v.ended) return;
                    showToast('浏览器限制了自动播放，点一下画面开始');
                }, 1200);
            }
        };
        v.addEventListener('loadedmetadata', onLoadedMeta);
        // 命中缓存时 metadata 可能在本 effect 之前就绪，补一次
        if (v.readyState >= 1) onLoadedMeta();
        return ()=>v.removeEventListener('loadedmetadata', onLoadedMeta);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        media.id
    ]);
    const isAuthenticatedRef = useRef(user.isAuthenticated);
    /** 本次进入播放页是否经历过「等待 480p」：只有等过才在完成时提示「已切到 480p」 */
    const renditionWasPendingRef = useRef(false);
    useEffect(()=>{
        if (renditionPending) renditionWasPendingRef.current = true;
    }, [
        renditionPending
    ]);

    /** 换源后把进度/倍速/播放状态补回去；seeked 确认落地后才清空，防止浏览器把 currentTime 归零 */
    const applyPendingResume = useCallback(()=>{
        const resume = resumeAfterSwitchRef.current;
        const v = videoRef.current;
        if (!resume || !v) return;
        if (resume.rate && resume.rate !== 1 && v.playbackRate !== resume.rate) {
            try { v.playbackRate = resume.rate; } catch { /* ignore */ }
        }
        if (Math.abs(v.currentTime - resume.time) > 0.5) {
            try { v.currentTime = resume.time; } catch { /* ignore */ }
            setCurrentMs(resume.time * 1000);
        }
        if (resume.playing && v.paused) void v.play().catch(()=>{});
    }, []);

    /**
     * 公网播放只给 480p（没有「原画」入口）。
     *
     * 进入播放页 / 点播放：
     * 1. GET /rendition：已 done → 直接播 480p（无遮罩）
     * 2. 否则自动 POST 一次排队（服务端幂等：多人共享同一条 Duty 任务，不重复转码）
     * 3. 每 3s 轮询，进度单调不减；done 后自动换源播音并提示
     */
    useEffect(()=>{
        if (offlineSrc || sourceSmall) return;
        let alive = true;
        let timer: ReturnType<typeof setInterval> | null = null;

        const merge = (next: Partial<PlaybackRendition> | null) => {
            if (!alive || !next || typeof next.status !== 'string') return;
            setRendition((prev) => {
                const active = (s?: string) => s === 'queued' || s === 'dispatched' || s === 'running';
                const pct = Number(next.progress) || 0;
                // 同一轮任务里进度只增不减；重新排队（status 归零）时才允许回到 0
                const progress = active(next.status) && active(prev?.status) ? Math.max(prev?.progress ?? 0, pct) : pct;
                return {
                    status: next.status,
                    progress,
                    ready: Boolean(next.ready),
                    message: next.message ?? null,
                    requestedBy: next.requestedBy ?? prev?.requestedBy ?? null,
                    etaHint: next.etaHint ?? null
                };
            });
        };

        const read = async (): Promise<PlaybackRendition | null> => {
            try {
                const r = await fetch(`/api/media/${encodeURIComponent(media.id)}/rendition`, { cache: 'no-store' });
                if (!r.ok) return null;
                return (await r.json()) as PlaybackRendition;
            } catch {
                return null;
            }
        };

        const request = async () => {
            if (renditionRequestedRef.current) return;
            renditionRequestedRef.current = true;
            try {
                const r = await fetch(`/api/media/${encodeURIComponent(media.id)}/rendition`, { method: 'POST' });
                const d = (await r.json().catch(() => null)) as PlaybackRendition | null;
                if (d) merge(d);
            } catch {
                // 提交失败也继续轮询：下一轮 GET 会给出真实状态
            }
        };

        const tick = async () => {
            const d = await read();
            if (!alive || !d) return;
            merge(d);
            if (d.status === 'done' && d.ready && timer) {
                clearInterval(timer);
                timer = null;
            }
        };

        renditionRequestedRef.current = false;
        void (async () => {
            const first = await read();
            if (!alive) return;
            if (first) merge(first);
            const status = first?.status ?? 'none';
            if (status === 'done' && first?.ready) return;
            // 没记录 → 自动排队；排队失败（error）留给画面里的「重试」按钮，不自动重刷
            if (status !== 'error') void request();
            timer = setInterval(tick, 3000);
        })();

        return () => {
            alive = false;
            if (timer) clearInterval(timer);
        };
    }, [
        media.id,
        initialQuality,
        offlineSrc,
        sourceSmall
    ]);

    /** 等待转码时用户点「重试」：重新排队一次（服务端仍幂等，不会产生第二条 Duty 任务） */
    const retryRendition = useCallback(()=>{
        renditionRequestedRef.current = false;
        setRendition((prev)=>(prev ? { ...prev, status: 'queued', progress: 0, message: null } : prev));
        void fetch(`/api/media/${encodeURIComponent(media.id)}/rendition`, { method: 'POST' })
            .then((r)=>r.json())
            .then((d: PlaybackRendition)=>{ if (d?.status) setRendition({ ...d, progress: Number(d.progress) || 0 }); })
            .catch(()=>{ /* 忽略：轮询会补上状态 */ });
    }, [
        media.id
    ]);

    /** 480p 在本次会话里从「等待」变为就绪：自动起播 + 提示 */
    useEffect(()=>{
        if (!renditionReady) return;
        if (!renditionWasPendingRef.current) return;
        renditionWasPendingRef.current = false;
        showToast('已切到 480p');
        const v = videoRef.current;
        if (v) void v.play().catch(()=>{ /* 自动播放被拦时用户点一下即可 */ });
    }, [
        renditionReady,
        showToast
    ]);

    useEffect(()=>{
        isAuthenticatedRef.current = user.isAuthenticated;
    }, [
        user.isAuthenticated
    ]);
    // Progress autosave for authenticated Logto user
    const saveProgress = useCallback((posMs, durMs, keepalive = false)=>{
        if (!isAuthenticatedRef.current) return;
        void fetch(`/api/media/${encodeURIComponent(media.id)}/progress`, {
            method: 'PUT',
            keepalive,
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                positionMs: Math.round(posMs),
                durationMs: Math.round(durMs),
                playbackRate,
                subtitleOffsetMs
            })
        }).catch(()=>{});
    }, [
        media.id,
        playbackRate,
        subtitleOffsetMs
    ]);
    // Also save before page unload / navigation when authenticated
    useEffect(()=>{
        if (!user.isAuthenticated) return;
        // 离开/切后台：优先 sendBeacon（不阻塞导航，也不会被卸载打断）
        const beacon = ()=>{
            const v = videoRef.current;
            if (!v) return;
            const payload = JSON.stringify({
                positionMs: Math.round(v.currentTime * 1000),
                durationMs: Math.round((v.duration || 0) * 1000),
                playbackRate,
                subtitleOffsetMs
            });
            try {
                const blob = new Blob([payload], { type: 'application/json' });
                const ok = navigator.sendBeacon(`/api/media/${encodeURIComponent(media.id)}/progress`, blob);
                if (!ok) saveProgress(v.currentTime * 1000, (v.duration || 0) * 1000, true);
            } catch {
                saveProgress(v.currentTime * 1000, (v.duration || 0) * 1000, true);
            }
        };
        const onVisibility = ()=>{ if (document.visibilityState === 'hidden') beacon(); };
        window.addEventListener('beforeunload', beacon);
        window.addEventListener('pagehide', beacon);
        document.addEventListener('visibilitychange', onVisibility);
        return ()=>{
            window.removeEventListener('beforeunload', beacon);
            window.removeEventListener('pagehide', beacon);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [
        user.isAuthenticated,
        saveProgress
    ]);
    useEffect(()=>{
        if (!user.isAuthenticated) return;
        const timer = setInterval(()=>{
            const v = videoRef.current;
            if (v && !v.paused) {
                saveProgress(v.currentTime * 1000, (v.duration || 0) * 1000);
            }
        }, 5000);
        return ()=>clearInterval(timer);
    }, [
        user.isAuthenticated,
        saveProgress
    ]);
    // High-frequency animation loop for tight Single-Sentence Loop, A-B Repeat, SkipSpace, CollectOnly
    useEffect(()=>{
        let rafId = 0;
        const tick = ()=>{
            const v = videoRef.current;
            if (v && !v.paused) {
                const nowMs = v.currentTime * 1000;
                setCurrentMs(nowMs);
                const effMs = nowMs - subtitleOffsetMs;
                // 1. A-B Repeat (with maxLoops & pauseSec support)
                if (abRange && !abPausing && effMs >= abRange.endMs && Date.now() - abSeekCooldownRef.current > 350) {
                    abSeekCooldownRef.current = Date.now();
                    if (abRange.maxLoops > 0 && abLoopCount >= abRange.maxLoops) {
                        setAbRange(null);
                        setAbLoopCount(1);
                        v.pause();
                        showToast(`A-B 复读已完成 ${abRange.maxLoops} 遍`);
                    } else if (abRange.pauseSec > 0) {
                        if (!v.paused) { expectPauseCountRef.current += 1; v.pause(); }
                        setAbPausing(true);
                        abPausingRef.current = true;
                        const epochAtSchedule = epochRef.current;
                        abPauseTimerRef.current = setTimeout(()=>{
                            abPauseTimerRef.current = null;
                            if (epochRef.current !== epochAtSchedule || transportRef.current !== 'playing') {
                                setAbPausing(false);
                                abPausingRef.current = false;
                                return;
                            }
                            setAbPausing(false);
                            abPausingRef.current = false;
                            setAbLoopCount((n)=>n + 1);
                            v.currentTime = Math.max(0, (abRange.startMs + subtitleOffsetMs) / 1000);
                            void v.play().catch(()=>{});
                        }, abRange.pauseSec * 1000);
                    } else {
                        setAbLoopCount((n)=>n + 1);
                        v.currentTime = Math.max(0, (abRange.startMs + subtitleOffsetMs) / 1000);
                    }
                }
                // 2. Single-Sentence Loop (with optional pause between repetitions)
                if (singleLoop && cues.length > 0 && !isSentencePausing) {
                    const lockIdx = singleLoopLockRef.current !== null && cues[singleLoopLockRef.current] ? singleLoopLockRef.current : activeCueIndex;
                    if (lockIdx >= 0 && cues[lockIdx]) {
                        singleLoopLockRef.current = lockIdx;
                        const cue = cues[lockIdx];
                        // 句尾切点：ASR 的 cue 结尾普遍比真实停顿晚（实测中位 ~210ms，p90 380ms），
                        // 且 48% 的相邻句之间是 0ms 间隔 → 直接按 endMs 切会读进下一句 1–2 个音节。
                        // 间隔很小时提前 200ms 收；间隔足够大时留 60ms 余量，避免切掉尾音。
                        const nextCue = cues[lockIdx + 1];
                        const cueGap = nextCue ? nextCue.startMs - cue.endMs : 60_000;
                        const tailTrim = cueGap <= 120 ? 200 : 60;
                        const cutMs = Math.max(cue.startMs + 250, cue.endMs - tailTrim);
                        if (effMs >= cutMs) {
                            const repeatMax = prefs.singleLoopCount; // 0 = infinite
                            const advanceNext = ()=>{
                                if (repeatMax > 0 && loopIteration >= repeatMax) {
                                    const nextIdx = findNextPlayableCueIndex(cues, lockIdx, collectOnly);
                                    if (nextIdx !== -1) {
                                        singleLoopLockRef.current = nextIdx;
                                        setLoopIteration(1);
                                        v.currentTime = Math.max(0, (cues[nextIdx].startMs + subtitleOffsetMs) / 1000);
                                    } else {
                                        setLoopIteration(1);
                                        v.currentTime = Math.max(0, (cue.startMs + subtitleOffsetMs) / 1000);
                                    }
                                } else {
                                    setLoopIteration((n)=>n + 1);
                                    // 单词针只决定「这一次从哪开始」，句子读完仍回到句首
                                    v.currentTime = Math.max(0, (cue.startMs + subtitleOffsetMs) / 1000);
                                }
                            };
                            if (prefs.sentencePauseSec > 0) {
                                if (!v.paused) { expectPauseCountRef.current += 1; v.pause(); }
                                setIsSentencePausing(true);
                                sentencePausingRef.current = true;
                                const epochAtSchedule = epochRef.current;
                                sentencePauseTimerRef.current = setTimeout(()=>{
                                    sentencePauseTimerRef.current = null;
                                    // 用户在这段停顿里按了暂停/做了别的操作 → 本次自动续播作废
                                    if (epochRef.current !== epochAtSchedule || transportRef.current !== 'playing') {
                                        setIsSentencePausing(false);
                                        sentencePausingRef.current = false;
                                        return;
                                    }
                                    setIsSentencePausing(false);
                                    sentencePausingRef.current = false;
                                    advanceNext();
                                    void v.play().catch(()=>{});
                                }, prefs.sentencePauseSec * 1000);
                            } else {
                                advanceNext();
                            }
                        }
                    }
                }
                // 3. Collect-Only mode (when not in singleLoop)
                if (collectOnly && !singleLoop && cues.length > 0) {
                    const markedCues = cues.filter((c)=>c.isMarked);
                    if (markedCues.length > 0) {
                        const currentMarked = markedCues.find((c)=>effMs >= c.startMs - 150 && effMs <= c.endMs + 200);
                        if (!currentMarked) {
                            const nextMarked = markedCues.find((c)=>c.startMs > effMs) || markedCues[0];
                            v.currentTime = Math.max(0, (nextMarked.startMs + subtitleOffsetMs) / 1000);
                        }
                    }
                }
                // 4. Skip Space (跳过无字幕空白段 > 1.8s)
                if (skipSpace && !singleLoop && !abRange && !collectOnly && cues.length > 0 && activeCueIndex === -1) {
                    const nextCue = cues.find((c)=>c.startMs > effMs);
                    if (nextCue && nextCue.startMs - effMs > 1800) {
                        v.currentTime = Math.max(0, (nextCue.startMs - 250 + subtitleOffsetMs) / 1000);
                    }
                }
            }
            rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
        return ()=>cancelAnimationFrame(rafId);
    }, [
        abLoopCount,
        abPausing,
        abRange,
        activeCueIndex,
        collectOnly,
        cues,
        isSentencePausing,
        loopIteration,
        prefs.sentencePauseSec,
        prefs.singleLoopCount,
        showToast,
        singleLoop,
        skipSpace,
        subtitleOffsetMs
    ]);
    // Auto-center active subtitle row in right panel (ivKeepCenter)
    const prefersReducedMotion = useCallback(()=>{
        if (typeof window === 'undefined' || !window.matchMedia) return false;
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }, []);

    /**
     * 跟随滚动：只在当前句离开「舒适带」时动，目标放在视口 42%；
     * 远距离/刚 seek 用瞬时，避免平滑滚动飞几屏。
     * 行位置用 getBoundingClientRect 现量（content-visibility 会让 offsetTop 漂移），
     * 瞬时滚动后再量一次做两段式校正。
     */
    const centerActiveCue = useCallback((opts: { smooth?: boolean; retry?: number; index?: number } = {})=>{
        const { smooth = true, retry = 30 } = opts;
        // 用 ref 里的最新下标：seek 后的 rAF 在 React 提交之后才执行，闭包里的旧值会定位到上一句
        const index = opts.index ?? anchorCueIndexRef.current;
        const container = listContainerRef.current;
        const row = cueRowRefs.current.get(index);
        if (!container || !row) {
            // 行还没挂上（抽屉刚打开/筛选重建/换集）→ 下一帧再试
            if (retry > 0) requestAnimationFrame(()=>centerActiveCue({ smooth, retry: retry - 1, index }));
            return;
        }
        const measure = ()=>{
            const cRect = container.getBoundingClientRect();
            const rRect = row.getBoundingClientRect();
            return {
                rowTop: rRect.top - cRect.top + container.scrollTop,
                rowHeight: rRect.height || row.offsetHeight || 48
            };
        };
        const metrics = {
            ...measure(),
            scrollTop: container.scrollTop,
            viewportHeight: container.clientHeight,
            scrollHeight: container.scrollHeight,
            reducedMotion: prefersReducedMotion(),
            justSought: Date.now() - lastSeekAtRef.current < 900
        };
        const plan = computeFollowScroll(metrics);
        if (!plan) return;
        if (!smooth) plan.behavior = 'auto';
        lastCenterAtRef.current = Date.now();
        programmaticScrollUntilRef.current = Date.now() + (plan.behavior === 'auto' ? 350 : 1200);
        container.scrollTo({ top: plan.top, behavior: plan.behavior });
        if (plan.behavior === 'auto') {
            requestAnimationFrame(()=>{
                const m2 = {
                    ...measure(),
                    scrollTop: container.scrollTop,
                    viewportHeight: container.clientHeight,
                    scrollHeight: container.scrollHeight,
                    reducedMotion: true
                };
                const plan2 = computeFollowScroll(m2);
                if (plan2 && Math.abs(plan2.top - container.scrollTop) > 2) {
                    container.scrollTop = plan2.top;
                }
            });
        }
    }, [
        prefersReducedMotion
    ]);
    centerActiveCueRef.current = centerActiveCue;

    /** 用户接管滚动（滚轮/触摸/滚动条/键盘/选中文字）——只标记，不抢回 */
    const detachFollow = useCallback(()=>{
        dispatchFollow({ type: 'user-intent' });
    }, [
        dispatchFollow
    ]);

    useEffect(()=>{
        if (!prefs.autoCenter || followDetached) return;
        if (anchorCueIndex < 0) return;
        centerActiveCue({ smooth: true });
    }, [
        activeCueIndex,
        anchorCueIndex,
        prefs.autoCenter,
        followDetached,
        centerActiveCue
    ]);
    // 列表内容/容器变化（筛选、展开、抽屉打开）后行节点会重建，需要重新对齐一次
    useEffect(()=>{
        if (!prefs.autoCenter || followDetached) return;
        centerActiveCue({ smooth: false });
    }, [
        cues.length,
        filterMarkedInList,
        drawerOpen,
        prefs.autoCenter,
        followDetached,
        centerActiveCue
    ]);
    // 容器尺寸变化（手机地址栏收起、横竖屏切换、跟读模式开关、右侧抽屉开合）
    // 会让原来的居中位置失效，需要按新视口重新对齐一次
    useEffect(()=>{
        const el = listContainerRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        let lastH = el.clientHeight;
        let lastW = el.clientWidth;
        const ro = new ResizeObserver(()=>{
            if (Math.abs(el.clientHeight - lastH) < 4 && Math.abs(el.clientWidth - lastW) < 4) return;
            lastH = el.clientHeight;
            lastW = el.clientWidth;
            if (!prefs.autoCenter || followDetachedRef.current) return;
            if (anchorCueIndexRef.current < 0) return;
            centerActiveCue({ smooth: false });
        });
        ro.observe(el);
        return ()=>ro.disconnect();
    }, [
        drawerOpen,
        prefs.autoCenter,
        centerActiveCue
    ]);
    // 选中文字（准备复制）也要接管：否则选区会被自动滚动带走
    useEffect(()=>{
        if (typeof document === 'undefined') return;
        const onSelectionChange = ()=>{
            if (!prefs.autoCenter || followDetachedRef.current) return;
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
            const container = listContainerRef.current;
            if (!container) return;
            const node = sel.getRangeAt(0).commonAncestorContainer;
            if (node && container.contains(node.nodeType === 1 ? node : node.parentNode)) {
                detachFollow();
            }
        };
        document.addEventListener('selectionchange', onSelectionChange);
        return ()=>document.removeEventListener('selectionchange', onSelectionChange);
    }, [
        prefs.autoCenter,
        detachFollow
    ]);

    /** 用户改播放意图：立刻作废所有挂起的自动续播 */
    const setTransport = useCallback((next: 'playing' | 'paused')=>{
        transportRef.current = next;
        wantsPlayRef.current = next === 'playing';
        epochRef.current += 1;
        if (sentencePauseTimerRef.current) { window.clearTimeout(sentencePauseTimerRef.current); sentencePauseTimerRef.current = null; }
        if (abPauseTimerRef.current) { window.clearTimeout(abPauseTimerRef.current); abPauseTimerRef.current = null; }
        setIsSentencePausing(false);
        setAbPausing(false);
        sentencePausingRef.current = false;
        abPausingRef.current = false;
        const v = videoRef.current;
        if (!v) return;
        if (next === 'playing') {
            if (v.paused) void v.play().catch(()=>{});
        } else if (!v.paused) {
            expectPauseCountRef.current += 1;
            v.pause();
        }
    }, []);

    // 原生事件同步：耳机/系统媒体键暂停时，也要让自动循环停下
    useEffect(() => {
        const v = videoRef.current;
        if (!v) return undefined;
        const onPlay = () => {
            wantsPlayRef.current = true;
            learnRef.current?.track('play');
            if (transportRef.current !== 'playing') {
                transportRef.current = 'playing';
                epochRef.current += 1;
            }
        };
        const onPause = () => {
            if (expectPauseCountRef.current > 0) {
                expectPauseCountRef.current -= 1;
                return;
            }
            if (transportRef.current === 'paused') return;
            learnRef.current?.track('pause');
            transportRef.current = 'paused';
            epochRef.current += 1;
            if (sentencePauseTimerRef.current) { window.clearTimeout(sentencePauseTimerRef.current); sentencePauseTimerRef.current = null; }
            if (abPauseTimerRef.current) { window.clearTimeout(abPauseTimerRef.current); abPauseTimerRef.current = null; }
            setIsSentencePausing(false);
            setAbPausing(false);
            sentencePausingRef.current = false;
            abPausingRef.current = false;
        };
        const onSeeked = () => {
            const el = videoRef.current;
            if (!el) return;
            // 跟读模式内部会按句 seek，2 秒内/位移 <1s 的连续 seek 不单独记，避免刷爆事件表
            const now = Date.now();
            const pos = Math.round(el.currentTime * 1000);
            if (now - lastSeekTrackRef.current < 2000) return;
            if (Math.abs(pos - lastSeekPosRef.current) < 1000) return;
            lastSeekTrackRef.current = now;
            lastSeekPosRef.current = pos;
            learnRef.current?.track('seek', { posMs: pos });
        };
        v.addEventListener('play', onPlay);
        v.addEventListener('pause', onPause);
        v.addEventListener('seeked', onSeeked);
        return () => {
            v.removeEventListener('play', onPlay);
            v.removeEventListener('pause', onPause);
            v.removeEventListener('seeked', onSeeked);
        };
    }, [media.id]);

    const togglePlay = useCallback(()=>{
        const v = videoRef.current;
        if (!v) return;
        if (v.paused) {
            // 正在"句间停顿/AB 停顿"时点一下：表达的是"别自动接着播"，而不是"现在播"
            if (sentencePausingRef.current || abPausingRef.current) {
                setTransport('paused');
                return;
            }
            setTransport('playing');
        } else {
            setTransport('paused');
        }
    }, [setTransport]);
    const jumpPrevCue = useCallback(()=>{
        if (cues.length === 0) return;
        const v = videoRef.current;
        const nowMs = v ? v.currentTime * 1000 : currentMs;
        const idxNow = cues.findIndex((c) => nowMs < c.endMs - 40);
        const baseIdx = idxNow >= 0 ? idxNow : (singleLoopLockRef.current ?? nearestCueIndex);
        const targetIdx = findPrevPlayableCueIndex(cues, baseIdx, collectOnly);
        if (targetIdx !== -1) {
            singleLoopLockRef.current = targetIdx;
            setLoopIteration(1);
            setTransport('playing');
            seekToMs(cues[targetIdx].startMs, true);
        }
    }, [
        cues,
        nearestCueIndex,
        currentMs,
        collectOnly,
        seekToMs
    ]);
    const jumpNextCue = useCallback(()=>{
        if (cues.length === 0) return;
        // 基准用真实播放头：连续快速滑动时 nearestCueIndex 还停留在上一句，会跳不动
        const v = videoRef.current;
        const nowMs = v ? v.currentTime * 1000 : currentMs;
        const idxNow = cues.findIndex((c) => nowMs < c.endMs - 40);
        const baseIdx = idxNow >= 0 ? idxNow : (singleLoopLockRef.current ?? nearestCueIndex);
        const targetIdx = findNextPlayableCueIndex(cues, baseIdx, collectOnly);
        if (targetIdx !== -1) {
            singleLoopLockRef.current = targetIdx;
            setLoopIteration(1);
            setTransport('playing');
            seekToMs(cues[targetIdx].startMs, true);
        }
    }, [
        cues,
        nearestCueIndex,
        currentMs,
        collectOnly,
        seekToMs
    ]);
    const cycleSubtitleMode = useCallback(()=>{
        const order = [
            'bilingual',
            'primary',
            'secondary',
            'hidden'
        ];
        const labels = {
            bilingual: '双语字幕',
            primary: '仅主字幕 (英文)',
            secondary: '仅译文 (中文)',
            hidden: '隐藏字幕'
        };
        const next = order[(order.indexOf(prefs.subtitleMode) + 1) % order.length];
        updatePrefs({
            ...prefs,
            subtitleMode: next
        });
        showToast(`字幕模式：${labels[next]}`);
    }, [
        prefs,
        updatePrefs,
        showToast
    ]);
    const handleToggleSingleLoop = useCallback(()=>{
        setSingleLoop((prev)=>{
            const next = !prev;
            if (next) {
                singleLoopLockRef.current = nearestCueIndex >= 0 ? nearestCueIndex : 0;
                setLoopIteration(1);
                // 两种复读模式互斥：开启逐句就关掉 A-B，否则 A-B 永远到不了终点
                setAbRange(null);
                setAbLoopCount(1);
                setAbPendingStart(null);
                showToast('已开启逐句复读');
            } else {
                singleLoopLockRef.current = null;
                if (sentencePauseTimerRef.current) {
                    clearTimeout(sentencePauseTimerRef.current);
                    setIsSentencePausing(false);
                }
                showToast('已关闭逐句复读');
            }
            return next;
        });
    }, [
        nearestCueIndex,
        showToast
    ]);
    const handleToggleCollectOnly = useCallback(()=>{
        const markedCount = cues.filter((c)=>c.isMarked).length;
        if (!collectOnly && markedCount === 0) {
            showToast('暂无收藏句，请先在字幕右侧点星标收藏句子');
            return;
        }
        setCollectOnly((v)=>{
            const next = !v;
            showToast(next ? `只看收藏句 (${markedCount} 句)` : '已恢复全部句子播放');
            return next;
        });
    }, [
        collectOnly,
        cues,
        showToast
    ]);
    // Handle clicking any word in overlay or list
    const handleWordClick = useCallback((rawWord, cue, rect)=>{
        learnRef.current?.track('lookup', {
            cueIndex: cue?.index ?? null,
            payload: { word: cleanWordToken(rawWord) || String(rawWord).toLowerCase() },
        });
        const v = videoRef.current;
        if (prefs.tabPause && v && !v.paused) {
            v.pause();
        }
        setWordPopup({
            rawWord,
            mediaId: media.id,
            mediaTitle: media.title,
            cueIndex: cue?.index ?? Math.max(0, activeCueIndex),
            cueStartMs: cue?.startMs ?? Math.round(currentMs),
            cueText: cue?.primaryText || '',
            cueTrans: cue?.secondaryText || '',
            anchorRect: rect ? {
                left: rect.left,
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
                width: rect.width,
                height: rect.height
            } : undefined
        });
    }, [
        prefs.tabPause,
        media.id,
        media.title,
        activeCueIndex,
        currentMs
    ]);
    // Toggle star mark on a subtitle cue
    const handleToggleMarkCue = useCallback(async (cue)=>{
        if (!user.isAuthenticated) {
            goSignIn();
            return;
        }
        const nextMarked = !cue.isMarked;
        if (nextMarked) learnRef.current?.track('note', { cueIndex: cue.index });
        setCues((prev)=>prev.map((c)=>c.index === cue.index ? {
                    ...c,
                    isMarked: nextMarked
                } : c));
        await fetch(`/api/media/${encodeURIComponent(media.id)}/marks`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                cueIndex: cue.index,
                startMs: cue.startMs,
                endMs: cue.endMs,
                primaryText: cue.primaryText,
                secondaryText: cue.secondaryText,
                isMarked: nextMarked,
                noteText: cue.noteText ?? null
            })
        });
        showToast(nextMarked ? '已收藏该句' : '已取消句收藏');
    }, [
        user.isAuthenticated,
        media.id,
        showToast
    ]);
    const handleSaveNote = async (cue, isMarked, noteText)=>{
        if (!user.isAuthenticated) {
            goSignIn();
            return;
        }
        setSavingNote(true);
        try {
            const resp = await fetch(`/api/media/${encodeURIComponent(media.id)}/marks`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    cueIndex: cue.index,
                    startMs: cue.startMs,
                    endMs: cue.endMs,
                    primaryText: cue.primaryText,
                    secondaryText: cue.secondaryText,
                    isMarked,
                    noteText
                })
            });
            if (resp.ok) {
                const cleanNote = noteText.trim() || null;
                setCues((prev)=>prev.map((c)=>c.index === cue.index ? {
                            ...c,
                            isMarked,
                            noteText: cleanNote
                        } : c));
                setEditingNoteCue(null);
                showToast('笔记已保存');
            }
        } finally{
            setSavingNote(false);
        }
    };
    // Handle cue A-B selection
    const handlePickCueForAB = useCallback((cue)=>{
        if (!abPendingStart) {
            setAbPendingStart(cue);
            showToast(`已设 A 点 (#${cue.index + 1})，请再点选 B 点句子`);
            return;
        }
        const startCue = abPendingStart.startMs <= cue.startMs ? abPendingStart : cue;
        const endCue = abPendingStart.startMs <= cue.startMs ? cue : abPendingStart;
        setAbRange({
            startMs: startCue.startMs,
            endMs: endCue.endMs,
            label: startCue.index === endCue.index ? `#${startCue.index + 1}` : `#${startCue.index + 1}~#${endCue.index + 1}`,
            maxLoops: 0,
            pauseSec: 0
        });
        setAbLoopCount(1);
        setAbPendingStart(null);
        seekToMs(startCue.startMs, true);
        showToast(`已开启 A-B 复读 (#${startCue.index + 1} ~ #${endCue.index + 1})`);
    }, [
        abPendingStart,
        seekToMs,
        showToast
    ]);

const handleToggleABButton = useCallback(() => {
    setAbModalOpen(true);
  }, []);

  // Fullscreen handler on whole Pad split shell
  const toggleFullscreen = useCallback(() => {
    const el = shellRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      void el.requestFullscreen?.().catch(() => {});
    } else {
      void document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        jumpPrevCue();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        jumpNextCue();
      } else if (e.key === 'r' || e.key === 'R') {
        handleToggleSingleLoop();
      } else if (e.key === 'v' || e.key === 'V') {
        cycleSubtitleMode();
      } else if (e.key === 's' || e.key === 'S') {
        setShelterOn((s) => !s);
      } else if (e.key === 'Escape') {
        setWordPopup(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, jumpPrevCue, jumpNextCue, handleToggleSingleLoop, cycleSubtitleMode]);

  // Shelter drag handler
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!shelterDragRef.current) return;
      const dy = e.clientY - shelterDragRef.current.startY;
      const containerH = videoRef.current?.parentElement?.clientHeight || 400;
      const deltaPct = (dy / containerH) * 100;
      setShelterTopPct(Math.max(5, Math.min(92 - shelterHeightPct, shelterDragRef.current.startTop + deltaPct)));
    };
    const onUp = () => {
      shelterDragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [shelterHeightPct]);

  // Displayed cues in right panel
  const visibleCues = useMemo(() => {
    if (!filterMarkedInList) return cues;
    return cues.filter((c) => c.isMarked || Boolean(c.noteText));
  }, [cues, filterMarkedInList]);

  /** ===== 列表窗口化 =====
   * 整片 200+ 句全量服务端渲染会产出 1.46MB HTML 与上千个内联 SVG。
   * 这里只挂载「活跃句所在档 ±1 档」的行（最多 48 句，按 CUE_WINDOW_BLOCK 分档）：
   * 播放推进/深链落点跨档时按活跃句重算，用户还可以用顶部/底部按钮手动追加。
   * 行 key 与 data-cue-index 仍是原始句号，所以 seek、深链、只显示收藏句（filterMarkedInList）语义都不变。
   */
  const [cueWindowRange, setCueWindowRange] = useState<{ start: number; end: number } | null>(null);
  const [cueWindowPin, setCueWindowPin] = useState<{ start: number; end: number } | null>(null);
  /** 首屏（SSR + 水合）非活跃行不挂快捷操作图标，水合后再补——避免首屏多出上千个 SVG */
  const [cueActionsReady, setCueActionsReady] = useState(false);
  const cueWindow = useMemo(() => {
    const total = visibleCues.length;
    if (total === 0) return { start: 0, end: 0, total: 0 };
    // 活跃句 → 上一次活跃句（句间空隙）→ 深链目标句 → 下一条即将播放的句子
    const anchorIndex =
      activeCueIndex >= 0
        ? activeCueIndex
        : anchorCueIndex >= 0
          ? anchorCueIndex
          : initialCueIndex != null && initialCueIndex >= 0
            ? initialCueIndex
            : nearestCueIndex;
    // 用「可见列表位置」定位：只显示收藏句时活跃句可能不在列表里，退到下一条可见句
    let anchorPos = visibleCues.findIndex((c) => c.index >= anchorIndex);
    if (anchorPos === -1) anchorPos = total - 1;
    // 按 CUE_WINDOW_BLOCK 分档：活跃句在第 N 档时保留 N-1..N+1 档（最多 48 行）。
    // 分档而不是逐句平移，是为了让窗口只在跨档时变一次，避免每句都增删行导致列表抖动。
    const block = Math.floor(anchorPos / CUE_WINDOW_BLOCK) * CUE_WINDOW_BLOCK;
    let start = Math.max(0, block - CUE_WINDOW_BLOCK);
    let end = Math.min(total, block + CUE_WINDOW_BLOCK * 2);
    // 手动展开的区间只在仍包住活跃句时生效，避免两边无限并集
    let rangeApplied = false;
    if (cueWindowRange && anchorPos >= cueWindowRange.start && anchorPos < cueWindowRange.end) {
      start = Math.min(start, cueWindowRange.start);
      end = Math.max(end, cueWindowRange.end);
      rangeApplied = true;
    }
    // 用户接管滚动后冻结窗口：播放推进只向后扩，不把正在读的行换掉
    if (cueWindowPin) {
      start = Math.min(start, cueWindowPin.start);
      end = Math.max(end, cueWindowPin.end);
    }
    return { start, end: Math.min(end, total), total, rangeApplied };
  }, [
    visibleCues,
    activeCueIndex,
    anchorCueIndex,
    initialCueIndex,
    nearestCueIndex,
    cueWindowRange,
    cueWindowPin
  ]);

  // 换集 / 切换「仅收藏」/ 字幕重建：手动展开作废，回到活跃句窗口
  useEffect(() => {
    setCueWindowRange(null);
  }, [media.id, filterMarkedInList, cues.length]);

  // 水合完成后再给非活跃行补快捷操作（SSR 首屏不含这些图标）
  useEffect(() => {
    setCueActionsReady(true);
  }, []);

  // 接管滚动期间冻结窗口边界；恢复跟随后解冻，窗口重新跟住活跃句
  useEffect(() => {
    if (!followDetached) {
      setCueWindowPin(null);
      return;
    }
    setCueWindowPin((prev) => prev ?? { start: cueWindow.start, end: cueWindow.end });
  }, [followDetached, cueWindow.start, cueWindow.end]);

  const growCueWindow = useCallback((edge: 'top' | 'bottom') => {
    // 以当前「生效窗口」为基线；过期的手动区间不参与，避免把旧范围复活
    setCueWindowRange((prev) => {
      const start = prev && cueWindow.rangeApplied ? Math.min(prev.start, cueWindow.start) : cueWindow.start;
      const end = prev && cueWindow.rangeApplied ? Math.max(prev.end, cueWindow.end) : cueWindow.end;
      if (edge === 'top') return { start: Math.max(0, start - CUE_WINDOW_STEP), end };
      return { start, end: Math.min(cueWindow.total, end + CUE_WINDOW_STEP) };
    });
  }, [
    cueWindow.start,
    cueWindow.end,
    cueWindow.total,
    cueWindow.rangeApplied
  ]);

  // 窗口换档后行节点会重建：跟随状态下再对一次，避免定位落在还没挂载的行上
  const cueWindowKey = `${cueWindow.start}-${cueWindow.end}`;
  useEffect(() => {
    if (!prefs.autoCenter || followDetached) return;
    if (anchorCueIndex < 0) return;
    centerActiveCue({ smooth: true });
  }, [cueWindowKey, prefs.autoCenter, followDetached, anchorCueIndex, centerActiveCue]);

  /** 上下哨兵：滚到接近边界自动补一屏（按钮保留作兜底） */
  const cueTopRef = useRef<HTMLButtonElement | null>(null);
  const cueBottomRef = useRef<HTMLButtonElement | null>(null);
  const cueTopAnchorRef = useRef<number | null>(null);
  const growTopWithAnchor = useCallback(() => {
    const el = listContainerRef.current;
    cueTopAnchorRef.current = el ? el.scrollHeight : null;
    growCueWindow('top');
  }, [growCueWindow]);
  useEffect(() => {
    const el = listContainerRef.current;
    const anchor = cueTopAnchorRef.current;
    if (anchor == null || !el) return;
    const delta = el.scrollHeight - anchor;
    if (delta > 0) el.scrollTop += delta; // 顶部补行时保持视觉位置不跳
    cueTopAnchorRef.current = null;
  }, [cueWindow.start]);

  useEffect(() => {
    const root = listContainerRef.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (entry.target === cueBottomRef.current) growCueWindow('bottom');
          else if (entry.target === cueTopRef.current) growTopWithAnchor();
        }
      },
      { root, rootMargin: '320px 0px' }
    );
    if (cueTopRef.current) io.observe(cueTopRef.current);
    if (cueBottomRef.current) io.observe(cueBottomRef.current);
    return () => io.disconnect();
  }, [cueWindow.start, cueWindow.end, cueWindow.total, growCueWindow, growTopWithAnchor]);

  const subtitlePositionClass =
    prefs.subtitlePosition === 'top'
      ? 'top-14'
      : prefs.subtitlePosition === 'middle'
        ? 'top-1/2 -translate-y-1/2'
        : 'bottom-4';

  const markedCount = useMemo(() => cues.filter((c) => c.isMarked).length, [cues]);






  /** ===== 跟读模式：透明遮罩层 + 上下滑切速（增量功能） ===== */
  // 初始固定 false，挂载后再读 localStorage——避免 SSR/客户端首帧不一致（React #418）
  /** 后台播放：<video> 在 App 切后台/锁屏时会被系统暂停，但 <audio> 能继续播。
   * 页面隐藏时把声音接力到同源 <audio>，回来再把进度交回 <video>。
   *
   * 2026-12-02 修复：原实现 `play()` 后**立刻** pause 视频，一旦音频被拦/加载失败，
   * 视频也被停掉 → 表现为「切后台就没声，回前台也不自动播」。
   * 现在：音频真的开始播才停视频；失败则保持视频；回前台无论有没有接力都自动续播。 */
  const bgAudioRef = useRef<HTMLAudioElement | null>(null);
  const bgHandoffRef = useRef(false);
  const bgCbRef = useRef<{ enter: () => void; exit: () => void; reset: () => void }>({
    enter: () => {},
    exit: () => {},
    reset: () => {},
  });

  /** 诊断：console + 一次性 GET（Pod 日志里可查），定位「切后台到底走到哪一步」 */
  const bgLog = useCallback((stage: string, detail?: unknown) => {
    console.info('[bg]', stage, detail ?? '');
    try {
      const text = typeof detail === 'string' ? detail : JSON.stringify(detail ?? '');
      const q = new URLSearchParams({ s: stage, d: text.slice(0, 120) });
      void fetch(`/api/bg-probe?${q.toString()}`, { keepalive: true }).catch(() => undefined);
    } catch { /* ignore */ }
  }, []);

  const enterBackgroundAudio = useCallback(() => {
    const v = videoRef.current;
    if (!v || !v.currentSrc) { bgLog('skip', 'no-video'); return; }
    if (bgHandoffRef.current) return;
    if (!wantsPlayRef.current) { bgLog('skip', 'not-wanted'); return; }
    // 离线副本走 capacitor:// / file://，也允许接力
    if (!/^(https?:|blob:|capacitor:|file:)/.test(v.currentSrc)) { bgLog('skip', 'scheme'); return; }
    let a = bgAudioRef.current;
    if (!a) {
      a = new Audio();
      a.preload = 'auto';
      bgAudioRef.current = a;
    }
    a.src = v.currentSrc;
    a.playbackRate = v.playbackRate;
    a.volume = v.volume;
    try { a.currentTime = v.currentTime; } catch { /* ignore */ }

    // 锁屏 / 通知栏 / 车机：有 MediaSession 才像「正在播放的媒体」，系统也更愿意保留进程
    try {
      const ms = (navigator as unknown as { mediaSession?: any }).mediaSession;
      if (ms) {
        const MM = (window as unknown as { MediaMetadata?: new (i: Record<string, unknown>) => unknown }).MediaMetadata;
        if (MM) ms.metadata = new MM({ title: media.title, artist: media.series || 'Janet', album: 'Janet' });
        ms.playbackState = 'playing';
        ms.setActionHandler('play', () => {
          wantsPlayRef.current = true;
          transportRef.current = 'playing';
          void a.play().catch(() => undefined);
        });
        ms.setActionHandler('pause', () => {
          wantsPlayRef.current = false;
          transportRef.current = 'paused';
          a.pause();
        });
        ms.setActionHandler('seekbackward', (d: { seekOffset?: number }) => { a.currentTime = Math.max(0, a.currentTime - (d?.seekOffset || 10)); });
        ms.setActionHandler('seekforward', (d: { seekOffset?: number }) => { a.currentTime = Math.min(a.duration || Infinity, a.currentTime + (d?.seekOffset || 10)); });
        ms.setActionHandler('seekto', (d: { seekTime?: number }) => { if (typeof d?.seekTime === 'number') a.currentTime = d.seekTime; });
      }
    } catch { /* ignore */ }

    bgHandoffRef.current = true;
    void a.play().then(() => {
      bgLog('handoff-ok', { t: Math.round(a.currentTime), rate: a.playbackRate });
      try {
        const ms = (navigator as unknown as { mediaSession?: { playbackState?: string } }).mediaSession;
        if (ms) ms.playbackState = 'playing';
      } catch { /* ignore */ }
      // 音频真正出声之后，才把视频停掉（顺序反了会「两边都没声」）
      try { v.pause(); } catch { /* ignore */ }
    }).catch((err) => {
      bgHandoffRef.current = false;
      bgLog('handoff-fail', String(err).slice(0, 90));
      // 接力失败就保持视频原状（前台可见时还能继续看）
      if (wantsPlayRef.current) void v.play().catch(() => undefined);
    });
  }, [bgLog, media.series, media.title]);

  const exitBackgroundAudio = useCallback(() => {
    const a = bgAudioRef.current;
    const handed = bgHandoffRef.current;
    bgHandoffRef.current = false;
    try {
      const ms = (navigator as unknown as { mediaSession?: { playbackState?: string } }).mediaSession;
      if (ms) ms.playbackState = 'paused';
    } catch { /* ignore */ }
    const v = videoRef.current;
    if (handed && a) {
      const pos = a.currentTime || 0;
      try { a.pause(); } catch { /* ignore */ }
      try { a.removeAttribute('src'); a.load(); } catch { /* ignore */ }
      if (v) {
        v.currentTime = pos;
        if (wantsPlayRef.current) void v.play().catch(() => undefined);
      }
      bgLog('restored', { t: Math.round(pos) });
      return;
    }
    // 没走接力（或接力失败）：只要用户本来要播，回前台就继续播
    if (v && wantsPlayRef.current && v.paused) {
      bgLog('resume-video', Math.round(v.currentTime));
      void v.play().catch(() => undefined);
    }
  }, [bgLog]);

  /** 卸载/离开播放页：只拆音频，不回跳、不续播 */
  const resetBackgroundAudio = useCallback(() => {
    bgHandoffRef.current = false;
    const a = bgAudioRef.current;
    if (a) {
      try { a.pause(); } catch { /* ignore */ }
      try { a.removeAttribute('src'); a.load(); } catch { /* ignore */ }
    }
    try {
      const ms = (navigator as unknown as { mediaSession?: { playbackState?: string } }).mediaSession;
      if (ms) ms.playbackState = 'none';
    } catch { /* ignore */ }
  }, []);

  bgCbRef.current = {
    enter: enterBackgroundAudio,
    exit: exitBackgroundAudio,
    reset: resetBackgroundAudio,
  };

  const [shadowMode, setShadowMode] = useState<boolean>(false);
  /**
   * 存活/模式标记：手势长按与「单词复读」都是非 React 的 setTimeout 链，
   * 卸载或退出跟读后必须能立刻失效——否则定时器会在页面离开后继续朗读，
   * 且没有任何 UI 能停止它（历史 bug：退出播放页仍在复读）。
   */
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  const shadowModeRef = useRef(shadowMode);
  shadowModeRef.current = shadowMode;

  // ---------- 学习统计埋点（口径见 src/lib/learn.ts） ----------
  // 客户端只上报状态与事件，时长由服务端重算；这里不累加任何秒数。
  const learnRef = useRef<LearnTracker | null>(null);
  const rateRef = useRef(playbackRate);
  rateRef.current = playbackRate;
  const lastRateRef = useRef(playbackRate);
  const lastShadowRef = useRef(shadowMode);
  const lastSeekTrackRef = useRef(0);
  const lastSeekPosRef = useRef(0);
  /** 跟读/单词模式的「还在练」信号：视频被 TTS 暂停时，靠它判断不是挂机 */
  const lastShadowActivityRef = useRef(Date.now());

  useEffect(() => {
    if (!user.isAuthenticated) return undefined;
    const tracker = createLearnTracker({
      mediaId: media.id,
      title: media.title,
      kind: 'video',
      probe: () => {
        const v = videoRef.current;
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        return {
          // 跟读/单词模式下视频会被 TTS 主动暂停：此时仍算在学，10 分钟无任何活动才降为挂机
          state: hidden
            ? 'hidden'
            : shadowModeRef.current
              ? Date.now() - lastShadowActivityRef.current > 10 * 60 * 1000
                ? 'paused'
                : 'playing'
              : v && !v.paused
                ? 'playing'
                : 'paused',
          posMs: v ? Math.round(v.currentTime * 1000) : 0,
          durMs: v && Number.isFinite(v.duration)
            ? Math.round(v.duration * 1000)
            : (media.durationSec || 0) * 1000,
          rate: rateRef.current,
          shadow: shadowModeRef.current,
          cueIndex: anchorCueIndexRef.current,
        };
      },
    });
    learnRef.current = tracker;
    tracker.start();
    return () => {
      tracker.stop();
      if (learnRef.current === tracker) learnRef.current = null;
    };
  }, [media.id, media.title, user.isAuthenticated]);

  // 跟读/单词模式下没有视频进度也可能在练（TTS 朗读），用交互与句/词切换续命
  useEffect(() => {
    lastShadowActivityRef.current = Date.now();
    // 注意：这里不能把 wordModeOn 放进依赖——它声明在本组件更靠后的位置，
    // 依赖数组在渲染期求值，会直接触发 TDZ（Cannot access before initialization）。
  }, [currentMs, shadowMode, activeCueIndex]);

  useEffect(() => {
    const touch = () => { lastShadowActivityRef.current = Date.now(); };
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    return () => {
      window.removeEventListener('pointerdown', touch, true);
      window.removeEventListener('keydown', touch, true);
    };
  }, []);

  // 倍速变化：不是学习时长，只是内容推进速度，单独记一笔
  useEffect(() => {
    if (lastRateRef.current === playbackRate) return;
    learnRef.current?.track('rate', { rate: playbackRate, payload: { from: lastRateRef.current } });
    lastRateRef.current = playbackRate;
  }, [playbackRate]);

  // 进 / 出跟读
  useEffect(() => {
    if (lastShadowRef.current === shadowMode) return;
    lastShadowRef.current = shadowMode;
    learnRef.current?.track('shadow', { shadow: shadowMode, payload: { on: shadowMode } });
  }, [shadowMode]);

  /**
   * 播放页保持屏幕常亮：跟读时需要频繁暂停/点词，锁屏会直接打断操作。
   * 用 Screen Wake Lock API；页面隐藏时浏览器自动释放，回前台重新申请。
   * 老 WebView 不支持时静默跳过，不影响播放。
   */
  useEffect(() => {
    if (!shadowMode) {
      try { delete document.documentElement.dataset.wakeLock; } catch { /* ignore */ }
      return undefined;
    }
    type Sentinel = { release: () => Promise<void>; type?: string };
    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<Sentinel> };
    };
    let sentinel: Sentinel | null = null;
    let disposed = false;
    const mark = (on: boolean) => {
      try {
        if (on) document.documentElement.dataset.wakeLock = 'on';
        else delete document.documentElement.dataset.wakeLock;
      } catch { /* ignore */ }
    };
    const acquire = async () => {
      if (!nav.wakeLock || document.visibilityState !== 'visible') return;
      try {
        sentinel = await nav.wakeLock.request('screen');
        if (disposed) { void sentinel.release().catch(() => undefined); sentinel = null; mark(false); return; }
        mark(true);
      } catch { /* 被策略拒绝就静默 */ }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void acquire();
      else { sentinel = null; mark(false); }
    };
    void acquire();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      mark(false);
      try { void sentinel?.release(); } catch { /* ignore */ }
      sentinel = null;
    };
  }, [shadowMode]);
  useEffect(() => {
    try {
      if (window.localStorage.getItem('janet.shadowMode') === '1') {
        setShadowMode(true);
        // 恢复跟读模式时同样默认开启「重复本句」
        singleLoopBeforeShadowRef.current = false;
        setSingleLoop(true);
      }
    } catch { /* ignore */ }
  }, []);
  const [shadowHint, setShadowHint] = useState<'left' | 'right' | 'up' | 'down' | null>(null);
  /** 手势演示：进入时播放 4.5 秒，可点「手势」重播 */
  const [guideOn, setGuideOn] = useState(false);
  const guideTimerRef = useRef<number | null>(null);
  const playGuide = useCallback(() => {
    setGuideOn(true);
    if (guideTimerRef.current) window.clearTimeout(guideTimerRef.current);
    guideTimerRef.current = window.setTimeout(() => setGuideOn(false), 5500);
  }, []);
  useEffect(() => {
    if (!shadowMode) {
      setGuideOn(false);
      if (guideTimerRef.current) { window.clearTimeout(guideTimerRef.current); guideTimerRef.current = null; }
      return undefined;
    }
    playGuide();
    return () => {
      if (guideTimerRef.current) { window.clearTimeout(guideTimerRef.current); guideTimerRef.current = null; }
    };
  }, [shadowMode, playGuide]);
  /** 触摸手势起点（遮罩层用；pointer/touch 共用） */
  const touchStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  /** 长按后在当前句内拖动进度（伴随声音） */
  /** 句内「单词针」：当前句的词列表 + 当前指针（拖到哪个词就读哪个词） */
  const wordRailStoreRef = useRef<WordRailStore | null>(null);
  if (!wordRailStoreRef.current) wordRailStoreRef.current = createWordRailStore();
  const wordCacheRef = useRef<Map<string, string>>(new Map());
  /** 影子跟读：单词模式（锁存）状态与手势 */
  const [wordModeOn, setWordModeOn] = useState(false);
  const wordModeRef = useRef<{ cueIndex: number; words: WordTiming[]; index: number } | null>(null);
  const wordReadSeqRef = useRef(0);
  const swipeStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const lastPointerGestureRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const wordPendingRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const wordAudioRef = useRef<HTMLAudioElement | null>(null);
  const wordSpeakTimerRef = useRef<number | null>(null);

  /** 拉一个词的音频（去重、可等待）：WebView 没有 TTS voice 时，这是唯一能出声的路径 */
  const getWordAudio = useCallback((raw: string): Promise<string | null> => {
    const word = cleanWordToken(raw);
    if (!word) return Promise.resolve(null);
    const key = word.toLowerCase();
    const hit = wordCacheRef.current.get(key);
    if (hit) return Promise.resolve(hit);
    const inflight = wordPendingRef.current.get(key);
    if (inflight) return inflight;
    const load = (timeoutMs: number) => fetch('/api/read-aloud', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: word, voice: 'af_heart', speed: 1.0 }),
      signal: safeTimeoutSignal(timeoutMs),
    }).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))));
    // 弱网/隧道抖动：12s 超时 + 失败重试一次（6s 太短，会把整段朗读变成静音）
    const p = load(12000)
      .catch(() => load(12000))
      .then((b) => {
        const url = URL.createObjectURL(b);
        wordCacheRef.current.set(key, url);
        return url;
      })
      .catch(() => null)
      .finally(() => { wordPendingRef.current.delete(key); });
    wordPendingRef.current.set(key, p);
    return p;
  }, []);

  /** 只看缓存；未命中就后台预取（预取路径不等人） */
  const fetchWordAudio = useCallback((raw: string) => {
    const word = cleanWordToken(raw);
    if (!word) return null;
    const hit = wordCacheRef.current.get(word.toLowerCase());
    if (hit) return hit;
    void getWordAudio(word);
    return null;
  }, [getWordAudio]);

  /** 读一个词：有缓存用 Kokoro，没有则先用浏览器 TTS 立刻出声，并后台缓存 */
  /** 刻度音：4ms 方波「咔哒」，不依赖振动马达（iOS/被禁用的浏览器也能听到） */
  const detentCtxRef = useRef<AudioContext | null>(null);
  const playDetentTick = useCallback((strong = false) => {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      if (!detentCtxRef.current) detentCtxRef.current = new Ctx();
      const ctx = detentCtxRef.current;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = strong ? 880 : 1650;
      gain.gain.setValueAtTime(strong ? 0.09 : 0.045, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + (strong ? 0.09 : 0.035));
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + (strong ? 0.1 : 0.04));
    } catch { /* ignore */ }
  }, []);

  /**
   * 模式音效（earcon）：不依赖音频文件，离线可用。
   * 跟读层用柔和 sine（上下行五度），单词层用明亮 triangle（三连音），
   * 进出方向相反，闭眼也能分辨「进了还是退了」。
   */
  const playEarcon = useCallback((kind: 'shadowIn' | 'shadowOut' | 'wordIn' | 'wordOut') => {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      if (!detentCtxRef.current) detentCtxRef.current = new Ctx();
      const ctx = detentCtxRef.current;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      const t0 = ctx.currentTime + 0.01;
      const notes: Array<[number, number, number]> = // [频率, 起始偏移, 时长]
        kind === 'shadowIn' ? [[523.25, 0, 0.11], [783.99, 0.12, 0.24]]
          : kind === 'shadowOut' ? [[783.99, 0, 0.11], [523.25, 0.12, 0.28]]
            : kind === 'wordIn' ? [[880, 0, 0.06], [1174.66, 0.075, 0.07], [1567.98, 0.15, 0.16]]
              : [[1567.98, 0, 0.06], [1174.66, 0.075, 0.07], [880, 0.15, 0.2]];
      const wave: OscillatorType = kind.startsWith('word') ? 'triangle' : 'sine';
      for (const [freq, at, dur] of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = wave;
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0 + at);
        gain.gain.exponentialRampToValueAtTime(0.075, t0 + at + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0 + at);
        osc.stop(t0 + at + dur + 0.02);
      }
    } catch { /* ignore */ }
  }, []);

  const wordSpeakSeqRef = useRef(0);
  const speakWord = useCallback((raw: string) => {
    const word = cleanWordToken(raw);
    if (!word) return;
    const seq = ++wordSpeakSeqRef.current;
    const lang = hasCJK(word) ? 'zh-CN' : 'en-US';
    if (!wordAudioRef.current) {
      const el = new Audio();
      el.preload = 'auto';
      wordAudioRef.current = el;
    }
    const a = wordAudioRef.current;
    const playUrl = (url: string) => {
      try { a.pause(); } catch { /* ignore */ }
      try { a.playbackRate = 1; } catch { /* ignore */ }
      a.src = url;
      a.currentTime = 0;
      void a.play().catch(() => {
        if ((window.speechSynthesis?.getVoices?.() || []).length) speakWithBrowser(word, lang, 1.0);
      });
    };
    // 服务端兜底（只有内置语音不可用或没真正开口才会走到）
    const playServer = () => {
      const url = fetchWordAudio(word);
      if (url) { playUrl(url); return; }
      void getWordAudio(word).then((u) => {
        if (!u || seq !== wordSpeakSeqRef.current) return;
        playUrl(u);
      });
    };

    // 1) 没有系统语音：直接服务端，别等超时
    if (!hasBrowserVoice(lang)) { playServer(); return; }
    // 2) 有系统语音：真的开口才算成功；静默失败就回落服务端
    void speakWithBrowser(word, lang, 1.0).then((ok) => {
      if (ok) return;
      if (seq !== wordSpeakSeqRef.current) return;
      playServer();
    });
  }, [fetchWordAudio, getWordAudio]);

  const stopWordSpeak = useCallback(() => {
    wordSpeakSeqRef.current += 1;
    try { wordAudioRef.current?.pause(); } catch { /* ignore */ }
  }, []);

  /** 按住单词自动重复：次数/间隔沿用「逐句复读次数 / 句间停顿」 */
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const wordRepeatRef = useRef<{ on: boolean; timer: number | null; hold: number | null; token: number }>({ on: false, timer: null, hold: null, token: 0 });
  const wordRepeatCbRef = useRef<{ start: (word: string) => void; stop: () => void }>({ start: () => {}, stop: () => {} });
    /** 跟读首遍中文释义：词条缓存（word|sentence → gloss）与当前句 */
    const glossCacheRef = useRef<Map<string, string>>(new Map());
    /** 中文释义音频缓存（text → objectURL），拿到释义就先下载，别等英文读完 */
    const glossAudioCacheRef = useRef<Map<string, string>>(new Map());
    const glossAudioPendingRef = useRef<Map<string, Promise<string | null>>>(new Map());
    /** 预生成释义音频清单（一次加载，之后选词直接拿静态 mp3，不用等 Edge TTS） */
    const glossManifestRef = useRef<{
      default: string;
      voices: Array<{ id: string; label: string; file: string }>;
      words: Record<string, [string, string, number]>;
      speed?: number;
    } | null>(null);
    const glossManifestStateRef = useRef<'idle' | 'loading' | 'ready' | 'failed'>('idle');
    /** 释义文本 → [hash, mask]：studies / study 这类词形变化也能命中同一份音频 */
    const glossByTextRef = useRef<Map<string, [string, number]>>(new Map());
    const cueTextRef = useRef('');

  const stopWordRepeat = useCallback(() => {
    wordSpeakSeqRef.current += 1;
    wordRepeatRef.current.on = false;
    wordRepeatRef.current.token += 1;
    try {
      document.querySelector('[data-shadow-gesture]')?.removeAttribute('data-word-repeat');
      document.querySelector('[data-shadow-gesture]')?.removeAttribute('data-word-repeat-count');
    } catch { /* ignore */ }
    if (wordRepeatRef.current.timer != null) {
      window.clearTimeout(wordRepeatRef.current.timer);
      wordRepeatRef.current.timer = null;
    }
    if (wordRepeatRef.current.hold != null) {
      window.clearTimeout(wordRepeatRef.current.hold);
      wordRepeatRef.current.hold = null;
    }
    if (wordSpeakTimerRef.current) {
      window.clearTimeout(wordSpeakTimerRef.current);
      wordSpeakTimerRef.current = null;
    }
    // 停掉正在读的那个词：否则松手/离开页面后还会把这一个词读完
    try { wordAudioRef.current?.pause(); } catch { /* ignore */ }
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
  }, []);

  /** 播一次词，并等它真的读完（音频 ended；浏览器 TTS 用估时兜底） */
  const playWordOnce = useCallback((raw: string) => new Promise<void>((resolve) => {
    const word = cleanWordToken(raw);
    if (!word) { resolve(); return; }
    const lang = hasCJK(word) ? 'zh-CN' : 'en-US';
    if (!wordAudioRef.current) {
      const el = new Audio();
      el.preload = 'auto';
      wordAudioRef.current = el;
    }
    const a = wordAudioRef.current!;
    let settled = false;
    let guard: number | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      a.removeEventListener('ended', finish);
      if (guard) window.clearTimeout(guard);
      resolve();
    };
    const playUrl = (url: string) => {
      try { a.pause(); } catch { /* ignore */ }
      a.src = url;
      a.currentTime = 0;
      void a.play().catch(() => {
        if ((window.speechSynthesis?.getVoices?.() || []).length) speakWithBrowser(word, lang, 1.0);
      });
    };
    const playServer = () => {
      const url = fetchWordAudio(word);
      if (url) { playUrl(url); return; }
      void getWordAudio(word).then((u) => {
        if (settled) return;
        if (u) playUrl(u);
        else finish();
      });
    };

    // 内置语音：以“读完”为准；失败则回落服务端，保证复读循环不会卡住
    if (hasBrowserVoice(lang)) {
      void speakWithBrowser(word, lang, 1.0).then((ok) => {
        if (ok) finish();
        else playServer();
      });
      return;
    }
    guard = window.setTimeout(finish, Math.min(12000, Math.max(3000, word.length * 160)));
    a.addEventListener('ended', finish, { once: true });
    playServer();
  }), [fetchWordAudio, getWordAudio]);

  /** 拉「该词在本句中的中文意思」（首遍朗读用，带本地缓存 + 服务端缓存） */
  const fetchWordGloss = useCallback(async (word: string, sentence: string): Promise<string | null> => {
    const clean = cleanWordToken(word);
    if (!clean || !sentence) return null;
    const key = `${clean}|${sentence.slice(0, 120)}`;
    const cached = glossCacheRef.current.get(key);
    if (cached) return cached;
    // 1) 本地词典：~30ms，够用且稳定（不再等 LLM 的 2.9s）
    try {
      const quick = await fetch(`/api/words/gloss?word=${encodeURIComponent(clean)}`, {
        signal: safeTimeoutSignal(3000),
      });
      if (quick.ok) {
        const d = (await quick.json()) as { gloss?: string | null };
        const gloss = (d.gloss || '').trim();
        if (gloss) {
          glossCacheRef.current.set(key, gloss);
          return gloss;
        }
      }
    } catch {
      /* 继续走兜底 */
    }
    // 2) 兜底：LLM（仅在词典没有释义时）
    try {
      const resp = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'word-gloss', word: clean, sentence }),
        signal: safeTimeoutSignal(5000),
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as { result?: { gloss?: string } };
      const gloss = (data.result?.gloss || '').trim();
      if (gloss) {
        glossCacheRef.current.set(key, gloss);
        if (glossCacheRef.current.size > 400) glossCacheRef.current.clear();
      }
      return gloss || null;
    } catch {
      return null;
    }
  }, []);

  /** 应用清单：words + 「释义文本 → hash」反查表（词形变化也能命中） */
  const applyGlossManifest = useCallback((d: {
    default: string;
    voices: Array<{ id: string; label: string; file: string }>;
    words: Record<string, [string, string, number]>;
  }) => {
    if (!d || !d.words || !Array.isArray(d.voices)) return;
    glossManifestRef.current = d;
    const idx = new Map<string, [string, number]>();
    for (const entry of Object.values(d.words) as Array<[string, string, number]>) {
      if (!idx.has(entry[0])) idx.set(entry[0], [entry[1], entry[2]]);
    }
    glossByTextRef.current = idx;
    glossManifestStateRef.current = 'ready';
    console.info('[gloss] manifest ready', { words: idx.size, voices: d.voices.length });
  }, []);

  /** 本地缓存先顶上：清单 ~1MB，不该每次进跟读都重下（12 小时有效） */
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(GLOSS_MANIFEST_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as { at: number; data: unknown };
      if (Date.now() - saved.at < 12 * 3600 * 1000) {
        applyGlossManifest(saved.data as Parameters<typeof applyGlossManifest>[0]);
      }
    } catch {
      /* 缓存坏了就当没有 */
    }
  }, [applyGlossManifest]);

  /** 清单拉取：进跟读时才有必要（避免首屏多 1MB），失败 30s 后重试 */
  const loadGlossManifest = useCallback(() => {
    if (glossManifestStateRef.current === 'loading' || glossManifestStateRef.current === 'ready') return;
    glossManifestStateRef.current = 'loading';
    const load = (i: number): Promise<unknown> => {
      if (i >= GLOSS_MANIFEST_URLS.length) return Promise.reject(new Error('manifest unavailable'));
      return fetch(GLOSS_MANIFEST_URLS[i], { signal: safeTimeoutSignal(8000) })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${GLOSS_MANIFEST_URLS[i]} ${r.status}`))))
        .catch(() => load(i + 1));
    };
    void load(0)
      .then((d) => {
        applyGlossManifest(d as Parameters<typeof applyGlossManifest>[0]);
        try {
          window.localStorage.setItem(GLOSS_MANIFEST_KEY, JSON.stringify({ at: Date.now(), data: d }));
        } catch {
          /* 存储满了不影响使用 */
        }
      })
      .catch((err) => {
        glossManifestStateRef.current = 'failed';
        console.info('[gloss] manifest failed', String(err).slice(0, 80));
        window.setTimeout(() => {
          if (glossManifestStateRef.current === 'failed') {
            glossManifestStateRef.current = 'idle';
            loadGlossManifest();
          }
        }, 30000);
      });
  }, [applyGlossManifest]);

  useEffect(() => {
    if (!shadowMode) return;
    loadGlossManifest();
  }, [shadowMode, loadGlossManifest]);

  /** 首选音色 → 默认音色 → 任一有文件的音色 */
  const pickGlossVoice = useCallback((mask: number) => {
    const m = glossManifestRef.current;
    if (!m) return null;
    const pref = prefsRef.current.glossVoice || m.default;
    for (const id of [pref, m.default, ...m.voices.map((v) => v.id)]) {
      const i = m.voices.findIndex((v) => v.id === id);
      if (i >= 0 && (mask & (1 << i))) return m.voices[i];
    }
    return null;
  }, []);

  const staticGlossUrl = useCallback((hash: string, mask: number): string | null => {
    const voice = pickGlossVoice(mask);
    return voice ? `${GLOSS_AUDIO_PATH}/${voice.id}/${hash}` : null;
  }, [pickGlossVoice]);

  /** 清单直查（词形变化由 resolveGloss 再按释义文本兜一层） */
  const lookupStaticGloss = useCallback((word: string): { gloss: string; url: string | null } | null => {
    const m = glossManifestRef.current;
    if (!m) return null;
    const entry = m.words[word.trim().toLowerCase()];
    if (!entry) return null;
    return { gloss: entry[0], url: staticGlossUrl(entry[1], entry[2]) };
  }, [staticGlossUrl]);

  /** 预取中文音频（不播放）：有预生成文件就零等待，没有才走实时 Edge TTS */
  const prefetchGlossAudio = useCallback((text: string, staticUrl?: string | null): Promise<string | null> => {
    const body = text.trim();
    if (!body) return Promise.resolve(null);
    const voiceId = prefsRef.current.glossVoice || 'xiaoxiao';
    const key = `${voiceId}|${body}`;
    if (staticUrl) {
      glossAudioCacheRef.current.set(key, staticUrl);
      return Promise.resolve(staticUrl);
    }
    const hit = glossAudioCacheRef.current.get(key);
    if (hit) return Promise.resolve(hit);
    const pending = glossAudioPendingRef.current.get(key);
    if (pending) return pending;
    const voiceFile = GLOSS_VOICE_FILES[voiceId];
    const p = fetch('/api/read-aloud', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: body, lang: 'zh', speed: 0.95, ...(voiceFile ? { voice: voiceFile } : {}) }),
      signal: safeTimeoutSignal(12000),
    })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => {
        const url = URL.createObjectURL(b);
        glossAudioCacheRef.current.set(key, url);
        if (glossAudioCacheRef.current.size > 200) glossAudioCacheRef.current.clear();
        return url;
      })
      .catch(() => null)
      .finally(() => glossAudioPendingRef.current.delete(key));
    glossAudioPendingRef.current.set(key, p);
    return p;
  }, []);

  /** 取「释义 + 音频地址」：清单优先（~0.1s 内），没有才走词典接口 */
  const resolveGloss = useCallback(async (word: string, sentence: string) => {
    const direct = lookupStaticGloss(word);
    if (direct) return direct;
    const gloss = await fetchWordGloss(word, sentence);
    if (!gloss) return null;
    const byText = glossByTextRef.current.get(gloss);
    return { gloss, url: byText ? staticGlossUrl(byText[0], byText[1]) : null };
  }, [fetchWordGloss, lookupStaticGloss, staticGlossUrl]);

  /** 预热若干词的释义音频（进跟读 / 进单词模式时调） */
  const warmGloss = useCallback(async (words: string[], sentence: string) => {
    for (const w of words) {
      if (!prefsRef.current.wordGlossFirst) return;
      const hit = await resolveGloss(w, sentence);
      if (hit) await prefetchGlossAudio(hit.gloss, hit.url);
    }
  }, [resolveGloss, prefetchGlossAudio]);

  // ── 生词飘卡：播放到含生词本单词的句子 → 读到那个词时飘到右上角 ──────────
  const POP_MAX = 3;
  const popNowRef = useRef({ ms: currentMs, playing: isPlaying, offset: subtitleOffsetMs, rate: playbackRate });
  popNowRef.current = { ms: currentMs, playing: isPlaying, offset: subtitleOffsetMs, rate: playbackRate };

  const popWord = useCallback((word: string, gloss: string) => {
    popSeqRef.current += 1;
    const card = { id: popSeqRef.current, word, gloss };
    setPopCards((prev) => {
      if (prev.length >= POP_MAX) {
        // 满 3 张就排队；排太多没意义（早就读过那句了），留 6 张上限
        if (popPendingRef.current.length < 6) popPendingRef.current.push(card);
        return prev;
      }
      return [...prev, card];
    });
  }, []);

  const dropPop = useCallback((id: number) => {
    setPopCards((prev) => prev.filter((c) => c.id !== id));
  }, []);

  // 队列泵：有空位就递进一张（160ms 间隔，避免三张同时弹出）
  useEffect(() => {
    if (popCards.length >= POP_MAX || popPendingRef.current.length === 0) return;
    const t = window.setTimeout(() => {
      const next = popPendingRef.current.shift();
      if (next) setPopCards((prev) => (prev.length < POP_MAX ? [...prev, next] : prev));
    }, 160);
    return () => window.clearTimeout(t);
  }, [popCards.length]);

  /** 生词本存的是词头，字幕里是变形（studies / damaged），这里做一次轻量还原 */
  const popDemoSeedsRef = useRef<Set<string>>(new Set());
  const savedWordForm = useCallback((raw: string): string | null => {
    const w = cleanWordToken(raw).toLowerCase();
    if (!w) return null;
    if (savedWords.has(w) || popDemoSeedsRef.current.has(w)) return w;
    const stems = [
      w.replace(/ies$/, 'y'),
      w.replace(/(es|s)$/, ''),
      w.replace(/ed$/, ''),
      w.replace(/ing$/, ''),
      w.replace(/ing$/, 'e'),
    ];
    for (const stem of stems) {
      if (stem && stem !== w && savedWords.has(stem)) return stem;
    }
    return null;
  }, [savedWords]);

  /** 一句的生词 → 按词的真实朗读时刻弹卡（immediate=true 时立刻弹，供自测） */
  const popCueCards = useCallback((cue: { primaryText: string; startMs: number; endMs: number }, immediate = false) => {
    if (!cue?.primaryText) return () => {};
    const now = Date.now();
    const hits: Array<{ word: string; at: number }> = [];
    for (const timing of buildWordTimings(cue.primaryText, cue.startMs, cue.endMs)) {
      const hit = savedWordForm(timing.speak);
      if (!hit) continue;
      if (hits.some((h) => h.word === hit)) continue;
      if (now - (popSeenRef.current.get(hit) || 0) < 15000) continue;
      hits.push({ word: hit, at: timing.startMs });
      if (hits.length >= 4) break;
    }
    if (!hits.length) return () => {};
    for (const h of hits) popSeenRef.current.set(h.word, now);
    if (popSeenRef.current.size > 400) popSeenRef.current.clear();

    let cancelled = false;
    const timers: number[] = [];
    void Promise.all(
      hits.map(async (h) => {
        let gloss = popGlossRef.current.get(h.word) || '';
        if (!gloss) {
          const found = await resolveGloss(h.word, cue.primaryText);
          gloss = found?.gloss || '';
          if (gloss) popGlossRef.current.set(h.word, gloss);
        }
        return { ...h, gloss };
      }),
    ).then((ready) => {
      if (cancelled) return;
      const snap = popNowRef.current;
      for (const h of ready) {
        const delay = immediate
          ? 0
          : Math.max(0, Math.round((h.at - (snap.ms - snap.offset)) / Math.max(0.25, snap.rate)));
        timers.push(
          window.setTimeout(() => {
            // 期间暂停/退出播放就不再弹（免得暂停后突然冒卡）；自测钩子不受此限
            if (!immediate && !popNowRef.current.playing) return;
            popWord(h.word, h.gloss);
          }, Math.min(8000, delay)),
        );
      }
    });
    return () => {
      cancelled = true;
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [savedWordForm, resolveGloss, popWord]);

  // 逐句触发：读到含生词的句子 → 按词的真实朗读时刻弹卡
  useEffect(() => {
    if (!prefsRef.current.savedWordPop || shadowMode || activeCueIndex < 0) return;
    const cue = cues[activeCueIndex];
    if (!cue) return;
    return popCueCards(cue);
  }, [activeCueIndex, cues, shadowMode, popCueCards]);

  /** 读一次中文释义：预生成音频 → 系统语音 → 实时 Edge TTS，逐级回落 */
  const speakGloss = useCallback(async (text: string, staticUrl?: string | null) => {
    const clean = text.trim();
    if (!clean) return;
    // 预生成音频音色统一、零冷启动；没有它才用设备语音（可能没人声/音色不可控）
    glossStatRef.current = { word: clean, path: 'pending', at: Date.now() };
    if (!staticUrl && hasBrowserVoice('zh-CN')) {
      const ok = await speakWithBrowser(clean, 'zh-CN', 0.95);
      if (ok) {
        glossStatRef.current = { word: clean, path: 'browser', at: Date.now() };
        return;
      }
    }
    // 服务端 Edge TTS：优先命中预取缓存，最多再等 1.2s
    const url = staticUrl || await Promise.race([
      prefetchGlossAudio(clean),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4000)),
    ]);
    if (!url) {
      glossStatRef.current = { word: clean, path: 'none', error: 'audio-timeout', at: Date.now() };
      return;   // 没赶上就不拖节奏（toast 已经显示中文）
    }
    if (!wordAudioRef.current) {
      const el = new Audio();
      el.preload = 'auto';
      wordAudioRef.current = el;
    }
    const audio = wordAudioRef.current;
    try { audio.pause(); } catch { /* ignore */ }
    // 预生成音频固定 0.95 速度，这里用 playbackRate 实现「慢/正常」，不用重新合成
    try { audio.playbackRate = Math.min(1.3, Math.max(0.6, Number(prefsRef.current.glossSpeed) || 1)); } catch { /* ignore */ }
    audio.src = url;
    audio.currentTime = 0;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      audio.onended = finish;
      audio.onerror = finish;
      window.setTimeout(finish, 7000);
      void audio.play().then(() => {
        glossStatRef.current = { word: clean, path: staticUrl ? 'static' : 'server', at: Date.now() };
      }).catch(async () => {
        try {
          await new Promise((r) => window.setTimeout(r, 150));
          await audio.play();
          glossStatRef.current = { word: clean, path: 'server-retry', at: Date.now() };
          return;
        } catch { /* 继续尝试实时 TTS */ }
        // 静态文件坏了/清单过期（404）：即时回落实时合成，别让这次选词静音
        if (staticUrl) {
          const live = await prefetchGlossAudio(clean);
          if (live) {
            try {
              audio.src = live;
              audio.currentTime = 0;
              await audio.play();
              glossStatRef.current = { word: clean, path: 'server-fallback', at: Date.now() };
              return;
            } catch { /* 落到下面 */ }
          }
        }
        glossStatRef.current = { word: clean, path: 'none', error: 'play-failed', at: Date.now() };
        finish();
      });
    });
  }, [prefetchGlossAudio]);

  const glossInFlightRef = useRef<Set<string>>(new Set());
  /** 最近一次释义朗读的结果（诊断用：browser / server / none + 错误） */
  const glossStatRef = useRef<{ word?: string; path?: string; error?: string; at?: number }>({});
  /** 取「这个词所在的句子」：activeCue → 单词模式锁定的 cue → 最近 cue */
  const sentenceForWord = useCallback((): string => {
    const direct = activeCue?.primaryText?.trim();
    if (direct) return direct;
    const mode = wordModeRef.current;
    if (mode) {
      const c = cues.find((x) => x.index === mode.cueIndex);
      if (c?.primaryText) return c.primaryText;
    }
    const near = cues[shadowValsRef.current.nearestCueIndex];
    if (near?.primaryText) return near.primaryText;
    return cueTextRef.current || '';
  }, [activeCue, cues]);

  const glossBusyRef = useRef(false);
  const wordGlossSettleRef = useRef<number | null>(null);

  const speakGlossOnce = useCallback(async (word: string, sentenceOverride?: string) => {
    if (!prefsRef.current.wordGlossFirst) return;
    const sentence = (sentenceOverride || sentenceForWord()).trim();
    const clean = cleanWordToken(word);
    console.info('[gloss] enter', { pref: prefsRef.current.wordGlossFirst, clean, sentence: sentence.slice(0, 40) });
    if (!clean || !sentence) return;
    const key = `${clean}|${sentence.slice(0, 120)}`;
    // 只防「同一次选词内的重复调用」，不再永久记忆：
    // 用户反复选中同一个词时，每次都要重新读一遍中文。
    if (glossInFlightRef.current.has(key)) return;
    glossInFlightRef.current.add(key);
    let hit: { gloss: string; url: string | null } | null = null;
    try {
      hit = await resolveGloss(clean, sentence);
    } finally {
      glossInFlightRef.current.delete(key);
    }
    if (!hit?.gloss) { console.info('[gloss] none', { word: clean }); return; }
    // 有预生成文件时这一步是同步命中；没有则开始下载（缓存命中几乎零等待）
    void prefetchGlossAudio(hit.gloss, hit.url);
    console.info('[gloss] first-pass', { word: clean, gloss: hit.gloss, static: Boolean(hit.url) });
    showToast(`释义：${hit.gloss}`);
    glossBusyRef.current = true;
    try {
      await speakGloss(hit.gloss, hit.url);
    } finally {
      glossBusyRef.current = false;
    }
  }, [resolveGloss, sentenceForWord, showToast, speakGloss, prefetchGlossAudio]);

  // 诊断入口：window.__janetSpeakGloss('hedge') 可单独验证「取释义 → 朗读中文」链路
  useEffect(() => {
    const w = window as unknown as {
      __janetSpeakGloss?: (word: string, sentence?: string) => void;
      __janetGlossDebug?: () => Record<string, unknown>;
    };
    w.__janetSpeakGloss = (word: string, sentence?: string) => {
      void speakGlossOnce(word, sentence);
    };
    (w as unknown as { __janetPopTest?: (word: string, gloss?: string) => void }).__janetPopTest = (word: string, gloss?: string) => {
      popWord(word, gloss || '');
    };
    (w as unknown as { __janetPopCueTest?: (i: number) => number }).__janetPopCueTest = (i: number) => {
      const cue = cues[i];
      if (!cue) return -1;
      popCueCards(cue, true);
      return i;
    };
    (w as unknown as { __janetPopSeed?: (words: string[]) => void }).__janetPopSeed = (words: string[]) => {
      popDemoSeedsRef.current = new Set((words || []).map((x) => x.toLowerCase()));
    };
    (w as unknown as { __janetPopStats?: () => Record<string, unknown> }).__janetPopStats = () => ({
      cards: popCards.map((c) => c.word),
      pending: popPendingRef.current.length,
      seeds: Array.from(popDemoSeedsRef.current),
    });
    (w as unknown as { __janetLoadGlossManifest?: () => void }).__janetLoadGlossManifest = () => {
      loadGlossManifest();
    };
    (w as unknown as { __janetGlossManifestStats?: () => Record<string, unknown> }).__janetGlossManifestStats = () => ({
      state: glossManifestStateRef.current,
      words: glossManifestRef.current ? Object.keys(glossManifestRef.current.words).length : 0,
      voices: glossManifestRef.current?.voices?.map((v) => v.id) ?? [],
    });
    w.__janetGlossDebug = () => ({
      pref: prefsRef.current.wordGlossFirst,
      sentence: sentenceForWord().slice(0, 60),
      cue: activeCue?.primaryText?.slice(0, 40) ?? null,
      cueTextRef: (cueTextRef.current || '').slice(0, 40),
      wordMode: Boolean(wordModeRef.current),
      shadow: shadowModeRef.current,
      done: glossInFlightRef.current.size,
      gloss: glossStatRef.current,
    });
    return () => {
      delete (window as unknown as { __janetSpeakGloss?: (w: string) => void }).__janetSpeakGloss;
      delete (window as unknown as { __janetLoadGlossManifest?: () => void }).__janetLoadGlossManifest;
      delete (window as unknown as { __janetPopTest?: (w: string, g?: string) => void }).__janetPopTest;
      delete (window as unknown as { __janetPopSeed?: (w: string[]) => void }).__janetPopSeed;
      delete (window as unknown as { __janetPopCueTest?: (i: number) => number }).__janetPopCueTest;
      delete (window as unknown as { __janetPopStats?: () => Record<string, unknown> }).__janetPopStats;
      delete (window as unknown as { __janetGlossManifestStats?: () => Record<string, unknown> }).__janetGlossManifestStats;
    };
  }, [speakGlossOnce, loadGlossManifest, popWord, popCards, cues, popCueCards]);

  /** 预取：顺序补当前句的词（并发拉满会让 GPU 排队，后面的词反而更慢） */
  const prefetchQueueRef = useRef<Promise<void>>(Promise.resolve());
  const prefetchWords = useCallback((words: WordTiming[], center: number, span = 3) => {
    const from = Math.max(0, center - 1);
    const to = Math.min(words.length - 1, center + span);
    const list: string[] = [];
    for (let i = from; i <= to; i += 1) {
      const w = words[i]?.speak;
      if (w) list.push(w);
    }
    if (!list.length) return;
    prefetchQueueRef.current = prefetchQueueRef.current.then(async () => {
      for (const w of list) {
        if (wordCacheRef.current.has(w.toLowerCase())) continue;
        fetchWordAudio(w);
        await new Promise((r) => window.setTimeout(r, 150));
      }
    });
  }, [fetchWordAudio]);

  const startWordRepeat = useCallback((word: string, opts?: { delayFirst?: boolean; keepAudio?: boolean; played?: number }) => {
    if (!word) return;
    if (opts?.keepAudio) {
      // 只重置循环链，不要掐掉刚刚开始读的那个词（stopWordRepeat 会 pause 音频）
      wordRepeatRef.current.on = false;
      wordRepeatRef.current.token += 1;
      if (wordRepeatRef.current.timer != null) { window.clearTimeout(wordRepeatRef.current.timer); wordRepeatRef.current.timer = null; }
      if (wordRepeatRef.current.hold != null) { window.clearTimeout(wordRepeatRef.current.hold); wordRepeatRef.current.hold = null; }
    } else {
      stopWordRepeat();
    }
    if (!aliveRef.current || !shadowModeRef.current) return;
    wordRepeatRef.current.on = true;
    try { document.querySelector('[data-shadow-gesture]')?.setAttribute('data-word-repeat', 'on'); } catch { /* ignore */ }
    const total = Number(prefsRef.current.singleLoopCount) || 0;   // 0 = 无限
    const gapMs = Math.max(0, Number(prefsRef.current.sentencePauseSec) || 0) * 1000;
    const waitMs = Math.max(1000, gapMs);
    const token = wordRepeatRef.current.token;
    let done = opts?.played ?? 0;
    const tick = async () => {
      if (!aliveRef.current || !shadowModeRef.current) { stopWordRepeat(); return; }
      if (!wordRepeatRef.current.on || wordRepeatRef.current.token !== token) return;
      // 中文释义还在播就先等它（最多 3s），保证顺序永远是「英 → 中 → 英」
      for (let w = 0; w < 30 && glossBusyRef.current; w += 1) {
        await new Promise((r) => window.setTimeout(r, 100));
      }
      playDetentTick(true);
      done += 1;
      try { document.querySelector('[data-shadow-gesture]')?.setAttribute('data-word-repeat-count', String(done)); } catch { /* ignore */ }
      await playWordOnce(word);
      // await 期间可能已卸载/退出跟读/被新一次长按取代
      if (!aliveRef.current || !shadowModeRef.current) { stopWordRepeat(); return; }
      if (!wordRepeatRef.current.on || wordRepeatRef.current.token !== token) return;
      if (total > 0 && done >= total) { stopWordRepeat(); return; }
      wordRepeatRef.current.timer = window.setTimeout(() => { void tick(); }, waitMs);
    };
    // delayFirst：进词/切词时已经立刻读过一遍，第一轮循环要等一个间隔再开始
    if (opts?.delayFirst) {
      wordRepeatRef.current.timer = window.setTimeout(() => { void tick(); }, waitMs);
    } else {
      void tick();
    }
  }, [playWordOnce, playDetentTick, stopWordRepeat]);

  const armWordRepeat = useCallback((word: string) => {
    stopWordRepeat();
    if (!aliveRef.current || !shadowModeRef.current) return;
    const holdSec = Number(prefsRef.current.wordHoldRepeatSec) || 0;
    if (holdSec <= 0) return;
    wordRepeatRef.current.hold = window.setTimeout(() => {
      wordRepeatRef.current.hold = null;
      if (!aliveRef.current || !shadowModeRef.current) return;
      startWordRepeat(word);
    }, holdSec * 1000);
  }, [startWordRepeat, stopWordRepeat]);

  wordRepeatCbRef.current = { start: armWordRepeat, stop: stopWordRepeat };

  const readThenRepeat = useCallback((word: string) => {
    const seq = wordReadSeqRef.current + 1;
    wordReadSeqRef.current = seq;
    // 只重置旧循环链，别掐掉马上要读的这一遍
    wordRepeatRef.current.on = false;
    wordRepeatRef.current.token += 1;
    if (wordRepeatRef.current.timer != null) { window.clearTimeout(wordRepeatRef.current.timer); wordRepeatRef.current.timer = null; }
    if (wordRepeatRef.current.hold != null) { window.clearTimeout(wordRepeatRef.current.hold); wordRepeatRef.current.hold = null; }
    // 预取释义：与第一遍英文并行，英文读完时大概率已就绪（公网下这一步决定"中文来得快不快"）
    try {
      if (prefsRef.current.wordGlossFirst) {
        const sentence = sentenceForWord();
        if (sentence) {
          void resolveGloss(word, sentence)
            .then((hit) => { if (hit) void prefetchGlossAudio(hit.gloss, hit.url); })
            .catch(() => undefined);
        }
      }
    } catch {
      /* 任何释义相关异常都不许影响英文朗读 */
    }
    void playWordOnce(word).then(async () => {
      if (seq !== wordReadSeqRef.current) return;
      if (!aliveRef.current || !shadowModeRef.current || !wordModeRef.current) return;
      // 首遍：英文读完紧跟一次「该词在本句中的中文意思」
      await speakGlossOnce(word);
      if (seq !== wordReadSeqRef.current) return;
      if (!aliveRef.current || !shadowModeRef.current || !wordModeRef.current) return;
      startWordRepeat(word, { delayFirst: true, keepAudio: true, played: 1 });
    });
  }, [playWordOnce, startWordRepeat]);

  /** 按住单词自动重复：次数/间隔沿用「逐句复读次数 / 句间停顿」 */


  /** 进入单词模式：停视频、读当前词一遍，之后按「句间停顿」继续循环 */
  const enterWordMode = useCallback((words: WordTiming[], index: number, cueIndex: number) => {
    if (!aliveRef.current || !shadowModeRef.current) return;
    const n = words.length;
    if (!n) return;
    const i = Math.min(n - 1, Math.max(0, index));
    const cueForMode = cues.find((c) => c.index === cueIndex);
    if (cueForMode?.primaryText) cueTextRef.current = cueForMode.primaryText;
    wordModeRef.current = { cueIndex, words, index: i };
    setWordModeOn(true);
    setNativeWordMode(true);
    // 走统一的暂停意图：顺带作废挂起的「逐句停顿自动续播」，避免句子音频和单词 TTS 同时响
    setTransport('paused');
    wordRailStoreRef.current?.set({ words, index: i });
    readThenRepeat(words[i].speak);
    prefetchWords(words, i, Math.min(words.length - 1 - i, 6));
    // 预热释义与中文音频（当前词 ±3），让后续切词也快
    if (prefsRef.current.wordGlossFirst) {
      const sentence = sentenceForWord();
      if (sentence) {
        const near = [i + 1, i - 1, i + 2, i - 2, i + 3, i - 3]
          .map((idx2) => words[idx2]?.speak)
          .filter(Boolean) as string[];
        void warmGloss(near, sentence).catch(() => undefined);
      }
    }
    playEarcon('wordIn');
    try { navigator.vibrate?.(12); } catch { /* ignore */ }
    showToast('单词模式 · 音量键切词 · 点屏幕退出');
  }, [playEarcon, prefetchWords, readThenRepeat, setTransport]);

  /** 音量键切词：上键=上一个词，下键=下一个词；立刻读新词，再从同一间隔继续 */
  const stepWordBy = useCallback((dir: -1 | 1) => {
    const mode = wordModeRef.current;
    if (!mode || !aliveRef.current || !shadowModeRef.current) return;
    const n = mode.words.length;
    const next = Math.min(n - 1, Math.max(0, mode.index + dir));
    if (next === mode.index) { playDetentTick(true); return; }   // 到头：碰壁回执
    mode.index = next;
    wordRailStoreRef.current?.set({ words: mode.words, index: next });
    readThenRepeat(mode.words[next].speak);
    prefetchWords(mode.words, next);
    playDetentTick(false);
    try { navigator.vibrate?.(9); } catch { /* ignore */ }
  }, [playDetentTick, prefetchWords, readThenRepeat]);

  /** 退出单词模式：resume=true 时按选中的词回到视频播放（点屏幕退出用） */
  const exitWordMode = useCallback((opts?: { resume?: boolean; silent?: boolean }) => {
    const mode = wordModeRef.current;
    wordModeRef.current = null;
    setWordModeOn(false);
    setNativeWordMode(false);
    stopWordRepeat();
    if (wordSpeakTimerRef.current) { window.clearTimeout(wordSpeakTimerRef.current); wordSpeakTimerRef.current = null; }
    wordRailStoreRef.current?.set(null);
    if (!mode) return;
    if (!opts?.silent) playEarcon('wordOut');
    if (!opts?.resume) return;
    const v = videoRef.current;
    const w = mode.words[mode.index];
    if (!v || !w) return;
    // 「重复本句」开着时，把循环锁指回原句
    if (mode.cueIndex >= 0) singleLoopLockRef.current = mode.cueIndex;
    const offset = shadowValsRef.current.subtitleOffsetMs || 0;
    v.currentTime = Math.max(0, (w.startMs + offset) / 1000);
    void v.play().catch(() => {});
  }, [playEarcon, stopWordRepeat]);

  // 原生音量键只在单词模式内劫持（退出后立刻还给系统音量）
  const stepWordByRef = useRef(stepWordBy);
  stepWordByRef.current = stepWordBy;
  useEffect(() => {
    const bridge = getJanetKeysBridge();
    if (!bridge?.addListener) return undefined;
    let handle: { remove?: () => void } | null = null;
    let cancelled = false;
    const register = (h: unknown) => {
      const hh = (h as { remove?: () => void } | null) ?? null;
      if (cancelled) { hh?.remove?.(); return; }
      handle = hh;
    };
    try {
      const ret = bridge.addListener('volumeKey', (data) => {
        stepWordByRef.current(data?.direction === 'down' ? 1 : -1);
      });
      // 不同 Capacitor 版本/注入方式下，addListener 可能返回 Promise<handle> 或同步 handle
      if (ret && typeof (ret as Promise<unknown>).then === 'function') {
        void (ret as Promise<{ remove?: () => void }>).then(register).catch(() => undefined);
      } else {
        register(ret);
      }
    } catch { /* ignore */ }
    return () => {
      cancelled = true;
      handle?.remove?.();
      setNativeWordMode(false);
    };
  }, []);

  // 跟读模式下，提前把「当前句的前几个词」合成好：第一次长按拖动就不用等 TTS
  useEffect(() => {
    if (!shadowMode) return;
    const cue = cues[activeCueIndex];
    if (!cue) return;
    const ws = buildWordTimings(cue.primaryText, cue.startMs, cue.endMs);
    // 跟读模式下每切换一句 = 一次复读，计入学习统计的「复读句数」
    learnRef.current?.track('repeat', { cueIndex: activeCueIndex });
    // 整句预取：新 ASR 的句子更长（可能 20+ 词），只取前 7 个会让后面的词在 WebView 里静音
    if (ws.length) prefetchWords(ws, 0, Math.min(ws.length - 1, 40));
    // 中文释义音频：进跟读就把本句前 6 个词预热好（第一次选词也能立刻出声）
    if (prefsRef.current.wordGlossFirst) {
      void warmGloss(ws.slice(0, 6).map((w) => w.speak), cue.primaryText).catch(() => undefined);
    }
  }, [shadowMode, activeCueIndex, cues, prefetchWords, warmGloss]);

  const scrubRef = useRef<{ downAt: number; active: boolean; startX: number; startMs: number; endMs: number; baseX: number; baseMs: number } | null>(null);
  const speedVoiceRef = useRef<Map<number, string>>(new Map());
  const singleLoopBeforeShadowRef = useRef<boolean | null>(null);

  const announceSpeed = (rate: number) => {
    const labelMap: Record<string, string> = {
      '0.5': 'half speed', '0.75': 'three quarter speed', '1': 'normal speed',
      '1.25': 'one point two five times speed', '1.5': 'one point five times speed', '2': 'double speed',
    };
    const text = labelMap[String(rate)] || `${rate} times speed`;
    const play = (url: string) => {
      const v = videoRef.current;
      const prevVol = v ? v.volume : 1;
      if (v) v.volume = Math.min(prevVol, 0.2);
      const audio = new Audio(url);
      const restore = () => { if (v) v.volume = prevVol; };
      audio.onended = restore; audio.onerror = restore;
      void audio.play().catch(restore);
    };
    const cached = speedVoiceRef.current.get(rate);
    if (cached) { play(cached); return; }
    void fetch('/api/read-aloud', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, voice: 'af_bella', speed: 1 }),
    })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((blob) => { const url = URL.createObjectURL(blob); speedVoiceRef.current.set(rate, url); play(url); })
      .catch(() => { /* ignore */ });
  };

  const cycleSpeedBy = (dir: 1 | -1) => {
    const idx = SPEED_OPTIONS.findIndex((sp) => Math.abs(sp - playbackRate) < 0.001);
    const base = idx === -1 ? SPEED_OPTIONS.indexOf(1.0) : idx;
    const next = Math.min(SPEED_OPTIONS.length - 1, Math.max(0, base + dir));
    const rate = SPEED_OPTIONS[next];
    if (rate !== playbackRate) {
      setPlaybackRate(rate);
      announceSpeed(rate);
      showToast(`倍速 ${rate}x`);
    } else {
      showToast(rate === SPEED_OPTIONS[SPEED_OPTIONS.length - 1] ? '已是最快' : '已是最慢');
    }
  };

  const toggleShadowMode = () => {
    wordRepeatCbRef.current.stop();
    if (wordSpeakTimerRef.current) { window.clearTimeout(wordSpeakTimerRef.current); wordSpeakTimerRef.current = null; }
    const next = !shadowMode;
    if (!next) exitWordMode({ silent: true });
    setShadowMode(next);
    try { window.localStorage.setItem('janet.shadowMode', next ? '1' : '0'); } catch { /* ignore */ }
    if (next) {
      setHeaderOpen(false);
      singleLoopBeforeShadowRef.current = singleLoop;
      setSingleLoop(true);
      singleLoopLockRef.current = nearestCueIndex >= 0 ? nearestCueIndex : 0;
      setLoopIteration(1);
    } else if (singleLoopBeforeShadowRef.current !== null) {
      setSingleLoop(singleLoopBeforeShadowRef.current);
      singleLoopBeforeShadowRef.current = null;
    }
    // 进出跟读各有专属上行/下行音效：不看屏幕也知道自己进了还是退了
    playEarcon(next ? 'shadowIn' : 'shadowOut');
  };


  // 跟读模式下预取「当前句」音频：第一次长按拖动就能立刻出声
  useEffect(() => {
    if (!shadowMode) return;
    const cue = activeCue;
    if (!cue) return;
    void ensureClip({ startMs: cue.startMs, endMs: cue.endMs });
  }, [shadowMode, activeCue?.startMs, activeCue?.endMs]);

  /** 跟读模式：document 级原生手势监听（不依赖浮层 DOM，避免被覆盖/重渲染影响） */
  const shadowValsRef = useRef({ cues, nearestCueIndex, currentMs, subtitleOffsetMs });
  shadowValsRef.current = { cues, nearestCueIndex, currentMs, subtitleOffsetMs };
  // 回调也放进 ref：effect 只依赖 shadowMode，避免每次渲染重新绑定监听导致手势中途丢失
  const shadowCbRef = useRef({ togglePlay, jumpNextCue, jumpPrevCue, cycleSpeedBy, showToast });
  shadowCbRef.current = { togglePlay, jumpNextCue, jumpPrevCue, cycleSpeedBy, showToast };
  // 手势中间状态放在 ref，重渲染不丢
  /** 句内拖动的声音：服务端切好的句子音频 + WebAudio 实时拖动 */
  const audioCtxRef = useRef<AudioContext | null>(null);
  const clipRef = useRef<{ mediaId: string; fromMs: number; buffer: AudioBuffer } | null>(null);
  const srcNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const clipLoadingRef = useRef(false);
  const clipAbortRef = useRef<AbortController | null>(null);

  const stopScrubAudio = () => {
    const n = srcNodeRef.current;
    if (n) {
      try { n.stop(); } catch { /* already stopped */ }
      n.disconnect();
      srcNodeRef.current = null;
    }
  };

  const ensureClip = async (cue: { startMs: number; endMs: number }) => {
    if (clipRef.current && clipRef.current.mediaId === media.id
      && clipRef.current.fromMs === Math.max(0, cue.startMs - 300)) return clipRef.current;
    if (clipLoadingRef.current) return null;
    clipLoadingRef.current = true;
    try {
      clipAbortRef.current?.abort();
      const ac = new AbortController();
      clipAbortRef.current = ac;
      const res = await fetch(
        `/api/media/${encodeURIComponent(media.id)}/clip?start=${cue.startMs}&end=${cue.endMs}`,
        { signal: ac.signal },
      );
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!audioCtxRef.current) audioCtxRef.current = new Ctx();
      const ctx = audioCtxRef.current!;
      if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined);
      const audioBuffer = await ctx.decodeAudioData(buf);
      clipRef.current = { mediaId: media.id, fromMs: Math.max(0, cue.startMs - 300), buffer: audioBuffer };
      return clipRef.current;
    } catch {
      return null;
    } finally {
      clipLoadingRef.current = false;
    }
  };

  /** 在指定时间点播放一小段（每帧重开，形成“跟手的倒带声”） */
  const playScrubAudioAt = (ms: number) => {
    const clip = clipRef.current;
    const ctx = audioCtxRef.current;
    if (!clip || !ctx) return;
    stopScrubAudio();
    const offset = Math.max(0, Math.min(clip.buffer.duration - 0.02, (ms - clip.fromMs) / 1000));
    const node = ctx.createBufferSource();
    node.buffer = clip.buffer;
    const gain = ctx.createGain();
    gain.gain.value = 0.9;
    node.connect(gain).connect(ctx.destination);
    node.start(0, offset);
    srcNodeRef.current = node;
  };

  const shadowGestureRef = useRef<{
    down: { x: number; y: number; t: number } | null;
    needle: { downAt: number; active: boolean; cueIndex: number; words: WordTiming[]; index0: number; index: number; wasPaused: boolean; acc: number; lastX: number; lastT: number; lastSpeakAt: number } | null;
    lastFinishAt: number;
    /** 意图仲裁：一次按下只承诺一种手势，中途不再改判 */
    intent: 'undecided' | 'swipe' | 'needle';
    maxMove: number;
    holdTimer: number | null;
  }>({ down: null, needle: null, lastFinishAt: 0, intent: 'undecided', maxMove: 0, holdTimer: null });

  useEffect(() => {
    if (!shadowMode) return undefined;
    const G = shadowGestureRef.current;
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    const cueAt = (ms: number) => {
      const { cues: cs, nearestCueIndex: ni } = shadowValsRef.current;
      return cs.find((c) => ms >= c.startMs && ms < c.endMs) || cs[Math.max(0, ni)] || null;
    };
    const begin = (x: number, y: number) => {
      G.down = { x, y, t: Date.now() };
      G.intent = 'undecided';
      G.maxMove = 0;
      if (G.holdTimer != null) { window.clearTimeout(G.holdTimer); G.holdTimer = null; }
      G.holdTimer = window.setTimeout(() => {
        G.holdTimer = null;
        if (!G.down || G.intent !== 'undecided' || G.maxMove > 10) return;
        G.intent = 'needle';
        activateNeedle(G.down.x);
      }, 240);
      const down = G.down;
      const v = videoRef.current;
      const latched = wordModeRef.current;
      const nowMs = v ? v.currentTime * 1000 : shadowValsRef.current.currentMs;
      const cue = cueAt(nowMs);
      const words = latched ? latched.words : cue ? buildWordTimings(cue.primaryText, cue.startMs, cue.endMs) : [];
      const index0 = latched ? latched.index : 0;
      G.needle = words.length
        ? { downAt: Date.now(), active: false, cueIndex: latched ? latched.cueIndex : cue ? cue.index : -1, words, index0, index: index0, wasPaused: v ? v.paused : true, acc: 0, lastX: 0, lastT: 0, lastSpeakAt: 0 }
        : null;
    };
    const activateNeedle = (x: number) => {
      const needle = G.needle;
      if (!needle || needle.active) return;
      // 手指按住期间页面可能已经被返回手势带走：此时不许再起朗读/复读
      if (!aliveRef.current || !shadowModeRef.current) return;
      needle.active = true;
      const v = videoRef.current;
      // 已经在单词模式：这次长按只是重新拿起词针（可继续拖动），不重读、不重置复读
      const latched = wordModeRef.current;
      if (latched) {
        needle.index0 = latched.index;
        needle.index = latched.index;
        needle.acc = 0;
        needle.lastX = x;
        needle.lastT = Date.now();
        needle.lastSpeakAt = Date.now();
        wordRailStoreRef.current?.set({ words: latched.words, index: latched.index });
        try { navigator.vibrate?.(12); } catch { /* ignore */ }
        return;
      }
      needle.wasPaused = v ? v.paused : true;
      const nowMs = v ? v.currentTime * 1000 : needle.words[0].startMs;
      let idx = needle.words.findIndex((w) => nowMs >= w.startMs && nowMs < w.endMs);
      if (idx < 0) idx = 0;
      needle.index0 = idx;
      needle.index = idx;
      needle.acc = 0;
      needle.lastX = x;
      needle.lastT = Date.now();
      needle.lastSpeakAt = Date.now();
      // 锁存进单词模式：停视频、读该词、进入复读（松手不退出）
      enterWordMode(needle.words, idx, needle.cueIndex);
    };

    const move = (x: number, y: number, ev?: Event) => {
      const down = G.down;
      if (!down) return;
      const needle = G.needle;
      const dx = x - down.x;
      const dy = y - down.y;
      const now = Date.now();
      const dt = now - down.t;
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      if (dist > G.maxMove) G.maxMove = dist;

      // ===== 意图仲裁：一次按下只承诺一种手势 =====
      if (G.intent === 'undecided') {
        const speed = dist / Math.max(1, dt);          // px/ms
        // 1) 快速划动 → 直接判为滑动（永远不进入词针）
        if (dist > 10 && dt < 180 && speed > 0.3) {
          G.intent = 'swipe';
          if (G.holdTimer != null) { window.clearTimeout(G.holdTimer); G.holdTimer = null; }
        }
        // 2) 按住不动够久 → 才允许进入词针（此时位移还很小）
        else if (dt >= 240 && G.maxMove <= 10) {
          G.intent = 'needle';
          activateNeedle(x);
        }
        // 3) 慢速拖出了明显距离 → 仍然算滑动，避免"想滑却进了词针"
        else if (dist > 45) {
          G.intent = 'swipe';
          if (G.holdTimer != null) { window.clearTimeout(G.holdTimer); G.holdTimer = null; }
        }
      }
      if (G.intent === 'swipe') {
        if (Math.abs(dx) > 30 || Math.abs(dy) > 30) {
          if (Math.abs(dy) > Math.abs(dx)) setShadowHint(dy < 0 ? 'up' : 'down');
          else setShadowHint(dx > 0 ? 'right' : 'left');
        }
        ev?.preventDefault?.();
        return;
      }
      if (G.intent === 'needle' && needle && needle.active) {
        const n = needle.words.length;
        const now = Date.now();
        const ddx = x - needle.lastX;
        const dt = Math.max(8, now - needle.lastT);
        const speed = Math.abs(ddx) / dt;                    // px/ms
        // 拨轮手感：慢移 = 1x（就是现在这个速度）；越快越放大（连续曲线，不跳档），上限 2.6x
        const gain = 1 + Math.min(1.6, Math.pow(Math.max(0, speed - 0.15) / 0.85, 0.85));
        needle.acc += ddx * gain;
        needle.lastX = x;
        needle.lastT = now;
        // 整句大约半屏走完：句越长每格越小；短句也不超过 18px/格
        const basePx = Math.max(5, Math.min(18, (window.innerWidth * 0.55) / Math.max(1, n - 1)));
        const raw = Math.round(needle.index0 + needle.acc / basePx);
        const idx = clamp(raw, 0, n - 1);
        if (idx !== needle.index) {
          const atEdge = (idx === 0 && raw < 0) || (idx === n - 1 && raw > n - 1);
          needle.index = idx;
          wordRailStoreRef.current?.set({ words: needle.words, index: idx });
          // 刻度回执：声音「咔哒」永远可用；震动在支持的设备上叠加
          playDetentTick(atEdge);
          try {
            navigator.vibrate?.(0);
            navigator.vibrate?.(atEdge ? [0, 16, 34, 16] : 9);
          } catch { /* ignore */ }
          // 慢速拨动立刻读；快速划过只在停下来时读（避免一串半截音）
          const sinceLast = needle.lastSpeakAt ? now - needle.lastSpeakAt : 9999;
          needle.lastSpeakAt = now;
          if (wordSpeakTimerRef.current) window.clearTimeout(wordSpeakTimerRef.current);
          if (sinceLast > 110) {
            speakWord(needle.words[idx].speak);
            prefetchWords(needle.words, idx);
          } else {
            wordSpeakTimerRef.current = window.setTimeout(() => {
              speakWord(needle.words[idx].speak);
              prefetchWords(needle.words, idx);
            }, 70);
          }
          const cueForWord = cues.find((c) => c.index === needle.cueIndex);
          if (cueForWord?.primaryText) cueTextRef.current = cueForWord.primaryText;
          const mode = wordModeRef.current;
          if (mode) {
            mode.index = idx;
            // 拖动时先只读英文（上面已抢读）；停稳 700ms 再走「英文 → 中文 → 循环」，
            // 否则中文会和下一次英文叠在一起，听起来很乱。
            const settleWord = needle.words[idx].speak;
            if (wordGlossSettleRef.current) window.clearTimeout(wordGlossSettleRef.current);
            wordGlossSettleRef.current = window.setTimeout(() => {
              if (!aliveRef.current || !shadowModeRef.current || !wordModeRef.current) return;
              readThenRepeat(settleWord);
            }, 700);
          } else {
            wordRepeatCbRef.current.start(needle.words[idx].speak);
          }
        }
        ev?.preventDefault?.();
        return;
      }
    };
    const finish = (x: number, y: number, target?: EventTarget | null) => {
      // touch 与 pointer 可能各触发一次：120ms 内只处理第一次
      const nowTs = Date.now();
      if (nowTs - G.lastFinishAt < 120) return;
      G.lastFinishAt = nowTs;
      if (G.holdTimer != null) { window.clearTimeout(G.holdTimer); G.holdTimer = null; }
      setShadowHint(null);
      const wasRepeating = wordRepeatRef.current.on;
      const latched = wordModeRef.current;
      // 点在遮罩里的按钮/链接/输入框上：交给控件自己处理，不要顺手切播放
      const el = target instanceof Element ? target.closest('button, a, input, select, textarea, label') : null;
      if (el) {
        // 单词模式里点按钮（重复本句/退出跟读/手势）不应打断当前单词复读
        if (!latched) wordRepeatCbRef.current.stop();
        G.needle = null;
        G.down = null;
        return;
      }
      const d = G.down;
      const nd = G.needle;
      G.needle = null;
      G.down = null;
      if (nd?.active) {
        // 词针已锁存：松手只结束这次拖动，单词模式与复读继续（不再 seek / 不再退出）
        if (wordSpeakTimerRef.current) { window.clearTimeout(wordSpeakTimerRef.current); wordSpeakTimerRef.current = null; }
        return;
      }
      if (!d) return;
      const dx = x - d.x;
      const dy = y - d.y;
      const dt = Date.now() - d.t;
      if (latched) {
        // 单词模式内：点一下 = 退出并回到这句的进度；滑动不响应，避免误跳句/误改倍速
        if (Math.abs(dx) < 30 && Math.abs(dy) < 30 && dt < 900) exitWordMode({ resume: true });
        return;
      }
      const cb = shadowCbRef.current;
      if (Math.abs(dx) < 30 && Math.abs(dy) < 30 && dt < 900) {
        // 刚在"按住重复"状态 → 这次松手只负责停止重复，不要再切播放/暂停
        if (!wasRepeating) cb.togglePlay();
        return;
      }
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt < 800) {
        if (dx > 0) cb.jumpNextCue(); else cb.jumpPrevCue();
        return;
      }
      if (Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx) * 1.5 && dt < 800) {
        cb.cycleSpeedBy(dy < 0 ? 1 : -1);
      }
    };

    const ts = (e: TouchEvent) => { const t = e.touches[0]; if (t) begin(t.clientX, t.clientY); };
    const tm = (e: TouchEvent) => { const t = e.touches[0]; if (t) move(t.clientX, t.clientY, e); };
    const te = (e: TouchEvent) => { const t = e.changedTouches[0]; if (t) finish(t.clientX, t.clientY, e.target); };
    const pd = (e: PointerEvent) => { if (e.pointerType === 'touch') return; begin(e.clientX, e.clientY); };
    const pm = (e: PointerEvent) => { if (e.pointerType === 'touch') return; move(e.clientX, e.clientY); };
    const pu = (e: PointerEvent) => { if (e.pointerType === 'touch') return; finish(e.clientX, e.clientY, e.target); };

    document.addEventListener('touchstart', ts, { passive: true });
    document.addEventListener('touchmove', tm, { passive: false });
    document.addEventListener('touchend', te, true);
    document.addEventListener('pointerdown', pd, true);
    document.addEventListener('pointermove', pm, true);
    document.addEventListener('pointerup', pu, true);
    return () => {
      document.removeEventListener('touchstart', ts);
      document.removeEventListener('touchmove', tm);
      document.removeEventListener('touchend', te, true);
      document.removeEventListener('pointerdown', pd, true);
      document.removeEventListener('pointermove', pm, true);
      document.removeEventListener('pointerup', pu, true);
      // 关键：长按判定定时器（240ms）与词针状态都必须在这里收掉。
      // 否则「按下后立刻返回」时它会晚于卸载触发 activateNeedle，
      // 在已卸载的组件上重新武装 3 秒复读，形成无人能停的死循环。
      if (G.holdTimer != null) {
        window.clearTimeout(G.holdTimer);
        G.holdTimer = null;
      }
      G.down = null;
      G.needle = null;
      G.intent = 'undecided';
      // 退出跟读/卸载时连同单词模式锁与原生音量键劫持一起释放
      wordModeRef.current = null;
      setNativeWordMode(false);
      wordRepeatCbRef.current.stop();
    };
  }, [shadowMode]);

  // 退出跟读 / 切换剧集 / 页面被切到后台：都必须立刻掐断单词复读
  useEffect(() => {
    if (!shadowMode) {
      exitWordMode({ silent: true });
      wordRepeatCbRef.current.stop();
    }
  }, [shadowMode, exitWordMode]);
  useEffect(() => {
    exitWordMode({ silent: true });
  }, [media.id, exitWordMode]);
  useEffect(() => {
    const onHide = () => {
      bgLog('visibility', document.visibilityState);
      if (document.visibilityState === 'hidden') {
        bgCbRef.current.enter();
        exitWordMode({ silent: true });
      } else {
        bgCbRef.current.exit();
      }
    };
    const onPageHide = () => { bgCbRef.current.enter(); exitWordMode({ silent: true }); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, []);

  // 卸载清理：返回列表时第一时间释放解码器/连接，避免卡顿
  useEffect(() => () => {
    const v = videoRef.current;
    if (v) {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch { /* ignore */ }
    }
    stopScrubAudio();
    clipAbortRef.current?.abort();
    try { wordAudioRef.current?.pause(); } catch { /* ignore */ }
    if (longPressTimerRef.current) { window.clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
    wordModeRef.current = null;
    setNativeWordMode(false);
    bgCbRef.current.reset();
    wordRepeatCbRef.current.stop();
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
    const ctx = audioCtxRef.current;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
  }, []);

  return (
    <div
      ref={shellRef}
      data-shadow-mode={shadowMode ? 'true' : 'false'}
      className="flex h-screen w-full flex-col overflow-hidden bg-canvas text-ink select-none md:flex-row"
    >
      {/* LEFT STAGE: Video + Overlay Subtitles + Shelter + Top/Bottom Control Docks */}
      <div className="relative flex min-h-0 shrink-0 flex-col bg-black md:h-full md:min-h-[260px] md:min-w-0 md:flex-1 md:shrink">
        {/* Top Bar (lyTop #181C26) */}
        <div
          className={`safe-top player-topbar absolute inset-x-0 top-0 z-30 flex flex-col border-b border-line bg-deep/97 px-3 py-1.5 transition-transform duration-200 md:relative md:z-30 md:h-12 md:translate-y-0 md:justify-center md:bg-deep/95 md:py-0 md:backdrop-blur-none ${
            headerOpen ? 'translate-y-0' : '-translate-y-[110%]'
          }`}
          style={{
            display: shadowMode ? 'none' : undefined,
            pointerEvents: shadowMode ? 'none' : undefined,
            transition: 'opacity .25s ease',
          }}
        >
          <div className="flex h-8 w-full items-center justify-between gap-1.5 md:h-12">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              href="/"
              onClick={() => {
                // 返回前先停播：避免路由切换期间仍在解码/拉流，卡住主线程
                try { videoRef.current?.pause(); } catch { /* ignore */ }
                bgCbRef.current.exit();
              }}
              className="relative flex h-8 w-8 items-center justify-center rounded-md text-ink-2 transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-ink/5 hover:text-ink"
              title="返回媒体库"
            >
              <ArrowLeft className="size-4" strokeWidth={1.5} />
            </Link>
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="truncate text-[13px] font-medium leading-4 text-ink">
                  {media.title}
                </h1>
                <span className="hidden truncate text-[11px] leading-4 text-ink-3 sm:inline">
                  {media.series}
                </span>

                {subtitleOffsetMs !== 0 && (
                  <span className="shrink-0 whitespace-nowrap font-mono text-[10px] leading-4 tabular-nums text-accent">
                    偏移 {subtitleOffsetMs > 0 ? '+' : ''}
                    {(subtitleOffsetMs / 1000).toFixed(1)}s
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
            {episodes.length > 1 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setHeaderOpen(true);
                    setEpisodesOpen((o) => !o);
                  }}
                  aria-expanded={episodesOpen}
                  className={`flex h-6 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors ${
                    episodesOpen
                      ? 'border-line-strong bg-panel text-ink'
                      : 'border-line bg-ink/5 text-ink-2 hover:text-ink'
                  }`}
                >
                  <ListVideo className="size-4" strokeWidth={1.5} />
                  <span className="hidden sm:inline">选集</span>
                  <span className="font-mono text-[10px] tabular-nums text-ink-3">
                    {episodes.length}
                  </span>
                  <ChevronDown
                    className={`h-3 w-3 transition-transform ${episodesOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                {episodesOpen && (
                  <>
                    {/* 点击空白处关闭，避免下拉"飘"在页面上没人管 */}
                    <div
                      className="fixed inset-0 z-30"
                      onClick={() => setEpisodesOpen(false)}
                      aria-hidden
                    />
                    <div className="absolute right-0 top-full z-40 mt-1 hidden max-h-[60vh] w-[min(86vw,320px)] overflow-y-auto rounded-lg border border-line bg-panel p-1.5 shadow-xl shadow-black/50 md:block">
                      <div className="mb-1 flex items-center justify-between px-2 py-1 text-[11px] text-ink-3">
                        <span className="truncate">
                          {media.series} · {episodes.length} 集
                        </span>
                        <button
                          type="button"
                          onClick={() => setEpisodesOpen(false)}
                          className="text-ink-3 transition-colors hover:text-ink"
                        >
                          关闭
                        </button>
                      </div>
                      <div className="space-y-0.5">
                        {episodes.map((ep) => (
                          <Link
                            key={ep.id}
                            href={`/watch/${ep.id}`}
                            onClick={() => {
                              // 切集前先停播，避免新旧两路视频同时解码
                              try { videoRef.current?.pause(); } catch { /* ignore */ }
                              bgCbRef.current.exit();
                              setEpisodesOpen(false);
                            }}
                            className={`flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                              ep.id === media.id
                                ? 'bg-panel font-medium text-ink'
                                : 'text-ink-2 hover:bg-ink/5 hover:text-ink'
                            }`}
                          >
                            <span className="truncate">
                              {ep.episodeNumber !== null && !/^\s*\d/.test(ep.title)
                                ? `E${String(ep.episodeNumber).padStart(2, '0')} · `
                                : ''}
                              {ep.title}
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums text-ink-3">
                              {ep.durationSec ? formatMsClock(ep.durationSec * 1000) : ''}
                              {ep.hasSubtitle && <span className="h-1 w-1 rounded-full bg-ok" />}
                            </span>
                          </Link>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            <Link
              href="/wordbook"
              className="flex h-6 items-center gap-1 rounded-lg border border-line bg-ink/5 px-2 text-xs font-medium text-accent-ink hover:bg-ink/10"
              title="查看生词本"
            >
              <BookMarked className="size-4 text-accent-ink" strokeWidth={1.5} />
              <span className="hidden sm:inline">生词本</span>
              {savedWords.size > 0 && (
                <span className="rounded-full bg-accent-ink/20 px-1.5 text-[10px] tabular-nums text-accent-ink">
                  {savedWords.size}
                </span>
              )}
            </Link>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="relative flex h-8 w-8 items-center justify-center rounded-lg text-ink-2 transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-ink/10 hover:text-ink"
              aria-label="播放设置"
              title="播放设置"
            >
              <Settings className="size-4" strokeWidth={1.5} />
            </button>

            {!user.isAuthenticated && (
              <a
                href="/api/auth/sign-in"
                className="flex h-6 items-center gap-1 rounded-lg bg-accent px-2 text-xs font-medium text-white"
              >
                <LogIn className="size-4" strokeWidth={1.5} />
                <span>登录</span>
              </a>
            )}
          </div>
          </div>
          <div className="mt-0.5 flex w-full items-center gap-2 overflow-hidden whitespace-nowrap px-1 text-[10px] leading-3 text-ink-3 md:hidden">
            <span className={`size-1.5 shrink-0 rounded-full ${statusDot}`} />
            <span>{statusSource}</span>
            {statusDims && <span className="font-mono tabular-nums">{statusDims}</span>}
            <span>{statusQuality}</span>
            {speedLabel && <span className="font-mono tabular-nums text-accent">{speedLabel}</span>}

          </div>
        </div>

        {!headerOpen && (
          <button
            type="button"
            onClick={() => {
              headerTouchedRef.current = true;
              setHeaderOpen(true);
            }}
            className="absolute left-2 top-[max(0.4rem,env(safe-area-inset-top))] z-30 flex max-w-[70%] items-center gap-1 rounded-full border border-white/10 bg-black/55 px-2.5 py-1 text-[11px] text-white/90 backdrop-blur md:hidden"
            title="展开顶栏"
          >
            <ChevronDown className="h-3 w-3" />
            <span className="truncate">{media.title}</span>
          </button>
        )}

        {/* Video Container + Overlays */}
        <div
          data-video-stage="true"
          style={{ touchAction: 'none', overscrollBehavior: 'contain' }}
          className="relative flex h-[34vh] max-h-[320px] min-h-[180px] shrink-0 items-center justify-center overflow-hidden bg-black md:h-auto md:max-h-none md:min-h-0 md:flex-1"
          onTouchStart={(e) => {
            if ((e.target as HTMLElement).closest('button, input')) return;
            const tp = e.touches[0];
            if (!tp) return;
            touchStartRef.current = { x: tp.clientX, y: tp.clientY, t: Date.now() };
            swipeStartRef.current = { x: tp.clientX, y: tp.clientY, t: Date.now() };
          }}
          onTouchEnd={(e) => {
            const s0 = touchStartRef.current;
            touchStartRef.current = null;
            swipeStartRef.current = null;
            if (!s0) return;
            const tp = e.changedTouches[0];
            if (!tp) return;
            const dx = tp.clientX - s0.x;
            const dy = tp.clientY - s0.y;
            const dt = Date.now() - s0.t;
            const pg = lastPointerGestureRef.current;
            if (pg && Date.now() - pg.at < 400 && Math.abs(pg.x - s0.x) < 12 && Math.abs(pg.y - s0.y) < 12) {
              // 这一次手势已经由 PointerEvent 处理过
              lastPointerGestureRef.current = null;
              return;
            }
            const horizT = Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5;
            const vertT = Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx) * 1.5;
            if (vertT && dt < 800) {
              suppressNextVideoClickRef.current = true;
              cycleSpeedBy(dy < 0 ? 1 : -1);
              return;
            }
            if (horizT && dt < 800) {
              suppressNextVideoClickRef.current = true;
              if (dx > 0) {
                jumpNextCue();
                showToast('向右滑 · 下一句');
              } else {
                jumpPrevCue();
                showToast('向左滑 · 上一句');
              }
            }
          }}
          onTouchCancel={() => {
            touchStartRef.current = null;
            swipeStartRef.current = null;
          }}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('button, input')) return;
            swipeStartRef.current = { x: e.clientX, y: e.clientY, t: Date.now() };
            longPressTimerRef.current = setTimeout(() => {
              prevRateBeforeHoldRef.current = playbackRate;
              setLongPress2x(true);
            }, 380);
          }}
          onPointerMove={(e) => {
            const s0 = swipeStartRef.current;
            if (!s0) return;
            if (Math.abs(e.clientX - s0.x) > 10 || Math.abs(e.clientY - s0.y) > 10) {
              // 判定为滑动：取消长按 2 倍速，避免误触
              if (longPressTimerRef.current) {
                clearTimeout(longPressTimerRef.current);
                longPressTimerRef.current = null;
              }
            }
          }}
          onPointerUp={(e) => {
            const s0 = swipeStartRef.current;
            swipeStartRef.current = null;
            if (s0) {
              const dx = e.clientX - s0.x;
              const dy = e.clientY - s0.y;
              const dt = Date.now() - s0.t;
              const horiz = Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5;
              const vert = Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx) * 1.5;
              if (vert && dt < 800) {
                lastPointerGestureRef.current = { x: s0.x, y: s0.y, at: Date.now() };
                suppressNextVideoClickRef.current = true;
                cycleSpeedBy(dy < 0 ? 1 : -1);
              }
              if (horiz && dt < 800) {
                // 抑制滑动结束后 video onClick 触发的播放/暂停
                lastPointerGestureRef.current = { x: s0.x, y: s0.y, at: Date.now() };
                suppressNextVideoClickRef.current = true;
                if (dx > 0) {
                  jumpNextCue();
                  showToast('向右滑 · 下一句');
                } else {
                  jumpPrevCue();
                  showToast('向左滑 · 上一句');
                }
              }
            }
            if (longPressTimerRef.current) {
              clearTimeout(longPressTimerRef.current);
              longPressTimerRef.current = null;
            }
            if (longPress2x) {
              setLongPress2x(false);
            }
          }}
          onPointerCancel={() => {
            swipeStartRef.current = null;
            if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
            setLongPress2x(false);
          }}
        >
          {offlineHint && (
            <div className="absolute left-2 top-11 z-30 w-[min(19rem,calc(100%-1rem))] rounded-control border border-white/15 bg-black/80 p-2.5 text-[11px] leading-4 text-white/85 backdrop-blur">
              {offlineHint.stage === 'ask' && (
                <>
                  <div className="font-medium text-white">网络有点慢，先离线这条视频？</div>
                  <div className="mt-0.5 text-white/55">离线后不再受公网带宽影响，下载完自动切到本地播放</div>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void startOfflineDownload()}
                      className="inline-flex h-8 items-center rounded-full bg-accent px-3 text-[11px] font-medium text-white active:scale-[0.97]"
                    >
                      一键离线
                    </button>
                    <button
                      type="button"
                      onClick={() => { offlineHintDismissedRef.current = true; setOfflineHint(null); }}
                      className="inline-flex h-8 items-center rounded-full px-2.5 text-[11px] text-white/60 hover:text-white/85"
                    >
                      忽略
                    </button>
                  </div>
                </>
              )}
              {offlineHint.stage === 'prep' && (
                <div className="tabular-nums">准备 480p · {Math.round(offlineHint.pct || 0)}%</div>
              )}
              {offlineHint.stage === 'download' && (
                <div className="tabular-nums">下载中 · {Math.round(offlineHint.pct || 0)}%</div>
              )}
              {offlineHint.stage === 'error' && (
                <div className="flex items-center justify-between gap-2">
                  <span>离线失败，稍后再试</span>
                  <button type="button" onClick={() => setOfflineHint(null)} className="text-white/60">关闭</button>
                </div>
              )}
            </div>
          )}
          {popCards.length > 0 && <WordPopCards cards={popCards} onDone={dropPop} />}
          <video
            ref={videoRef}
            src={canPlaySrc ? (offlineSrc || streamSrc) : undefined}
            playsInline
            preload="metadata"
            poster="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
            onPlaying={() => setFrameReady(true)}
            onClick={() => {
              if (suppressNextVideoClickRef.current) {                suppressNextVideoClickRef.current = false;
                return;
              }
              togglePlay();
            }}
            onLoadedMetadata={(e) => {
              const dur = e.currentTarget.duration;
              if (dur && Number.isFinite(dur)) setDurationMs(Math.round(dur * 1000));
              const w = e.currentTarget.videoWidth;
              const h = e.currentTarget.videoHeight;
              if (w > 0 && h > 0) setVideoDims({ w, h });
              const resume = resumeAfterSwitchRef.current;
              if (resume) {
                e.currentTarget.currentTime = resume.time;
                // 换 src 会把 playbackRate 重置为 1，切换后必须补回倍速
                if (resume.rate && resume.rate !== 1) {
                  try { e.currentTarget.playbackRate = resume.rate; } catch { /* ignore */ }
                }
                if (resume.playing) void e.currentTarget.play().catch(()=>{});
                setCurrentMs(resume.time * 1000);
                showToast(resume.toast || '已切换画质');
              }
            }}
            onLoadedData={() => {
              setFrameReady(true);
              applyPendingResume();
            }}
            onCanPlay={() => {
              setFrameReady(true);
              // 换源后浏览器偶尔把 currentTime 归零：到 canplay 再补一次，直到 seeked 确认落地
              applyPendingResume();
            }}
            onDurationChange={(e) => {
              const dur = e.currentTarget.duration;
              if (dur && Number.isFinite(dur)) setDurationMs(Math.round(dur * 1000));
            }}
            onTimeUpdate={() => {
              const v = videoRef.current;
              if (v) setCurrentMs(v.currentTime * 1000);
            }}
            onSeeked={() => {
              const v = videoRef.current;
              lastSeekAtRef.current = Date.now();
              if (v) {
                setCurrentMs(v.currentTime * 1000);
                const resume = resumeAfterSwitchRef.current;
                // 换源补位已落地：清掉待补状态，后续不再干预
                if (resume && Math.abs(v.currentTime - resume.time) < 1.5) {
                  resumeAfterSwitchRef.current = null;
                }
              }
            }}
            onPlay={() => {
              setIsPlaying(true);
              // 词卡不随播放自动关闭：WCAG 1.4.13 要求「用户未关闭前保持可见」，
              // 自动消失会让用户来不及读完（移动端尤其明显）
            }}
            onPause={() => {
              setIsPlaying(false);
              const v = videoRef.current;
              if (v) saveProgress(v.currentTime * 1000, (v.duration || 0) * 1000);
            }}
            onEnded={() => setIsPlaying(false)}
            onError={() => {
              // 本地副本坏了 / 被系统清理 / 被缓存层拦截：在线时自动回落到在线流，
              // 不把用户堵在「格式不支持」错误页（离线状态下仍保留错误提示）
              if (offlineSrc && navigator.onLine !== false) {
                setOfflineSrc(null);
                setVideoError(null);
                showToast('本地副本不可用，已切回在线播放');
                return;
              }
              // 公网只有 480p（H.264）：失败时给出可定位的错误，不再切「原画」
              const err = videoRef.current?.error;
              const codeText: Record<number, string> = {
                1: '播放被中断',
                2: '网络错误',
                3: '解码失败',
                4: '格式/编码不受支持',
              };
              const detail = err
                ? `${codeText[err.code] || '媒体错误'}（code=${err.code}${err.message ? `，${err.message}` : ''}）`
                : '未知媒体错误';
              // 可能是 480p 缓存刚被清掉：回读一次状态，未就绪就回到等待态
              void fetch(`/api/media/${encodeURIComponent(media.id)}/rendition`, { cache: 'no-store' })
                .then((r) => r.json())
                .then((d: PlaybackRendition) => {
                  if (d?.status && !(d.status === 'done' && d.ready)) {
                    setRendition({ ...d, progress: Number(d.progress) || 0 });
                    setVideoError(null);
                    return;
                  }
                })
                .catch(() => { /* ignore */ });
              setVideoError(`视频无法播放：${detail}。可刷新重试，或稍后再打开（480p 缓存可能正在重建）。`);
            }}
            className={`h-full w-full max-h-full object-contain transition-opacity duration-300 ${frameReady ? 'visible opacity-100' : 'invisible opacity-0'}`}
          />

          {/* 480p 未就绪：等待态（自动排队 + 多用户共享同一条任务与进度） */}
          {renditionPending && (
            <div className="absolute inset-0 z-[7] flex flex-col items-center justify-center gap-3 bg-black/80 px-4 text-center">
              {renditionFailed ? (
                <>
                  <div className="text-[13px] font-medium text-white/90">480p 转码没能开始</div>
                  {rendition?.message ? (
                    <div className="max-w-[22rem] text-[11px] leading-4 text-white/55">{rendition.message}</div>
                  ) : null}
                  {canEdit ? (
                    <button
                      type="button"
                      onClick={retryRendition}
                      className="flex h-11 min-w-11 items-center justify-center rounded-control bg-accent px-4 text-[13px] font-medium text-white transition-transform active:scale-[0.97]"
                    >
                      重试
                    </button>
                  ) : (
                    <div className="max-w-[22rem] text-[11px] leading-4 text-white/55">
                      资源所有者重新打开时会自动重试；也可以稍后再看
                    </div>
                  )}
                </>
              ) : (
                <>
                  <span className="relative flex h-8 w-8 items-center justify-center">
                    <span className="absolute inset-0 animate-spin rounded-full border-2 border-white/20 border-t-accent motion-reduce:animate-none" />
                  </span>
                  <div className="text-[13px] font-medium tabular-nums text-white/90">
                    正在准备 480p 画质 · {renditionPct}%
                  </div>
                  <div className="h-1 w-48 overflow-hidden rounded-full bg-white/15">
                    <div
                      className="h-full rounded-full bg-accent transition-[width] duration-300"
                      style={{ width: `${renditionPct}%` }}
                    />
                  </div>
                  {renditionRequester && (
                    <div className="text-[11px] leading-4 text-white/60">
                      {renditionRequester} 已发起，完成后自动播放
                    </div>
                  )}
                  {rendition?.etaHint ? (
                    <div className="text-[11px] tabular-nums text-white/45">预计还需 {formatEtaHint(rendition.etaHint)}</div>
                  ) : null}
                </>
              )}
            </div>
          )}

          {/* 首帧未就绪：用自家加载状态盖住 WebView 默认的大播放图标 */}
          {showLoadingOverlay && (
            <div className="pointer-events-none absolute inset-0 z-[6] flex flex-col items-center justify-center gap-3 bg-black/70">
              <span className="relative flex h-10 w-10 items-center justify-center motion-reduce:animate-none">
                <span className="absolute inset-0 animate-spin rounded-full border-2 border-white/20 border-t-accent motion-reduce:animate-none" />
              </span>
              <div className="text-[13px] font-medium text-white/85">正在加载…</div>
              <div className="text-[11px] text-white/45">首次加载可能需要几秒</div>
            </div>
          )}

          {/* Center Paused Play Icon */}
          {!isPlaying && !videoError && !showLoadingOverlay && !renditionPending && (
            <button
              type="button"
              onClick={togglePlay}
              className="pointer-events-auto absolute z-10 flex h-10 w-10 items-center justify-center rounded-full bg-accent/90 text-white ring-1 ring-white/20 shadow-[0_8px_24px_rgba(0,0,0,0.28)] transition-colors hover:bg-accent active:scale-[0.97] sm:h-12 sm:w-12"
              aria-label="播放"
            >
              <Play className="ml-0.5 h-4 w-4 fill-white sm:h-5 sm:w-5" />
            </button>
          )}

          {/* Video Codec Error Fallback */}
          {videoError && (
            <div className="absolute inset-x-3 z-20 mx-auto max-w-[min(28rem,100%)] break-words rounded-xl border border-red-400/30 bg-black/85 p-4 text-center text-xs text-red-200 sm:inset-x-6">
              {videoError}
            </div>
          )}

          {/* Long-press 2x speed indicator */}
          {longPress2x && (
            <div className="absolute top-4 z-20 flex items-center gap-1.5 rounded-full bg-black/75 px-3.5 py-1.5 text-xs font-medium text-accent-ink ring-1 ring-accent-ink/40">
              <FastForward className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>2.0x 倍速播放中</span>
            </div>
          )}

          {/* Player status: online/offline, dimensions, quality, live speed */}
          <div className={`pointer-events-none absolute left-3 z-20 hidden md:block ${headerOpen ? 'top-14 md:top-3' : 'top-3'}`}>
            <span
              title={[statusTooltip, speedLabel].filter(Boolean).join(' · ')}
              className="inline-flex max-w-[calc(100vw-1.5rem)] items-center gap-2 overflow-hidden text-ellipsis whitespace-nowrap rounded-lg border border-white/15 bg-black/60 px-3 py-1 text-[11px] font-medium text-white/90 backdrop-blur"
            >
              <span className={`size-1.5 shrink-0 rounded-full ${statusDot}`} />
              <span>{statusSource}</span>
              {statusDims && <span className="font-mono tabular-nums text-white/55">{statusDims}</span>}
              <span className="text-white/80">{statusQuality}</span>
              {speedLabel && <span className="font-mono tabular-nums text-accent-ink">{speedLabel}</span>}
            </span>
          </div>

          {/* Active status pills (A-B / SingleLoop / Sentence Pause / Toast) */}
          <div className={`absolute right-14 z-20 flex max-w-[60%] flex-col items-end gap-1 md:right-3 ${headerOpen ? 'top-14 md:top-3' : 'top-2 md:top-3'}`}>
            {singleLoop && (
              <span className="pointer-events-none rounded-full bg-accent/85 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-white">
                逐句复读 {prefs.singleLoopCount > 0 ? `${loopIteration}/${prefs.singleLoopCount}` : '∞'}
              </span>
            )}
            {isSentencePausing && (
              <span className="pointer-events-none rounded-full bg-accent-ink px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-950">
                跟读停顿中 ({prefs.sentencePauseSec}s)
              </span>
            )}
            {abRange && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setAbModalOpen(true);
                }}
                className="pointer-events-auto rounded-full bg-accent-ink px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-950 shadow hover:bg-accent-ink/90"
                title="点击修改或关闭 A-B 复读"
              >
                A-B 复读: {abRange.label} · {abRange.maxLoops > 0 ? `${abLoopCount}/${abRange.maxLoops}` : `第${abLoopCount}遍`}
              </button>
            )}
            {abPausing && (
              <span className="pointer-events-none rounded-full bg-emerald-500 px-2.5 py-0.5 text-[11px] font-medium text-slate-950">
                A-B 间隔停顿中
              </span>
            )}
            {abPendingStart && !abRange && (
              <span className="pointer-events-none rounded-full bg-amber-500/90 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-950">
                A点已定 (#{abPendingStart.index + 1})，等待设B点
              </span>
            )}
            {collectOnly && (
              <span className="pointer-events-none rounded-full bg-amber-500/85 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-950">
                只看收藏句 ({markedCount})
              </span>
            )}
          </div>

          {toastMsg && (
            <div className="pointer-events-none absolute top-12 z-30 rounded-lg bg-black/80 px-3 py-1.5 text-xs font-medium text-white shadow-lg ring-1 ring-white/15">
              {toastMsg}
            </div>
          )}

          {/* Hardsub Shelter / Mask (VideoShelterView 遮挡板) */}
          {shelterOn && (
            <div
              onPointerDown={(e) => {
                e.stopPropagation();
                shelterDragRef.current = { startY: e.clientY, startTop: shelterTopPct };
              }}
              style={{ top: `${shelterTopPct}%`, height: `${shelterHeightPct}%` }}
              className="absolute inset-x-[6%] z-10 flex cursor-ns-resize flex-col items-center justify-between rounded-xl border border-dashed border-accent-ink/60 bg-black/85 px-3 py-1.5 backdrop-blur-md"
            >
              <div className="flex w-full items-center justify-between text-[11px] text-accent-ink">
                <span>遮挡板（上下拖动位置 · 盖住画面内嵌字幕）</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShelterHeightPct((h) => Math.max(8, h - 3));
                    }}
                    className="rounded bg-white/10 px-1.5 py-0.5 hover:bg-white/20"
                  >
                    变矮
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShelterHeightPct((h) => Math.min(45, h + 3));
                    }}
                    className="rounded bg-white/10 px-1.5 py-0.5 hover:bg-white/20"
                  >
                    变高
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShelterOn(false);
                    }}
                    className="rounded bg-red-500/30 px-1.5 py-0.5 text-red-200 hover:bg-red-500/50"
                  >
                    隐藏
                  </button>
                </div>
              </div>
              <div className="h-1 w-12 rounded-full bg-white/30" />
            </div>
          )}

          {/* Floating Interactive Subtitle Overlay (videoSubtitleView) */}
          {activeCue && prefs.subtitleMode !== 'hidden' && (
            <div
              className={`absolute inset-x-2 sm:inset-x-4 z-20 flex flex-col items-center ${subtitlePositionClass}`}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Note popover above subtitle when clicked */}
              {showNoteOverlay && activeCue.noteText && (
                <div className="mb-1.5 flex max-w-[min(36rem,100%)] items-start gap-2 break-words rounded-lg bg-white/95 px-3 py-1.5 text-xs text-slate-900 shadow-xl">
                  <span className="flex-1 whitespace-pre-wrap">{activeCue.noteText}</span>
                  <button
                    type="button"
                    onClick={() => setShowNoteOverlay(false)}
                    className="font-medium text-slate-500 hover:text-slate-900"
                  >
                    <X className="size-4" strokeWidth={1.5} />
                  </button>
                </div>
              )}

              <div className="relative flex max-h-[116px] max-w-[min(48rem,100%)] items-stretch gap-2 overflow-y-auto rounded-xl bg-black/75 px-2.5 py-1.5 shadow-xl ring-1 ring-white/10 backdrop-blur-xs sm:max-h-none sm:px-3.5 sm:py-2">
                {/* Left mark/note indicators matching APK lineCollect & lineNote */}
                {(activeCue.isMarked || activeCue.noteText) && (
                  <div className="flex shrink-0 items-stretch gap-1">
                    {activeCue.isMarked && <div className="w-1 rounded-full bg-accent-ink" />}
                    {activeCue.noteText && (
                      <button
                        type="button"
                        onClick={() => setShowNoteOverlay((v) => !v)}
                        className="flex items-center rounded bg-accent/30 px-1 text-[10px] text-accent-ink"
                        title="查看句笔记"
                      >
                        笔记
                      </button>
                    )}
                  </div>
                )}

                <div className="min-w-0 text-center">
                  {(prefs.subtitleMode === 'bilingual' || prefs.subtitleMode === 'primary') && (
                    <div
                      style={{
                        fontSize: `clamp(12px, 3.2vw, ${prefs.primaryFontSize}px)`,
                      }}
                      className="font-medium leading-snug text-white/90"
                    >
                      {prefs.showSubtitleIndex && (
                        <span className="mr-1.5 inline-block rounded bg-white/10 px-1.5 py-0.5 align-middle font-mono text-[10px] sm:text-[11px] font-normal text-slate-300">
                          {activeCue.index + 1}
                        </span>
                      )}
                      <ClickableSubtitleLine
                        text={activeCue.primaryText}
                        savedWords={prefs.highlightSavedWords ? savedWords : undefined}
                        examWords={examWords}
                        activeWord={wordPopup?.rawWord}
                        isCoreWord={isCoreWord}
                        onWordClick={(w, rect) => handleWordClick(w, activeCue, rect)}
                      />
                    </div>
                  )}
                  {(prefs.subtitleMode === 'bilingual' || prefs.subtitleMode === 'secondary') &&
                    activeCue.secondaryText && (
                      <div
                        style={{
                          fontSize: `clamp(11px, 2.8vw, ${prefs.secondaryFontSize}px)`,
                        }}
                        className="mt-0.5 sm:mt-1 leading-snug text-white/75"
                      >
                        {activeCue.secondaryText}
                      </div>
                    )}
                </div>
              </div>
            </div>
          )}

          {/* Collapse/Expand Pad Subtitle Drawer button (ivOpenSubListHorizontal) */}
          {!drawerOpen && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setDrawerOpen(true);
              }}
              className="absolute right-3 top-1/2 z-20 hidden -translate-y-1/2 items-center gap-1 rounded-l-xl border border-r-0 border-white/15 bg-deep/90 px-2 py-3 text-xs font-medium text-accent-ink shadow-lg hover:bg-accent hover:text-white md:flex"
              title="展开右侧字幕面板"
            >
              <ChevronLeft className="h-4 w-4" />
              <span className="[writing-mode:vertical-rl]">字幕</span>
            </button>
          )}
        </div>

        {/* Bottom Control Dock (video_ctrl_buttons) */}
        <div className="z-20 hidden shrink-0 border-t border-line bg-panel/95 px-3 py-2 md:block">
          {/* Progress Bar */}
          <div className="flex items-center gap-2.5">
            <span className="w-12 shrink-0 text-right font-mono text-[11px] text-ink-2">
              {formatMsClock(currentMs)}
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(1000, durationMs)}
              value={Math.min(currentMs, Math.max(1000, durationMs))}
              onChange={(e) => {
                const ms = Number(e.target.value);
                lastSeekAtRef.current = Date.now();
                if (videoRef.current) videoRef.current.currentTime = ms / 1000;
                setCurrentMs(ms);
                dispatchFollow({ type: 'seek' });
                requestAnimationFrame(()=>centerActiveCueRef.current?.({ smooth: false }));
              }}
              className="h-1.5 min-w-0 flex-1 cursor-pointer accent-accent"
            />
            <span className="w-12 shrink-0 font-mono text-[11px] text-ink-2">
              {formatMsClock(durationMs)}
            </span>
          </div>

          {/* Action Buttons Row */}
          <div className="mt-2 flex items-center justify-between gap-1">
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={jumpPrevCue}
                disabled={cues.length === 0}
                className="flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] text-ink transition-colors hover:bg-ink/10 disabled:opacity-35"
                title="上一句 (←)"
              >
                <SkipBack className="size-4" strokeWidth={1.5} />
                <span className="hidden whitespace-nowrap xl:inline">上一句</span>
              </button>

              <button
                type="button"
                onClick={togglePlay}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-white shadow transition-colors hover:bg-accent/90"
                title="播放/暂停 (Space)"
              >
                {isPlaying ? <Pause className="size-4" strokeWidth={1.5} /> : <Play className="ml-0.5 size-4" strokeWidth={1.5} />}
              </button>

              <button
                type="button"
                onClick={jumpNextCue}
                disabled={cues.length === 0}
                className="flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] text-ink transition-colors hover:bg-ink/10 disabled:opacity-35"
                title="下一句 (→)"
              >
                <SkipForward className="size-4" strokeWidth={1.5} />
                <span className="hidden whitespace-nowrap xl:inline">下一句</span>
              </button>

              <div className="mx-1 hidden h-4 w-px shrink-0 bg-line md:block" />

              <button
                type="button"
                onClick={handleToggleSingleLoop}
                className={`flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-medium transition-colors ${
                  singleLoop
                    ? 'bg-accent/25 text-accent-ink ring-1 ring-accent/60'
                    : 'text-ink-2 hover:bg-ink/10'
                }`}
                title="逐句复读 (R)"
              >
                <Repeat1 className="size-4" strokeWidth={1.5} />
                <span className="hidden whitespace-nowrap xl:inline">逐句复读</span>
              </button>

              <button
                type="button"
                onClick={handleToggleABButton}
                className={`flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-medium transition-colors ${
                  abRange || abPendingStart
                    ? 'bg-ok/15 text-ok ring-1 ring-ok/40'
                    : 'text-ink-2 hover:bg-ink/10'
                }`}
                title="A-B 复读"
              >
                <Repeat2 className="size-4" strokeWidth={1.5} />
                <span className="hidden whitespace-nowrap xl:inline">AB复读</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSkipSpace((v) => {
                    const n = !v;
                    showToast(n ? '已开启跳过无字幕空白' : '已关闭跳过空白');
                    return n;
                  });
                }}
                className={`flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-medium transition-colors ${
                  skipSpace
                    ? 'bg-accent/25 text-accent-ink ring-1 ring-accent/60'
                    : 'text-ink-2 hover:bg-ink/10'
                }`}
                title="自动跳过无字幕空白片段"
              >
                <FastForward className="size-4" strokeWidth={1.5} />
                <span className="hidden whitespace-nowrap xl:inline">跳过空白</span>
              </button>
              <button
                type="button"
                onClick={() => setShelterOn((s) => !s)}
                className={`flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-medium transition-colors ${
                  shelterOn
                    ? 'bg-accent-ink/20 text-accent-ink ring-1 ring-accent-ink/50'
                    : 'text-ink-2 hover:bg-ink/10'
                }`}
                title="遮挡板（遮盖画面硬字幕练盲听，快捷键 S）"
              >
                <EyeOff className="size-4" strokeWidth={1.5} />
                <span className="hidden whitespace-nowrap xl:inline">遮挡板</span>
              </button>

              {/* Speed selector */}
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setSpeedMenuOpen((o) => !o)}
                  className="flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg bg-ink/5 px-1.5 text-[11px] font-medium tabular-nums text-ink transition-colors hover:bg-ink/15"
                  title="播放倍速"
                >
                  <Gauge className="size-4 text-accent-ink" strokeWidth={1.5} />
                  <span>{playbackRate % 1 === 0 ? playbackRate.toFixed(1) : playbackRate}x</span>
                </button>
                {speedMenuOpen && (
                  <div className="absolute bottom-10 right-0 z-40 w-28 rounded-xl border border-line-strong bg-panel p-1.5 shadow-2xl">
                    {SPEED_OPTIONS.map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => {
                          setPlaybackRate(sp);
                          setSpeedMenuOpen(false);
                        }}
                        className={`block w-full rounded-lg px-3 py-1.5 text-left text-xs font-medium tabular-nums ${
                          playbackRate === sp
                            ? 'bg-accent text-white'
                            : 'text-ink hover:bg-ink/10'
                        }`}
                      >
                        {sp}x
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex min-w-0 items-center justify-end gap-1">
              {/* 公网播放固定 480p：只显示状态，不再提供「原画」切换 */}
              <span
                title={qualityHint}
                className={`flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-medium tabular-nums ${
                  qualityLabel === '480p' ? 'bg-accent-ink/15 text-accent-ink' : 'text-accent-ink'
                }`}
              >
                <MonitorPlay className="size-4" strokeWidth={1.5} />
                <span className="whitespace-nowrap">{qualityLabel}</span>
              </span>

              <button
                type="button"
                onClick={cycleSubtitleMode}
                className={`flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-medium transition-colors ${
                  prefs.subtitleMode !== 'hidden'
                    ? 'text-accent-ink hover:bg-ink/10'
                    : 'text-ink-3 hover:bg-ink/10'
                }`}
                title="切换字幕显示模式 (V)"
              >
                <Captions className="size-4" strokeWidth={1.5} />
                <span className="hidden whitespace-nowrap xl:inline">
                  {prefs.subtitleMode === 'bilingual'
                    ? '双语'
                    : prefs.subtitleMode === 'primary'
                      ? '仅英'
                      : prefs.subtitleMode === 'secondary'
                        ? '仅中'
                        : '隐藏'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const v = videoRef.current;
                  if (!v) return;
                  v.muted = !v.muted;
                  setIsMuted(v.muted);
                }}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-ink/10"
                title={isMuted ? '取消静音' : '静音'}
              >
                {isMuted ? <VolumeX className="size-4 text-red-400" strokeWidth={1.5} /> : <Volume2 className="size-4" strokeWidth={1.5} />}
              </button>

              <button
                type="button"
                onClick={toggleShadowMode}
                className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-ink/10 ${
                  shadowMode ? 'text-accent-ink' : 'text-ink-2'
                }`}
                title="跟读模式（整屏手势 + 只读字幕）"
              >
                <AudioLines className="size-4" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={toggleFullscreen}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-ink/10"
                title="全屏分屏精读"
              >
                {isFullscreen ? <Minimize className="size-4" strokeWidth={1.5} /> : <Maximize className="size-4" strokeWidth={1.5} />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* RIGHT PANEL: Pad Horizontal Subtitle Drawer (view_player_subtitle_list) */}
      {drawerOpen && (
        <aside className="relative flex min-h-0 w-full flex-1 flex-col border-t border-line bg-panel md:h-full md:w-[368px] md:flex-none md:border-l md:border-t-0 lg:w-[420px] xl:w-[460px]">
          {/* 词标记图例：颜色之外用线型区分（点线/虚线），色盲也能分辨 */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1.5 text-[10px] leading-4 text-ink-3">
            <span className="flex items-center gap-1">
              <span aria-hidden className="inline-block h-0 w-4 border-b-2 border-dotted border-ok" />
              考纲词 · 要记
            </span>
            <span className="flex items-center gap-1">
              <span aria-hidden className="inline-block h-0 w-4 border-b border-dotted border-ink-3/60" />
              核心词 · 眼熟
            </span>
            <span className="flex items-center gap-1">
              <span aria-hidden className="inline-block h-0 w-4 border-b border-dashed border-ink-3/40" />
              非考纲 · 不用记
            </span>
          </div>
          {/* Panel Header + Collapse */}
          <div className="flex h-12 items-center justify-between gap-2 border-b border-line px-3 py-0">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="relative hidden h-8 w-8 items-center justify-center rounded-lg text-accent-ink transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-ink/10 md:inline-flex"
                title="收起右侧字幕栏"
              >
                <ChevronRight className="size-4" strokeWidth={1.5} />
              </button>
              <div className="min-w-0">
                <div className="truncate text-[13px] font-medium leading-4 text-ink">
                  字幕精读 · {cues.length} 句
                </div>
                <div className="mt-0.5 flex min-w-0 items-center gap-2 text-[10px] leading-4">
                  {/* 公网只有 480p：这里只做状态显示，不再有「切换原画/切换 480p」入口 */}
                  <span className="min-w-0 truncate font-medium tabular-nums text-ink-3">
                    {playingOffline ? '离线' : qualityLabel}
                  </span>
                  {media.vocab && (
                    <CoreStandardBadge data={media.vocab} title={media.title} className="text-[10px] shrink-0" hideTarget dense />
                  )}
                  {/* 在线人数：全站只保留这一处（与「本集元信息」同排，移动/桌面都可见） */}
                  <span className="hidden text-ink-3/40 min-[380px]:inline" aria-hidden>·</span>
                  <PresenceBadge mediaId={media.id} compact />
                </div>
              </div>
            </div>

            {/* Tool icons matching APK lyFuncs：左组=内容工具，右组=列表操作 */}
            <div className="flex shrink-0 items-center gap-1">
              <div className="hidden items-center gap-1 xl:flex">
                <button
                  type="button"
                  onClick={() => setPatternOpen(true)}
                  className="relative flex h-8 w-8 items-center justify-center rounded-lg text-ink-2 transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-ink/10 hover:text-accent-ink"
                  title="本集句式（按出现频率）→ 句式本"
                >
                  <BookMarked className="size-4" strokeWidth={1.5} />
                </button>

                <button
                  type="button"
                  onClick={() => setExamModalOpen(true)}
                  className="relative flex h-8 w-8 items-center justify-center rounded-lg text-ink-2 transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-ink/10 hover:text-accent-ink"
                  title="考纲词汇分析 (CET4/6/IELTS/GRE)"
                >
                  <GraduationCap className="size-4" strokeWidth={1.5} />
                </button>

                <button
                  type="button"
                  onClick={() => setToolsOpen(true)}
                  className="relative flex h-8 w-8 items-center justify-center rounded-lg text-ink-2 transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-ink/10 hover:text-accent-ink"
                  title="时间轴校准 / 导入字幕 / 导出台词本PDF"
                >
                  <FileSliders className="size-4" strokeWidth={1.5} />
                </button>
              </div>

              <div className="mx-1 hidden h-4 w-px shrink-0 bg-line xl:block" />

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleToggleCollectOnly}
                  className={`relative flex h-8 w-8 items-center justify-center rounded-lg transition-colors after:absolute after:-inset-1.5 after:content-[''] ${
                    collectOnly
                      ? 'bg-accent-ink/20 text-accent-ink'
                      : 'text-ink-2 hover:bg-ink/10 hover:text-accent-ink'
                  }`}
                  title="只看/循环收藏句"
                >
                  <Star className={`size-4 ${collectOnly ? 'fill-accent-ink' : ''}`} strokeWidth={1.5} />
                </button>

                <button
                  type="button"
                  onClick={() => setFilterMarkedInList((v) => !v)}
                  className={`relative flex h-8 w-8 items-center justify-center rounded-lg transition-colors after:absolute after:-inset-1.5 after:content-[''] ${
                    filterMarkedInList
                      ? 'bg-accent/25 text-accent-ink'
                      : 'text-ink-2 hover:bg-ink/10'
                  }`}
                  title="筛选列表仅显示收藏与笔记句"
                >
                  <ListFilter className="size-4" strokeWidth={1.5} />
                </button>

                {canEdit && (
                  <button
                    type="button"
                    onClick={() => { void startSubtitleRegen(); }}
                    className="relative hidden h-8 w-8 items-center justify-center rounded-lg text-ink-2 transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-ink/10 hover:text-accent-ink xl:inline-flex"
                    title="重新生成双语字幕（整片识别 + 翻译，旧字幕自动备份）"
                  >
                    <Languages className="size-4" strokeWidth={1.5} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    const next = !prefs.autoCenter;
                    updatePrefs({ ...prefs, autoCenter: next });
                    dispatchFollow({ type: 'toggle', enabled: next }, next);
                    if (next) requestAnimationFrame(() => centerActiveCueRef.current?.({ smooth: false }));
                    showToast(next ? '已开启字幕跟随' : '已关闭字幕跟随');
                  }}
                  className={`relative flex h-8 w-8 items-center justify-center rounded-lg transition-colors after:absolute after:-inset-1.5 after:content-[''] ${
                    prefs.autoCenter
                      ? 'bg-ok/20 text-ok'
                      : 'text-ink-2 hover:bg-ink/10'
                  }`}
                  title="自动居中当前播放句"
                >
                  <Crosshair className="size-4" strokeWidth={1.5} />
                </button>
              </div>

              {/* <xl：内容工具收进浮层，给标题留出完整空间 */}
              <div className="relative xl:hidden">
                <button
                  type="button"
                  onClick={() => setPanelMenuOpen((v) => !v)}
                  aria-expanded={panelMenuOpen}
                  className="relative flex h-8 w-8 items-center justify-center rounded-lg text-ink-2 transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-ink/10 hover:text-accent-ink"
                  title="更多内容工具"
                >
                  <MoreHorizontal className="size-4" strokeWidth={1.5} />
                </button>
                {panelMenuOpen && (
                  <div className="absolute right-0 top-10 z-40 w-44 rounded-xl border border-line-strong bg-panel p-1.5 shadow-2xl">
                    <button
                      type="button"
                      onClick={() => { setPatternOpen(true); setPanelMenuOpen(false); }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] text-ink hover:bg-ink/10"
                    >
                      <BookMarked className="size-4 shrink-0" strokeWidth={1.5} />
                      本集句式
                    </button>
                    <button
                      type="button"
                      onClick={() => { setExamModalOpen(true); setPanelMenuOpen(false); }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] text-ink hover:bg-ink/10"
                    >
                      <GraduationCap className="size-4 shrink-0" strokeWidth={1.5} />
                      考纲词汇分析
                    </button>
                    <button
                      type="button"
                      onClick={() => { setToolsOpen(true); setPanelMenuOpen(false); }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] text-ink hover:bg-ink/10"
                    >
                      <FileSliders className="size-4 shrink-0" strokeWidth={1.5} />
                      时间轴 / 导入 / 导出
                    </button>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => { setPanelMenuOpen(false); void startSubtitleRegen(); }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] text-ink hover:bg-ink/10"
                      >
                        <Languages className="size-4 shrink-0" strokeWidth={1.5} />
                        重新生成字幕
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {(regenJob?.status === 'queued' || regenJob?.status === 'running') && (
            <div className="flex items-center gap-2 border-b border-line bg-panel px-4 py-2 text-[10px]">
              <span className="shrink-0 text-accent-ink">字幕生成 {regenJob.progress}%</span>
              <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-line">
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${regenJob.progress}%` }} />
              </div>
            </div>
          )}

          {/* Scrollable Cue List (itemview_player_subtitle_list) */}
          <div
            ref={listContainerRef}
            data-testid="cue-list"
            data-anchor-cue={anchorCueIndex}
            role="list"
            aria-label="字幕列表"
            tabIndex={0}
            onScroll={(e) => {
              const el = e.currentTarget;
              const top = el.scrollTop;
              const prev = lastListScrollRef.current;
              const delta = top - prev;
              if (Date.now() < programmaticScrollUntilRef.current) {
                // 我们自己的滚动，不算用户接管
                lastListScrollRef.current = top;
                return;
              }
              if (Math.abs(delta) > 3) {
                // 往下翻（看后面内容）→ 收起顶栏；往回翻或到顶部 → 展开
                if (!episodesOpen) {
                  const nextOpen = delta < 0 || top < 24;
                  if (nextOpen) headerTouchedRef.current = true;
                  setHeaderOpen(nextOpen);
                }
                // 只认「意图事件」(wheel/touch/滚动条/键盘/选区)，不靠位移猜用户：
                // 布局变化、滚动锚定、程序化滚动都会产生 scroll 事件。
              }
              lastListScrollRef.current = top;
              // 自己滚回当前句的舒适带 → 软恢复跟随（不主动滚动）
              if (followDetachedRef.current && anchorCueIndex >= 0) {
                const row = cueRowRefs.current.get(anchorCueIndex);
                if (row) {
                  const cRect = el.getBoundingClientRect();
                  const rRect = row.getBoundingClientRect();
                  if (isRowComfortable({
                    rowTop: rRect.top - cRect.top + el.scrollTop,
                    rowHeight: rRect.height || row.offsetHeight || 48,
                    scrollTop: el.scrollTop,
                    viewportHeight: el.clientHeight
                  })) {
                    dispatchFollow({ type: 'active-comfortable' });
                  }
                }
              }
            }}
            onWheel={(e) => {
              const el = e.currentTarget;
              const atTop = el.scrollTop <= 0;
              const atBottom = el.scrollTop >= el.scrollHeight - el.clientHeight - 1;
              // 窗口化：滚到已挂载内容的边界还想继续 → 扩窗并视为「用户在看别处」（接管跟随），
              // 否则新加载的句子下一秒就会被跟随滚动抢回
              // 向上扩窗会把行插到视口上方，浏览器的滚动锚定会改写 scrollTop（看着像被抢走）。
              // 这里只保留「加载前面 N 句」按钮，用户手动点，滚动位置不变。
              if (e.deltaY < 0 && atTop && cueWindow.start > 0) {
                if (prefs.autoCenter) detachFollow();
                return;
              }
              if (e.deltaY > 0 && atBottom && cueWindow.end < cueWindow.total) {
                growCueWindow('bottom');
                if (prefs.autoCenter) detachFollow();
                return;
              }
              // 已经在边界还往外滚：页面滚不动，不算接管
              if ((e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom)) return;
              if (prefs.autoCenter) detachFollow();
            }}
            onPointerDown={(e) => {
              // 拖动滚动条 = 明确接管；点击正文不算（点词/点句要保留跟随）
              const el = e.currentTarget;
              const rect = el.getBoundingClientRect();
              if (e.clientX >= rect.right - 14 && prefs.autoCenter) detachFollow();
            }}
            onKeyDown={(e) => {
              if (!prefs.autoCenter) return;
              if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) detachFollow();
            }}
            onTouchStart={(e) => {
              listTouchStartYRef.current = e.touches[0]?.clientY ?? null;
            }}
            onTouchMove={(e) => {
              const startY = listTouchStartYRef.current;
              const y = e.touches[0]?.clientY;
              // 只有真正上下滑动超过 10px 才算"手动调位置"；点词/轻触不打断跟随
              if (startY == null || y == null || Math.abs(y - startY) < 10) return;
              if (prefs.autoCenter) detachFollow();
            }}
            className="relative flex-1 divide-y divide-line overflow-y-auto bg-deep outline-none"
          >
            {cues.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <Captions className="h-10 w-10 text-ink-3" />
                <div className="text-sm font-medium text-ink-2">
                  当前视频暂无外挂字幕
                </div>
                <p className="max-w-xs text-xs text-ink-3">
                  如 Modern Family 原盘剧集暂未匹配同名字幕文件，你可以直接上传本地 .srt / .vtt / .srtx 字幕绑定到此集。
                </p>
                <button
                  type="button"
                  onClick={() => setToolsOpen(true)}
                  className="rounded-xl bg-accent px-4 py-2 text-xs font-medium text-white hover:bg-accent/90"
                >
                  上传 / 绑定字幕文件
                </button>
              </div>
            ) : visibleCues.length === 0 ? (
              <div className="py-12 text-center text-xs text-ink-3">
                暂无已收藏或做笔记的句子
              </div>
            ) : (
              <>
                {cueWindow.start > 0 && (
                  <button
                    type="button"
                    data-testid="cue-load-earlier"
                    ref={cueTopRef}
                    onClick={() => growTopWithAnchor()}
                    className="flex w-full items-center justify-center gap-1 bg-panel px-3.5 py-2 text-[11px] text-ink-3 transition-colors hover:bg-ink/5 hover:text-accent-ink"
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                    <span>加载前面 {Math.min(CUE_WINDOW_STEP, cueWindow.start)} 句</span>
                  </button>
                )}
                {visibleCues.slice(cueWindow.start, cueWindow.end).map((cue) => {
                  const isActive = cue.index === activeCueIndex;
                  // 首屏只为活跃/已收藏/有笔记的行渲染图标按钮，其余行水合后按 hover 显示
                  const showCueActions = isActive || cue.isMarked || Boolean(cue.noteText) || cueActionsReady;
                  return (
                    <div
                      key={cue.index}
                      data-testid="cue-row"
                      data-cue-index={cue.index}
                      data-start-ms={cue.startMs}
                      data-end-ms={cue.endMs}
                      data-active={isActive ? 'true' : undefined}
                      aria-current={isActive ? 'true' : undefined}
                      ref={(el) => {
                        if (el) cueRowRefs.current.set(cue.index, el);
                        else cueRowRefs.current.delete(cue.index);
                      }}
                      onClick={() => {
                        singleLoopLockRef.current = cue.index;
                        setLoopIteration(1);
                        seekToMs(cue.startMs, true);
                      }}
                      className={`group relative cursor-pointer px-3.5 py-3 transition-colors ${
                        isActive ? 'bg-ink/10' : 'hover:bg-ink/5'
                      }`}
                    >
                      {/* Left collect/note vertical bar matching APK lineCollect & lineNote */}
                      {cue.isMarked && (
                        <div className="absolute bottom-2 left-0 top-2 w-1 rounded-r bg-accent-ink" />
                      )}
                      {cue.noteText && (
                        <div
                          className={`absolute bottom-2 top-2 w-1 rounded-r bg-accent ${
                            cue.isMarked ? 'left-1' : 'left-0'
                          }`}
                        />
                      )}

                      {/* Top Meta Row: Playing indicator + index + timestamp + quick actions */}
                      {/* 固定 h-6：快捷操作出现/消失不改变行高，避免滚动位置抖动 */}
                      <div className="flex h-6 items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-mono text-[11px] font-medium text-ok">
                          {isActive && (
                            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-ok" />
                          )}
                          <span>
                            {cue.index + 1} · {formatMsClock(cue.startMs)}
                          </span>
                        </div>

                        {showCueActions && (
                          <div
                            className={`items-center gap-2 transition-opacity ${
                              isActive || cue.isMarked || cue.noteText
                                ? 'flex'
                                : 'hidden group-hover:flex sm:flex sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100'
                            }`}
                            onClick={(e) => e.stopPropagation()}
                          >
                          <button
                            type="button"
                            onClick={() => speakWithBrowser(cue.primaryText, prefs.accent === 'uk' ? 'en-GB' : 'en-US', 0.92)}
                            className="relative flex h-6 w-6 items-center justify-center rounded text-ink-2 transition-colors after:absolute after:-inset-2.5 after:content-[''] hover:bg-ink/10 hover:text-accent-ink"
                            title="整句朗读"
                          >
                            <Volume2 className="size-4" strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePickCueForAB(cue)}
                            className={`relative flex h-6 min-w-6 items-center justify-center rounded px-1 text-[10px] font-medium tabular-nums transition-colors after:absolute after:-inset-2 after:content-[''] ${
                              abPendingStart?.index === cue.index
                                ? 'bg-emerald-500 text-slate-950'
                                : 'text-ink-2 hover:bg-ink/10 hover:text-ok'
                            }`}
                            title="设为 A-B 复读起止句"
                          >
                            AB
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleMarkCue(cue)}
                            className={`relative flex h-6 w-6 items-center justify-center rounded transition-colors after:absolute after:-inset-2 after:content-[''] ${
                              cue.isMarked
                                ? 'text-accent-ink'
                                : 'text-ink-2 hover:bg-ink/10 hover:text-accent-ink'
                            }`}
                            title={cue.isMarked ? '取消收藏' : '收藏该句'}
                          >
                            <Star className={`size-4 ${cue.isMarked ? 'fill-accent-ink' : ''}`} strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingNoteCue(cue)}
                            className={`relative flex h-6 w-6 items-center justify-center rounded transition-colors after:absolute after:-inset-2 after:content-[''] ${
                              cue.noteText
                                ? 'text-accent-ink'
                                : 'text-ink-2 hover:bg-ink/10 hover:text-accent-ink'
                            }`}
                            title="添加/编辑笔记"
                          >
                            <MessageSquarePlus className="size-4" strokeWidth={1.5} />
                          </button>
                          </div>
                        )}
                      </div>

                      {/* Primary English Subtitle (clickable words!) —— 跟随字幕模式：双语/仅英/隐藏时显示 */}
                      {(prefs.subtitleMode === 'bilingual' ||
                        prefs.subtitleMode === 'primary' ||
                        prefs.subtitleMode === 'hidden') && (
                        <div className={`mt-1.5 text-[15px] font-medium leading-relaxed text-accent-ink ${
                          prefs.subtitleMode === 'hidden' ? 'invisible select-none' : ''
                        }`}>
                          <ClickableSubtitleLine
                            text={cue.primaryText}
                            savedWords={prefs.highlightSavedWords ? savedWords : undefined}
                            examWords={examWords}
                            activeWord={wordPopup?.rawWord}
                            isCoreWord={isCoreWord}
                            onWordClick={(w, rect) => handleWordClick(w, cue, rect)}
                          />
                        </div>
                      )}

                      {/* Secondary Chinese Subtitle —— 跟随字幕模式：双语/仅中/隐藏时显示 */}
                      {(prefs.subtitleMode === 'bilingual' ||
                        prefs.subtitleMode === 'secondary' ||
                        prefs.subtitleMode === 'hidden') && cue.secondaryText && (
                        <div className={`mt-1 text-[13px] leading-relaxed text-ink-2/85 ${
                          prefs.subtitleMode === 'hidden' ? 'invisible select-none' : ''
                        }`}>
                          {cue.secondaryText}
                        </div>
                      )}

                      {/* Note badge */}
                      {cue.noteText && (
                        <div className={`mt-2 flex items-start gap-1.5 rounded-md border border-accent/30 bg-accent/10 px-2 py-1 text-xs text-ink-2 ${
                          prefs.subtitleMode === 'hidden' ? 'invisible select-none' : ''
                        }`}>
                          <NotebookPen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-ink" />
                          <span>{cue.noteText}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
                {cueWindow.end < cueWindow.total && (
                  <button
                    type="button"
                    data-testid="cue-load-more"
                    ref={cueBottomRef}
                    onClick={() => growCueWindow('bottom')}
                    className="flex w-full items-center justify-center gap-1 bg-panel px-3.5 py-2 text-[11px] text-ink-3 transition-colors hover:bg-ink/5 hover:text-accent-ink"
                  >
                    <span>加载更多（还剩 {cueWindow.total - cueWindow.end} 句）</span>
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}
          </div>

          {/* Resume auto-center floating pill (guide_sub_auto_center) */}
          {shouldShowResumePill({ enabled: prefs.autoCenter, detached: followDetached }, anchorCueIndex >= 0) && (
            <button
              type="button"
              data-testid="follow-resume"
              onClick={() => {
                dispatchFollow({ type: 'seek' });
                centerActiveCue({ smooth: true });
              }}
              className="absolute bottom-4 right-4 z-30 flex items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-xs font-medium text-white shadow-lg hover:bg-accent/90"
            >
              <LocateFixed className="size-4" strokeWidth={1.5} />
              <span>回到当前句</span>
              {anchorCue && <span className="font-mono tabular-nums opacity-80">{formatMsClock(anchorCue.startMs)}</span>}
            </button>
          )}
        </aside>
      )}

      {/* 移动端底部控制条：单手可达（播放/上一句/下一句 + 模式开关） */}
      <div
        className="z-30 shrink-0 border-t border-line bg-deep/98 px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 md:hidden"
        style={{
          display: shadowMode ? 'none' : undefined,
          transition: 'opacity .25s ease',
        }}
      >
        <div className="flex items-center gap-2">
          <span className="w-11 shrink-0 text-right font-mono text-[10px] text-ink-2">{formatMsClock(currentMs)}</span>
          <input
            type="range"
            min={0}
            max={Math.max(1000, durationMs)}
            value={Math.min(currentMs, Math.max(1000, durationMs))}
            onChange={(e) => {
              const ms = Number(e.target.value);
              lastSeekAtRef.current = Date.now();
              if (videoRef.current) videoRef.current.currentTime = ms / 1000;
              setCurrentMs(ms);
              dispatchFollow({ type: 'seek' });
            }}
            className="h-1.5 min-w-0 flex-1 cursor-pointer accent-accent"
          />
          <span className="w-11 shrink-0 font-mono text-[10px] text-ink-2">{formatMsClock(durationMs)}</span>
        </div>

        {/* Row 1 · 传输：上一句 / 播放 48px / 下一句 —— 三键严格居中，
            左右各留 1fr 占位，倍速不再挂在右侧当"多余的第 4 个" */}
        <div className="mt-2 grid grid-cols-[1fr_auto_1fr] items-center">
          <span aria-hidden />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={jumpPrevCue}
              disabled={cues.length === 0}
              aria-label="上一句"
              title="上一句"
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-control text-ink-2 active:bg-ink/10 disabled:opacity-30"
            >
              <SkipBack className="size-5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? '暂停' : '播放'}
              title={isPlaying ? '暂停' : '播放'}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-lg shadow-black/20 active:scale-[0.97]"
            >
              {isPlaying
                ? <Pause className="h-5 w-5" strokeWidth={1.5} />
                : <Play className="ml-0.5 h-5 w-5" strokeWidth={1.5} />}
            </button>
            <button
              type="button"
              onClick={jumpNextCue}
              disabled={cues.length === 0}
              aria-label="下一句"
              title="下一句"
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-control text-ink-2 active:bg-ink/10 disabled:opacity-30"
            >
              <SkipForward className="size-5" strokeWidth={1.5} />
            </button>

          </div>
          <div className="flex justify-end">
            {/* 公网播放固定 480p：状态只可能是「480p / 转码 n% / 离线」 */}
            <span
              title={qualityHint}
              className={`flex h-11 min-w-11 items-center justify-center gap-1 rounded-control px-2 text-[11px] font-medium tabular-nums ${
                qualityLabel === '480p'
                  ? 'bg-accent-ink/15 text-accent-ink ring-1 ring-accent-ink/40'
                  : 'text-accent-ink'
              }`}
            >
              <MonitorPlay className="h-4 w-4" strokeWidth={1.5} />
              <span className="whitespace-nowrap">{qualityLabel}</span>
            </span>
          </div>
        </div>

        {/* Row 2 · 学习动作：每项一键；<380px 时遮挡板收进「更多」 */}
        <div className="mt-2 flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={toggleShadowMode}
            aria-pressed={shadowMode}
            aria-label="跟读模式"
            title="跟读模式"
            className={`flex h-11 w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-control text-[10px] leading-none ${
              shadowMode
                ? 'bg-accent/25 text-accent-ink ring-1 ring-accent/60'
                : 'text-ink-2 active:bg-ink/10'
            }`}
          >
            <AudioLines className="h-4 w-4" strokeWidth={1.5} />
            <span className="whitespace-nowrap">跟读模式</span>
          </button>
          <button
            type="button"
            onClick={handleToggleSingleLoop}
            aria-pressed={singleLoop}
            aria-label="逐句复读"
            title="逐句复读"
            className={`flex h-11 w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-control text-[10px] leading-none ${
              singleLoop
                ? 'bg-accent/25 text-accent-ink ring-1 ring-accent/60'
                : 'text-ink-2 active:bg-ink/10'
            }`}
          >
            <Repeat1 className="h-4 w-4" strokeWidth={1.5} />
            <span className="whitespace-nowrap">逐句复读</span>
          </button>
          <button
            type="button"
            onClick={handleToggleABButton}
            aria-pressed={Boolean(abRange || abPendingStart)}
            aria-label="AB 复读"
            title="AB 复读"
            className={`flex h-11 w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-control text-[10px] leading-none ${
              abRange || abPendingStart
                ? 'bg-ok/15 text-ok ring-1 ring-ok/40'
                : 'text-ink-2 active:bg-ink/10'
            }`}
          >
            <Repeat2 className="h-4 w-4" strokeWidth={1.5} />
            <span className="whitespace-nowrap">AB复读</span>
          </button>
          <button
            type="button"
            onClick={cycleSubtitleMode}
            aria-label="字幕显示模式"
            title="字幕显示模式"
            className={`flex h-11 w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-control text-[10px] leading-none ${
              prefs.subtitleMode === 'hidden' ? 'text-ink-3 active:bg-ink/10' : 'text-accent-ink active:bg-ink/10'
            }`}
          >
            <Captions className="h-4 w-4" strokeWidth={1.5} />
            <span className="whitespace-nowrap">
              {prefs.subtitleMode === 'bilingual'
                ? '双语'
                : prefs.subtitleMode === 'primary'
                  ? '仅英'
                  : prefs.subtitleMode === 'secondary'
                    ? '仅中'
                    : '隐藏'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setShelterOn((v) => !v)}
            aria-pressed={shelterOn}
            aria-label="遮挡板"
            title="遮挡板（遮盖画面硬字幕练盲听）"
            className={`hidden h-11 w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-control text-[10px] leading-none min-[380px]:flex ${
              shelterOn
                ? 'bg-accent-ink/20 text-accent-ink ring-1 ring-accent-ink/50'
                : 'text-ink-2 active:bg-ink/10'
            }`}
          >
            <EyeOff className="h-4 w-4" strokeWidth={1.5} />
            <span className="whitespace-nowrap">遮挡板</span>
          </button>
          <button
            type="button"
            onClick={() => setSpeedMenuOpen((o) => !o)}
            aria-expanded={speedMenuOpen}
            aria-label={`播放倍速 ${playbackRate % 1 === 0 ? playbackRate.toFixed(1) : playbackRate}x`}
            title="播放倍速"
            className={`flex h-11 w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-control text-[10px] leading-none tabular-nums ${
              playbackRate !== 1
                ? 'bg-accent/15 text-accent-ink ring-1 ring-accent/40'
                : 'text-ink-2 active:bg-ink/10'
            }`}
          >
            <Gauge className="h-4 w-4" strokeWidth={1.5} />
            <span className="whitespace-nowrap">
              {playbackRate % 1 === 0 ? playbackRate.toFixed(1) : playbackRate}x
            </span>
          </button>
          <button
            type="button"
            onClick={() => setMobileMoreOpen((v) => !v)}
            aria-expanded={mobileMoreOpen}
            aria-label="更多控制"
            title="更多控制"
            className={`flex h-11 w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-control text-[10px] leading-none ${
              mobileMoreOpen
                ? 'bg-accent/25 text-accent-ink ring-1 ring-accent/60'
                : 'text-ink-2 active:bg-ink/10'
            }`}
          >
            <MoreHorizontal className="h-4 w-4" strokeWidth={1.5} />
            <span className="whitespace-nowrap">更多</span>
          </button>
        </div>
      </div>

      {/* 移动端「更多」底部弹层：低频项集中在这里 */}
      {mobileMoreOpen && (
        <div
          className="fixed inset-0 z-[60] bg-black/55 md:hidden"
          onClick={() => setMobileMoreOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="更多控制"
            onClick={(e) => e.stopPropagation()}
            className="fixed inset-x-0 bottom-0 max-h-[70vh] w-full overflow-y-auto rounded-t-2xl border-t border-line bg-panel pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 text-ink shadow-2xl"
          >
            <div className="mx-auto h-1 w-10 rounded-full bg-line" />
            <div className="mt-1 flex h-11 items-center justify-between gap-2 px-4">
              <span className="text-[13px] font-medium text-ink">更多</span>
              <button
                type="button"
                onClick={() => setMobileMoreOpen(false)}
                aria-label="关闭更多"
                title="关闭更多"
                className="flex h-11 w-11 items-center justify-center rounded-control text-ink-2 active:bg-ink/10"
              >
                <X className="size-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="divide-y divide-line px-4">
              <button
                type="button"
                onClick={() => {
                  setSkipSpace((v) => {
                    const n = !v;
                    showToast(n ? '已开启跳过无字幕空白' : '已关闭跳过空白');
                    return n;
                  });
                }}
                aria-pressed={skipSpace}
                className={`flex h-12 w-full items-center gap-3 text-left active:bg-ink/5 ${
                  skipSpace ? 'text-accent-ink' : 'text-ink-2'
                }`}
              >
                <FastForward className="size-4 shrink-0" strokeWidth={1.5} />
                <span className="flex-1 text-[13px] font-medium">跳过空白</span>
                <span className="font-mono text-xs tabular-nums text-ink-3">{skipSpace ? '开' : '关'}</span>
              </button>

              <div className="min-[380px]:hidden">
                <button
                  type="button"
                  onClick={() => setShelterOn((v) => !v)}
                  aria-pressed={shelterOn}
                  className={`flex h-12 w-full items-center gap-3 text-left active:bg-ink/5 ${
                    shelterOn ? 'text-accent-ink' : 'text-ink-2'
                  }`}
                >
                  <EyeOff className="size-4 shrink-0" strokeWidth={1.5} />
                  <span className="flex-1 text-[13px] font-medium">遮挡板</span>
                  <span className="font-mono text-xs tabular-nums text-ink-3">{shelterOn ? '开' : '关'}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  const v = videoRef.current;
                  if (!v) return;
                  v.muted = !v.muted;
                  setIsMuted(v.muted);
                }}
                aria-pressed={isMuted}
                className="flex h-12 w-full items-center gap-3 text-left text-ink-2 active:bg-ink/5"
              >
                {isMuted
                  ? <VolumeX className="size-4 shrink-0 text-red-400" strokeWidth={1.5} />
                  : <Volume2 className="size-4 shrink-0" strokeWidth={1.5} />}
                <span className="flex-1 text-[13px] font-medium">声音</span>
                <span className="font-mono text-xs tabular-nums text-ink-3">{isMuted ? '静音' : '开'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMoreOpen(false);
                  void toggleFullscreen();
                }}
                aria-pressed={isFullscreen}
                className="flex h-12 w-full items-center gap-3 text-left text-ink-2 active:bg-ink/5"
              >
                {isFullscreen
                  ? <Minimize className="size-4 shrink-0" strokeWidth={1.5} />
                  : <Maximize className="size-4 shrink-0" strokeWidth={1.5} />}
                <span className="flex-1 text-[13px] font-medium">全屏</span>
                <span className="font-mono text-xs tabular-nums text-ink-3">
                  {isFullscreen ? '开' : '关'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMoreOpen(false);
                  setSettingsOpen(true);
                }}
                className="flex h-12 w-full items-center gap-3 text-left text-ink active:bg-ink/5"
              >
                <Settings className="size-4 shrink-0 text-ink-2" strokeWidth={1.5} />
                <span className="flex-1 text-[13px] font-medium">播放设置</span>
                <ChevronRight className="h-4 w-4 text-ink-3" strokeWidth={1.5} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 移动端：倍速底部弹层（桌面菜单在隐藏的坞里，手机上必须单独给一个） */}
      {speedMenuOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-end bg-black/55 md:hidden"
          onClick={() => setSpeedMenuOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="播放倍速"
            className="w-full rounded-t-2xl border-t border-line bg-panel px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex h-11 items-center justify-between px-1">
              <span className="text-[13px] font-medium text-ink-2">播放倍速</span>
              <button
                type="button"
                onClick={() => setSpeedMenuOpen(false)}
                aria-label="关闭播放倍速"
                title="关闭播放倍速"
                className="flex h-11 w-11 items-center justify-center rounded-control text-ink-2 active:bg-ink/10"
              >
                <X className="size-4" strokeWidth={1.5} />
              </button>
            </div>
            <div className="grid grid-cols-6 gap-2">
              {SPEED_OPTIONS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => {
                    setPlaybackRate(sp);
                    setSpeedMenuOpen(false);
                    showToast(`倍速 ${sp}x`);
                  }}
                  aria-pressed={Math.abs(playbackRate - sp) < 0.001}
                  className={`h-11 rounded-control text-[13px] font-medium tabular-nums ring-1 ${
                    Math.abs(playbackRate - sp) < 0.001
                      ? 'bg-accent text-white ring-accent/60'
                      : 'bg-ink/5 text-ink ring-line'
                  }`}
                >
                  {sp}x
                </button>
              ))}
            </div>
            <div className="mt-2 text-center text-[11px] text-ink-3">
              长按视频画面 = 2x 临时加速
            </div>
          </div>
        </div>
      )}

      {/* 跟读模式：透明遮罩层（不改动播放器布局，只负责手势 + 指引） */}
      {shadowMode && (
        <div
          data-shadow-gesture="true"
          data-word-mode={wordModeOn ? 'true' : 'false'}
          className="fixed inset-0 z-[85]"
          style={{
            touchAction: 'none',
            background:
              'radial-gradient(ellipse 120% 78% at 50% 46%, rgba(0,0,0,0) 46%, rgba(0,0,0,0.30) 78%, rgba(0,0,0,0.52) 100%)',
          }}
        >
          <style>{`
            @keyframes pvL { 0%,100% { transform: translateX(6px); opacity:.45 } 45% { transform: translateX(-8px); opacity:1 } }
            @keyframes pvR { 0%,100% { transform: translateX(-6px); opacity:.45 } 45% { transform: translateX(8px); opacity:1 } }
            @keyframes pvU { 0%,100% { transform: translateY(6px); opacity:.45 } 45% { transform: translateY(-8px); opacity:1 } }
            @keyframes pvD { 0%,100% { transform: translateY(-6px); opacity:.45 } 45% { transform: translateY(8px); opacity:1 } }
            @keyframes pvDotL { 0% { transform: translateX(26px); opacity:0 } 25% { opacity:1 } 75% { opacity:1 } 100% { transform: translateX(-26px); opacity:0 } }
            @keyframes pvDotR { 0% { transform: translateX(-26px); opacity:0 } 25% { opacity:1 } 75% { opacity:1 } 100% { transform: translateX(26px); opacity:0 } }
          `}</style>

          {/* 进入时的动效演示：只在中间压一层半透明卡片，四周不动整体遮罩 */}
          <div
            className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-500 ${
              guideOn ? 'opacity-100' : 'opacity-0'
            }`}
          >
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-2xl bg-black/90 px-6 py-4 ring-1 ring-white/15 shadow-2xl backdrop-blur-md">
              {[
                { k: 'left', arrow: '←', anim: 'pvL', dot: 'pvDotL', label: '上一句' },
                { k: 'right', arrow: '→', anim: 'pvR', dot: 'pvDotR', label: '下一句' },
                { k: 'up', arrow: '↑', anim: 'pvU', label: '加速' },
                { k: 'down', arrow: '↓', anim: 'pvD', label: '减速' },
              ].map((h) => (
                <div key={h.k} className="flex items-center gap-2.5">
                  <span className="relative flex h-8 w-12 items-center justify-center overflow-hidden rounded-full bg-white/10">
                    <span
                      className="text-[17px] font-medium text-white"
                      style={{ animation: `${h.anim} 1.5s ease-in-out infinite` }}
                    >
                      {h.arrow}
                    </span>
                    {h.dot && (
                      <span
                        className="absolute h-1.5 w-1.5 rounded-full bg-accent-ink"
                        style={{ animation: `${h.dot} 1.5s ease-in-out infinite` }}
                      />
                    )}
                  </span>
                  <span className="text-[13px] font-medium text-white/90">{h.label}</span>
                </div>
              ))}
              <div className="col-span-2 border-t border-white/10 pt-2 text-center text-[11px] leading-relaxed text-white/60">
                长按 = 单词模式（松开不退出）· 音量键切词 · 点屏幕退出
              </div>
            </div>
          </div>

          {/* 滑动时的单方向反馈：贴边、高对比、带方向动效 */}
          {shadowHint && (
            <div className="pointer-events-none absolute inset-0">
              {(() => {
                const conf: Record<string, { arrow: string; anim: string; label: string; cls: string }> = {
                  left: { arrow: '←', anim: 'pvL', label: '上一句', cls: 'left-3 top-[46%] -translate-y-1/2' },
                  right: { arrow: '→', anim: 'pvR', label: '下一句', cls: 'right-3 top-[46%] -translate-y-1/2' },
                  up: { arrow: '↑', anim: 'pvU', label: '加速', cls: 'left-1/2 top-[14%] -translate-x-1/2' },
                  down: { arrow: '↓', anim: 'pvD', label: '减速', cls: 'left-1/2 bottom-[27%] -translate-x-1/2' },
                };
                const c = conf[shadowHint];
                if (!c) return null;
                return (
                  <span className={`absolute flex items-center gap-1.5 rounded-full bg-black/90 px-3 py-1.5 ring-1 ring-white/30 shadow-xl backdrop-blur-sm ${c.cls}`}>
                    <span
                      className="text-[16px] font-medium text-white"
                      style={{ animation: `${c.anim} 1.1s ease-in-out infinite` }}
                    >
                      {c.arrow}
                    </span>
                    <span className="text-[12px] font-medium text-white/90">{c.label}</span>
                  </span>
                );
              })()}
            </div>
          )}

          {/* 顶部：被动信息 + 一个「手势」重播入口 */}
          <div
            className="absolute inset-x-0 top-0 flex items-center justify-center gap-2 px-3"
            style={{ paddingTop: 'max(4.9rem, calc(env(safe-area-inset-top) + 4.2rem))' }}
          >
            <span className="pointer-events-none rounded-full bg-black/55 px-2.5 py-1 font-mono text-[11px] text-white/75 ring-1 ring-white/10">
              跟读中 · {playbackRate}x
            </span>
            <span className="pointer-events-none rounded-full bg-black/55 px-2.5 py-1 font-mono text-[11px] text-white/60 ring-1 ring-white/10">
              {nearestCueIndex >= 0 ? `${nearestCueIndex + 1} / ${cues.length}` : ''}
            </span>
            <button
              type="button"
              onClick={playGuide}
              className="rounded-full bg-white/12 px-2.5 py-1 text-[11px] font-medium text-white/85 ring-1 ring-white/20"
            >
              ? 手势
            </button>
          </div>

          {/* 单词模式提示：手机看不到屏幕也知道现在是「逐词」而不是「整句」 */}
          {wordModeOn && (
            <div
              className="pointer-events-none absolute inset-x-0 top-0 flex justify-center px-3"
              style={{ paddingTop: 'max(8.6rem, calc(env(safe-area-inset-top) + 7.8rem))' }}
            >
              <span className="rounded-full bg-accent/90 px-3 py-1.5 text-[11px] font-medium text-white shadow-lg ring-1 ring-white/25">
                单词模式 · 音量+ 上一个 / 音量− 下一个 · 点屏幕退出
              </span>
            </div>
          )}

          {/* 单词针（独立组件：拖动只重渲染这一块） */}
          <WordRail store={wordRailStoreRef.current!} />

          {/* 底部操作面板：实心渐变底，避免字幕从按钮缝里透出来 */}
          <div
            className="absolute inset-x-0 rounded-t-2xl px-4 pt-3 backdrop-blur-md"
            style={{
              bottom: 0,
              paddingBottom: 'calc(env(safe-area-inset-bottom) + 0.9rem)',
              background: 'rgba(8,9,12,0.88)',
              borderTop: '1px solid rgba(255,255,255,0.08)',
            }}
          >
            <div className="pointer-events-none mx-1">
              <div className="h-1 overflow-hidden rounded-full bg-white/20">
                <div
                  className="h-full rounded-full bg-white/70"
                  style={{ width: `${Math.min(100, Math.max(0, (currentMs / Math.max(1, durationMs)) * 100))}%` }}
                />
              </div>
              <div className="mt-1 flex justify-between font-mono text-[10px] text-white/50">
                <span>{formatMsClock(currentMs)}</span>
                <span>{formatMsClock(durationMs)}</span>
              </div>
            </div>
            <div className="mt-2.5 flex items-center gap-3">
              <button
                type="button"
                onClick={handleToggleSingleLoop}
                className={`flex-1 rounded-2xl text-[14px] font-medium shadow-lg ring-1 transition-colors ${
                  singleLoop
                    ? 'bg-accent text-white ring-accent/60'
                    : 'bg-white/10 text-white/80 ring-white/20'
                }`}
                style={{ height: 48 }}
              >
                重复本句 · {singleLoop ? '开' : '关'}
              </button>
              <button
                type="button"
                onClick={toggleShadowMode}
                className="flex-1 rounded-2xl bg-white/10 text-[14px] font-medium text-white/85 ring-1 ring-white/20"
                style={{ height: 48 }}
              >
                退出跟读
              </button>
            </div>
          </div>
        </div>
      )}

{/* 移动端：选集改用底部弹层，避免下拉被窗口边缘裁掉 */}
      {episodesOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-black/55 md:hidden"
          onClick={() => setEpisodesOpen(false)}
        >
          <div
            className="max-h-[72vh] w-full overflow-y-auto rounded-t-2xl border-t border-line bg-panel px-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1 flex items-center justify-between px-2 py-1 text-[11px] text-ink-3">
              <span className="truncate">
                {media.series} · {episodes.length} 集
              </span>
              <button
                type="button"
                onClick={() => setEpisodesOpen(false)}
                className="rounded-md px-2 py-1 text-ink-2 hover:text-ink"
              >
                关闭
              </button>
            </div>
            <div className="space-y-0.5">
              {episodes.map((ep) => (
                <Link
                  key={ep.id}
                  href={`/watch/${ep.id}`}
                  onClick={() => setEpisodesOpen(false)}
                  className={`flex items-center justify-between gap-2 rounded-md px-2.5 py-2.5 text-[13px] transition-colors ${
                    ep.id === media.id
                      ? 'bg-panel font-medium text-ink'
                      : 'text-ink-2 active:bg-ink/5'
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {ep.episodeNumber !== null && !/^\s*\d/.test(ep.title)
                      ? `E${String(ep.episodeNumber).padStart(2, '0')} · `
                      : ''}
                    {ep.title}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums text-ink-3">
                    {ep.durationSec ? formatMsClock(ep.durationSec * 1000) : ''}
                    {ep.hasSubtitle && <span className="h-1 w-1 rounded-full bg-ok" />}
                  </span>
                </Link>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Word Dictionary Popup (#064420) */}
      <PatternPanel
        open={patternOpen}
        cues={cues}
        mediaId={media.id}
        mediaTitle={media.title}
        onClose={() => setPatternOpen(false)}
        onSeek={(_i, startMs) => seekToMs(startMs, true)}
      />

      <WordDictPopup
        context={wordPopup}
        accent={prefs.accent}
        autoPlay={prefs.wordAutoPlay}
        isAuthenticated={user.isAuthenticated}
        isSavedInWordbook={
          wordPopup
            ? generateLemmaCandidates(cleanWordToken(wordPopup.rawWord) || wordPopup.rawWord.toLowerCase()).some(
                (c) => savedWords.has(c)
              )
            : false
        }
        coreLevel={
          wordPopup
            ? (() => {
                const info = oxfordLookup(wordPopup.rawWord);
                if (!info) return null;
                return coreListRef.current === 'ox5000' ? info.level5000 : info.level3000;
              })()
            : null
        }
        isKnownWord={
          wordPopup ? Boolean(oxfordLookup(wordPopup.rawWord) && knownWords.has(oxfordLookup(wordPopup.rawWord)!.lemma)) : false
        }
        onMarkKnown={markKnown}
        onClose={() => setWordPopup(null)}
        onWordSaved={(w) => {
          learnRef.current?.track('save_word', { payload: { word: w } });
          setSavedWords((prev) => new Set(prev).add(w.toLowerCase()));
          showToast(`已收藏 "${w}" 到生词本`);
        }}
        onWordRemoved={(w) => {
          setSavedWords((prev) => {
            const next = new Set(prev);
            next.delete(w.toLowerCase());
            return next;
          });
          showToast(`已从生词本移除 "${w}"`);
        }}
      />

      {/* Modals */}
      <PlayerSettingsModal
        open={settingsOpen}
        prefs={prefs}
        onChange={updatePrefs}
        onClose={() => setSettingsOpen(false)}
      />

      <SubtitleToolsModal
        open={toolsOpen}
        mediaId={media.id}
        mediaTitle={media.title}
        subtitleOffsetMs={subtitleOffsetMs}
        cuesCount={cues.length}
        isAuthenticated={user.isAuthenticated}
        onChangeOffsetMs={(nextOffset) => {
          setSubtitleOffsetMs(nextOffset);
        }}
        onSubtitlesUploaded={(newCues) => {
          setCues(newCues);
          showToast(`已加载 ${newCues.length} 条新字幕`);
        }}
        onClose={() => setToolsOpen(false)}
      />

      <ExamWordsModal
        open={examModalOpen}
        mediaId={media.id}
        mediaTitle={media.title}
        accent={prefs.accent}
        isAuthenticated={user.isAuthenticated}
        savedWords={savedWords}
        highlightExamTag={prefs.highlightExamTag}
        onSelectHighlightExam={(tag) => updatePrefs({ ...prefs, highlightExamTag: tag })}
        onJumpToMs={(ms) => seekToMs(ms, true)}
        onWordSaved={(w) => {
          setSavedWords((prev) => new Set(prev).add(w.toLowerCase()));
          showToast(`已收藏 "${w}"`);
        }}
        onClose={() => setExamModalOpen(false)}
      />

      <NoteEditorModal
        cue={editingNoteCue}
        saving={savingNote}
        onSave={handleSaveNote}
        onClose={() => setEditingNoteCue(null)}
      />

      <ABRepeatModal
        open={abModalOpen}
        cues={cues}
        durationMs={durationMs}
        currentMs={currentMs}
        subtitleOffsetMs={subtitleOffsetMs}
        activeRange={abRange}
        onApply={(cfg) => {
          if (abPauseTimerRef.current) clearTimeout(abPauseTimerRef.current);
          setAbPausing(false);
          // 互斥：开 A-B 就关掉逐句复读，避免两个循环互相抢播放头
          setSingleLoop(false);
          singleLoopLockRef.current = null;
          if (sentencePauseTimerRef.current) {
            clearTimeout(sentencePauseTimerRef.current);
            setIsSentencePausing(false);
          }
          setAbRange(cfg);
          setAbLoopCount(1);
          setAbPendingStart(null);
          seekToMs(cfg.startMs, true);
          showToast(`已开启 A-B 复读 (${cfg.label})`);
        }}
        onClear={() => {
          if (abPauseTimerRef.current) clearTimeout(abPauseTimerRef.current);
          setAbPausing(false);
          setAbRange(null);
          setAbLoopCount(1);
          setAbPendingStart(null);
          showToast('已关闭 A-B 复读');
        }}
        onPreviewAtMs={(ms) => seekToMs(ms, true)}
        onClose={() => setAbModalOpen(false)}
      />


    </div>
  );
}

function findNextPlayableCueIndex(
  cues: SubtitleCue[],
  fromIdx: number,
  collectOnly: boolean
): number {
  if (cues.length === 0) return -1;
  if (!collectOnly) {
    return Math.min(cues.length - 1, Math.max(0, fromIdx + 1));
  }
  for (let i = fromIdx + 1; i < cues.length; i++) {
    if (cues[i].isMarked) return i;
  }
  return cues.findIndex((c) => c.isMarked);
}

function findPrevPlayableCueIndex(
  cues: SubtitleCue[],
  fromIdx: number,
  collectOnly: boolean
): number {
  if (cues.length === 0) return -1;
  if (!collectOnly) {
    return Math.max(0, fromIdx - 1);
  }
  for (let i = fromIdx - 1; i >= 0; i--) {
    if (cues[i].isMarked) return i;
  }
  for (let i = cues.length - 1; i >= 0; i--) {
    if (cues[i].isMarked) return i;
  }
  return 0;
}
