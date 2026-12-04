import data from '@/data/oxford.json';

/**
 * 牛津核心词表（Oxford 3000 / 5000）覆盖度。
 *
 * 数据：OUP《The Oxford 3000 / 5000 by CEFR level》，按词头去重，等级取「最容易的义项」。
 * - ox3000：2,981 词头（A1 900 / A2 793 / B1 690 / B2 598）
 * - ox5000：4,957 词头（在 3000 基础上加 B2 700 / C1 1,276）
 *
 * 为什么需要「已会」这一档：
 * 只用生词本估覆盖率会系统性偏低——`the`、`go` 这类简单词用户根本不会收录。
 * 所以覆盖 = 生词本 ∪ 手动「我认识」，其中：
 * - 已会：手动标记认识，或生词本掌握度 ≥ 2；
 * - 在学：生词本收录但未掌握；
 * - 一个词头只计一次（inspired 与 inspire 不重复）。
 */

export type CefrLevel = 'a1' | 'a2' | 'b1' | 'b2' | 'c1';
export type OxfordListId = 'ox3000' | 'ox5000';

export const OXFORD_LEVELS: CefrLevel[] = ['a1', 'a2', 'b1', 'b2', 'c1'];
export const OXFORD_LEVEL_LABEL: Record<CefrLevel, string> = {
  a1: 'A1',
  a2: 'A2',
  b1: 'B1',
  b2: 'B2',
  c1: 'C1',
};

type ListMeta = { total: number; levels: Record<CefrLevel, number> };
const LIST_META = data.lists as Record<OxfordListId, ListMeta>;
const LIST_WORDS = data.words as Record<OxfordListId, Record<string, CefrLevel>>;

export const OXFORD_LIST_OPTIONS: Array<{ id: OxfordListId; label: string; total: number }> = [
  { id: 'ox3000', label: '牛津 3000', total: LIST_META.ox3000.total },
  { id: 'ox5000', label: '牛津 5000', total: LIST_META.ox5000.total },
];

export function oxfordListMeta(list: OxfordListId): ListMeta {
  return LIST_META[list];
}

const LEVEL_ORDER: Record<CefrLevel, number> = { a1: 1, a2: 2, b1: 3, b2: 4, c1: 5 };

/** 英式 ↔ 美式后缀（只对词尾生效，避免误伤 four/hour 这类词） */
const SUFFIX_PAIRS: Array<[string, string]> = [
  ['isation', 'ization'],
  ['ising', 'izing'],
  ['ised', 'ized'],
  ['ises', 'izes'],
  ['ise', 'ize'],
  ['ogue', 'og'],
  ['oured', 'ored'],
  ['ouring', 'oring'],
  ['ours', 'ors'],
  ['our', 'or'],
  ['lled', 'led'],
  ['lling', 'ling'],
  ['mme', 'm'],
  ['tre', 'ter'],
  ['bre', 'ber'],
  ['nce', 'nse'],
  ['yse', 'yze'],
  ['ysed', 'yzed'],
  ['ence', 'ense'],
];

function spellingVariants(word: string): string[] {
  const out: string[] = [];
  for (const [uk, us] of SUFFIX_PAIRS) {
    if (word.endsWith(uk)) out.push(word.slice(0, -uk.length) + us);
    if (word.endsWith(us)) out.push(word.slice(0, -us.length) + uk);
  }
  return out;
}

function isConsonant(ch: string): boolean {
  return /[b-df-hj-np-tv-z]/.test(ch);
}

/** CVC 结尾（stop → stopped/stopping 要双写） */
function needsDoubling(word: string): boolean {
  if (word.length < 3) return false;
  const a = word[word.length - 3];
  const b = word[word.length - 2];
  const c = word[word.length - 1];
  if (!isConsonant(c) || isConsonant(b) || !/[aeiou]/.test(b) || !isConsonant(a)) return false;
  return !/[wxy]/.test(c);
}

/** 生成屈折表面形式（正向派生，避免运行时猜词） */
function inflectedForms(word: string): string[] {
  const out: string[] = [];
  if (word.includes(' ')) return out;

  // 复数 / 三单
  if (/(s|x|z|ch|sh)$/.test(word)) out.push(`${word}es`);
  else if (/[^aeiou]y$/.test(word)) out.push(`${word.slice(0, -1)}ies`);
  else out.push(`${word}s`);

  // 过去式 / 过去分词
  if (word.endsWith('e')) out.push(`${word}d`);
  else if (/[^aeiou]y$/.test(word)) out.push(`${word.slice(0, -1)}ied`);
  else {
    out.push(`${word}ed`);
    if (needsDoubling(word)) out.push(`${word}${word.slice(-1)}ed`);
  }

  // 现在分词
  if (word.endsWith('ie')) out.push(`${word.slice(0, -2)}ying`);
  else if (word.endsWith('e') && !word.endsWith('ee')) out.push(`${word.slice(0, -1)}ing`);
  else {
    out.push(`${word}ing`);
    if (needsDoubling(word)) out.push(`${word}${word.slice(-1)}ing`);
  }

  // 比较级 / 最高级
  if (/[^aeiou]y$/.test(word)) {
    out.push(`${word.slice(0, -1)}ier`, `${word.slice(0, -1)}iest`);
  } else {
    out.push(`${word}er`, `${word}est`);
    if (needsDoubling(word)) out.push(`${word}${word.slice(-1)}er`, `${word}${word.slice(-1)}est`);
  }
  return out;
}

/**
 * 表面形式 → 词头。
 * 一次构建（union of 3000 与 5000），点词/字幕标注都是 O(1) 查表。
 */
let surfaceIndex: Map<string, string> | null = null;

function buildSurfaceIndex(): Map<string, string> {
  const index = new Map<string, string>();
  const lemmas = new Set<string>([...Object.keys(LIST_WORDS.ox3000), ...Object.keys(LIST_WORDS.ox5000)]);
  for (const lemma of lemmas) {
    index.set(lemma, lemma);
    for (const form of inflectedForms(lemma)) {
      if (!index.has(form)) index.set(form, lemma);
    }
    for (const variant of spellingVariants(lemma)) {
      if (!index.has(variant)) index.set(variant, lemma);
    }
  }
  return index;
}

function index(): Map<string, string> {
  if (!surfaceIndex) surfaceIndex = buildSurfaceIndex();
  return surfaceIndex;
}

function normalize(raw: string): string {
  // 防御：调用方可能传进数组/数字（例如把 lemmaCandidates 误当单词），
  // 这里统一转成字符串，避免 `.toLowerCase is not a function` 打断整批统计。
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[’']s$/, '')
    .replace(/[.,!?;:]+$/g, '')
    .replace(/[’']/g, "'")
    .trim();
}

export interface OxfordWordInfo {
  /** 归一化后的词头（词表里的写法） */
  lemma: string;
  /** 该词在牛津 3000 里的等级（不在则 null） */
  level3000: CefrLevel | null;
  /** 该词在牛津 5000 里的等级（不在则 null） */
  level5000: CefrLevel | null;
}

/** 查一个词（任意屈折/拼写变体）属于哪个词表、什么等级；不在核心词表返回 null */
export function oxfordLookup(raw: string): OxfordWordInfo | null {
  if (typeof raw !== 'string' || !raw) return null;
  const word = normalize(raw);
  if (!word) return null;
  let lemma = index().get(word);
  if (!lemma) {
    // 派生形式没覆盖到的（少见）：退回词尾截断再查
    for (const cand of [word.replace(/e?s$/, ''), word.replace(/ed$/, ''), word.replace(/ing$/, '')]) {
      if (cand && cand !== word && index().has(cand)) {
        lemma = index().get(cand);
        break;
      }
    }
  }
  if (!lemma) return null;
  return {
    lemma,
    level3000: LIST_WORDS.ox3000[lemma] ?? null,
    level5000: LIST_WORDS.ox5000[lemma] ?? null,
  };
}

/**
 * 本片难度 v2：内容词基线（累计 90%）+ 非考纲实词修正。
 *
 * 修正阈值对齐业界覆盖线（Laufer 95% / Nation 98%）：
 * - 非考纲 ≤5%（覆盖 ≥95%）→ 保持基线；
 * - 5–10%（低于最低可接受覆盖）→ 上调 1 档；
 * - >10% → 上调 2 档；封顶 C1。
 * 只输出标准 CEFR 标签（A1/A2/B1/B2/C1），不自造等级。
 */
export function difficultyFromContent(
  contentLevels: Record<string, number> | null | undefined,
  contentTokens: number,
  offLexical: number
): string | null {
  if (!contentLevels || contentTokens <= 0) return null;
  const seq = ['a1', 'a2', 'b1', 'b2', 'c1'] as const;
  const inList = seq.reduce((sum, level) => sum + (contentLevels[level] || 0), 0);
  if (inList <= 0) return null;
  // 基线只看「在榜内容词」的累计；非考纲由下面的 penalty 修正
  const target = inList * 0.9;
  let acc = 0;
  let base = seq.length - 1;
  for (let i = 0; i < seq.length; i += 1) {
    acc += contentLevels[seq[i]] || 0;
    if (acc >= target) {
      base = i;
      break;
    }
  }
  // 非考纲 5% 起，每多 10% 上调一档（最多两档）；
  // 用 floor 保证「只在真的跨过一档时才变」，避免 5.1% 就把 A2 顶成 B1。
  const offRate = Math.max(0, offLexical) / contentTokens;
  const penalty = Math.min(2, Math.max(0, (offRate - 0.05) / 0.1));
  const labels = ['A1', 'A2', 'B1', 'B2', 'C1'];
  const idx = Math.min(labels.length - 1, Math.floor(base + penalty + 1e-6));
  return labels[idx];
}

/** 考纲覆盖（内容词口径，0–1） */
export function coverageFromContent(contentTokens: number, offLexical: number): number | null {
  if (contentTokens <= 0) return null;
  return Math.max(0, Math.min(1, (contentTokens - offLexical) / contentTokens));
}

/** 该词在指定词表里的等级（字幕标注用，带缓存） */
const levelCache = new Map<string, CefrLevel | null>();

export function oxfordLevel(raw: string, list: OxfordListId): CefrLevel | null {
  const key = `${list}:${raw.toLowerCase()}`;
  const hit = levelCache.get(key);
  if (hit !== undefined) return hit;
  const info = oxfordLookup(raw);
  const level = info ? (list === 'ox3000' ? info.level3000 : info.level5000) : null;
  levelCache.set(key, level);
  if (levelCache.size > 20000) levelCache.clear();
  return level;
}

export function isOxfordWord(raw: string, list: OxfordListId = 'ox3000'): boolean {
  return oxfordLevel(raw, list) !== null;
}

export interface OxfordLevelProgress {
  level: CefrLevel;
  label: string;
  total: number;
  learned: number;
  known: number;
  pct: number;
}

export interface OxfordProgress {
  list: OxfordListId;
  total: number;
  /** 覆盖 = 生词本 ∪ 已会 */
  learned: number;
  /** 已会 = 手动标记认识 ∪ 掌握度 ≥ 2 */
  known: number;
  /** 在学 = 生词本收录但未掌握，且未标记已会 */
  learning: number;
  pct: number;
  knownPct: number;
  byLevel: OxfordLevelProgress[];
}

export interface OxfordProgressInput {
  /** 生词本 */
  saved: Array<{ word: string; mastery: number }>;
  /** 手动标记「我认识」的词 */
  known?: string[];
  list?: OxfordListId;
}

/** 计算覆盖度 */
export function oxfordProgress({
  saved,
  known = [],
  list = 'ox3000',
}: OxfordProgressInput): OxfordProgress {
  const words = LIST_WORDS[list];
  const meta = LIST_META[list];

  // 词头 → 状态（1 = 在学，2 = 已会）
  const state = new Map<string, 1 | 2>();
  const touch = (lemma: string, next: 1 | 2) => {
    const prev = state.get(lemma);
    if (prev == null || next > prev) state.set(lemma, next);
  };

  for (const row of saved) {
    const info = oxfordLookup(row.word);
    if (!info || !(list === 'ox3000' ? info.level3000 : info.level5000)) continue;
    touch(info.lemma, Number(row.mastery) >= 2 ? 2 : 1);
  }
  for (const word of known) {
    const info = oxfordLookup(word);
    if (!info || !(list === 'ox3000' ? info.level3000 : info.level5000)) continue;
    touch(info.lemma, 2);
  }

  const byLevel: OxfordLevelProgress[] = OXFORD_LEVELS.filter(
    (level) => (meta.levels[level] || 0) > 0
  ).map((level) => {
    const total = meta.levels[level] || 0;
    let learned = 0;
    let knownCount = 0;
    for (const [lemma, st] of state) {
      if ((list === 'ox3000' ? LIST_WORDS.ox3000[lemma] : LIST_WORDS.ox5000[lemma]) !== level) continue;
      learned += 1;
      if (st === 2) knownCount += 1;
    }
    return {
      level,
      label: OXFORD_LEVEL_LABEL[level],
      total,
      learned,
      known: knownCount,
      pct: total > 0 ? (learned / total) * 100 : 0,
    };
  });

  let learned = 0;
  let knownCount = 0;
  for (const [lemma, st] of state) {
    if (!words[lemma]) continue;
    learned += 1;
    if (st === 2) knownCount += 1;
  }

  return {
    list,
    total: meta.total,
    learned,
    known: knownCount,
    learning: learned - knownCount,
    pct: meta.total > 0 ? (learned / meta.total) * 100 : 0,
    knownPct: meta.total > 0 ? (knownCount / meta.total) * 100 : 0,
    byLevel,
  };
}

/** 排序用：等级越低越靠前 */
export function levelRank(level: CefrLevel): number {
  return LEVEL_ORDER[level];
}

/**
 * 全局位图索引（批处理与前端共用同一套顺序，改动会破坏历史 bits，务必别动排序）。
 * 4957 个词头 → 620 字节/视频，比存词表数组便宜两个数量级。
 */
export const OXFORD_ALL_LEMMAS: string[] = Array.from(
  new Set([...Object.keys(LIST_WORDS.ox3000), ...Object.keys(LIST_WORDS.ox5000)])
).sort();

export const OXFORD_BIT_BYTES = Math.ceil(OXFORD_ALL_LEMMAS.length / 8);

const BIT_INDEX = new Map<string, number>(OXFORD_ALL_LEMMAS.map((w, i) => [w, i]));

/** 一组词头 → 位图（只收录在词表里的） */
export function packLemmaBits(lemmas: Iterable<string>): Uint8Array {
  const buf = new Uint8Array(OXFORD_BIT_BYTES);
  for (const lemma of lemmas) {
    const idx = BIT_INDEX.get(lemma);
    if (idx == null) continue;
    buf[idx >> 3] |= 1 << (idx & 7);
  }
  return buf;
}

/** 位图并集（多部视频 → 看过的词） */
export function unionBits(buffers: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(OXFORD_BIT_BYTES);
  for (const buf of buffers) {
    const n = Math.min(buf.length, out.length);
    for (let i = 0; i < n; i += 1) out[i] |= buf[i];
  }
  return out;
}

export function countBits(buf: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < buf.length; i += 1) {
    let v = buf[i];
    while (v) {
      total += v & 1;
      v >>= 1;
    }
  }
  return total;
}

export function bitsToBase64(buf: Uint8Array): string {
  return Buffer.from(buf).toString('base64');
}

export function base64ToBits(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/** 位图里第 i 个词头（用于调试 / 列缺口词） */
export function lemmaAtBit(index: number): string | null {
  return OXFORD_ALL_LEMMAS[index] ?? null;
}

/** 词表掩码：算「本片能补多少进度」时按词表过滤 */
const listMasks = new Map<OxfordListId, Uint8Array>();

export function oxfordListMask(list: OxfordListId): Uint8Array {
  const cached = listMasks.get(list);
  if (cached) return cached;
  const mask = packLemmaBits(Object.keys(LIST_WORDS[list]));
  listMasks.set(list, mask);
  return mask;
}

/** 词表总词头数 */
export function oxfordListTotal(list: OxfordListId): number {
  return LIST_META[list].total;
}

const LEVEL_SEQUENCE = ['a1', 'a2', 'b1', 'b2', 'c1', 'out'] as const;

/**
 * 本片难度：按 token 出现的等级累计到 90% 的档位。
 * 用 token 而不是词头——function words 占大头，按词头算会把所有片拉成 A2。
 */
export function difficultyFromTokens(
  tokenLevels: Record<string, number> | null | undefined
): string | null {
  if (!tokenLevels) return null;
  const seq = ['a1', 'a2', 'b1', 'b2', 'c1'] as const;
  const out = tokenLevels.out || 0;
  const total = seq.reduce((sum, lvl) => sum + (tokenLevels[lvl] || 0), 0) + out;
  if (total <= 0) return null;

  const inList = total - out;
  // 名单外词汇占四成以上：这不是「难」，而是专有名词/术语密集，标 C1+
  if (inList / total < 0.6) return 'C1+';

  // 在词表内累计到 90%（function words 天然把 A1 拉高，所以用 token 而不是词头）
  const target = inList * 0.9;
  let acc = 0;
  for (const lvl of seq) {
    acc += tokenLevels[lvl] || 0;
    if (acc >= target) return lvl.toUpperCase();
  }
  return 'C1';
}

