/**
 * 学习统计的纯类型定义。
 * 单独一份、不 import 任何服务端模块：客户端组件可以安全地 type-only 引用。
 */

export type LearnRange = 'week' | 'month' | 'year';

export interface LearnDayPoint {
  date: string; // YYYY-MM-DD（Asia/Shanghai）
  listeningMin: number;
  shadowMin: number;
  readingMin: number;
  hiddenMin: number;
  effectiveMin: number;
  sessions: number;
}

export interface LearnTotals {
  effectiveMs: number;
  listeningMs: number;
  shadowMs: number;
  readingMs: number;
  hiddenMs: number;
  contentMs: number;
  sessions: number;
  days: number;
  mediaCount: number;
  lookups: number;
  wordsSaved: number;
}

export interface LearnTopMedia {
  mediaId: string;
  title: string;
  effectiveMs: number;
  sessions: number;
  completion: number; // 0–1
}

export interface LearnRecentSession {
  id: string;
  mediaId: string | null;
  title: string;
  startedAt: string;
  effectiveMs: number;
  mode: 'shadow' | 'listen';
}

export interface LearnWeekly {
  effectiveMs: number;
  days: number;
  topTitle: string | null;
  shadowRatio: number;
  deltaPct: number | null;
}

export interface LearnVocab {
  words: number;
  weak: number;
  mastered: number;
  patterns: number;
  notes: number;
}

export interface LearnSummary {
  range: LearnRange;
  today: LearnDayPoint | null;
  yesterday: LearnDayPoint | null;
  days: LearnDayPoint[];
  totals: LearnTotals;
  previous: { effectiveMs: number; deltaPct: number | null };
  streak: { current: number; longest: number };
  topMedia: LearnTopMedia[];
  recent: LearnRecentSession[];
  hours: number[]; // 24 个桶，近 30 天心跳计数
  vocab: LearnVocab;
  weekly: LearnWeekly;
  revisitRate: number; // 跨 ≥2 天回看的资源占比（0–1）
  readingMedia: number; // 有多少文档/PDF 产生了阅读时长
  goalMinutesPerDay: number;
  updating: boolean;
}

export interface LearnEventInput {
  id?: string;
  kind: string;
  at?: number;
  posMs?: number;
  durMs?: number;
  rate?: number;
  cueIndex?: number;
  shadow?: boolean;
  state?: 'playing' | 'paused' | 'hidden' | 'reading';
  payload?: Record<string, unknown>;
}

export interface LearnCollectPayload {
  sessionId: string;
  mediaId?: string;
  title?: string;
  kind?: string;
  source?: string;
  appVersion?: string;
  events: LearnEventInput[];
}
