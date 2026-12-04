/**
 * 句式抽取（v2）：常用句式库 + 结构匹配。
 *
 * v1 用 n-gram，抽出来的是「词」（larry ellison / siebel systems），不是句式。
 * v2 改成：拿一份「常用句式库」（带 sb/sth/doing 占位的框架），在字幕里做匹配，
 * 统计每个句式出现的次数，默认按次数倒序。
 */
import { PATTERN_LIBRARY, PATTERN_TAG_ORDER, type PatternDef } from './pattern-library';

export interface PatternHit {
  id: string;
  pattern: string;      // 展示用（canonical）
  zh: string;
  tag: PatternDef['tag'];
  count: number;
  example: string;
  exampleTrans?: string;
  cueIndex: number;
  cueStartMs: number;
}

interface CueLike {
  index: number;
  startMs: number;
  primaryText: string;
  secondaryText?: string | null;
}

const COMPILED = PATTERN_LIBRARY.map((p) => ({
  def: p,
  re: new RegExp(p.re, 'gi'),
}));

/**
 * @param cues 当前视频字幕
 * @param opts.includeZero 是否返回「本集没出现」的句式（默认 false）
 * @param opts.limit       返回条数（默认 30）
 */
export function extractPatterns(
  cues: CueLike[],
  opts: { includeZero?: boolean; limit?: number } = {}
): PatternHit[] {
  const { includeZero = false, limit = 30 } = opts;
  const stats = new Map<string, { count: number; cue: CueLike }>();

  for (const cue of cues) {
    const text = cue.primaryText || '';
    if (!text) continue;
    for (const { def, re } of COMPILED) {
      re.lastIndex = 0;
      if (!re.test(text)) continue;
      const prev = stats.get(def.id);
      if (prev) prev.count += 1;
      else stats.set(def.id, { count: 1, cue });
    }
  }

  const hits: PatternHit[] = PATTERN_LIBRARY
    .filter((def) => includeZero || stats.has(def.id))
    .map((def) => {
      const s = stats.get(def.id);
      return {
        id: def.id,
        pattern: def.canonical,
        zh: def.zh,
        tag: def.tag,
        count: s?.count ?? 0,
        example: s?.cue.primaryText ?? '',
        exampleTrans: s?.cue.secondaryText ?? undefined,
        cueIndex: s?.cue.index ?? 0,
        cueStartMs: s?.cue.startMs ?? 0,
      };
    });

  // 默认：出现次数倒序；同次数时按分类顺序，再按句式名字
  hits.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    const ta = PATTERN_TAG_ORDER.indexOf(a.tag);
    const tb = PATTERN_TAG_ORDER.indexOf(b.tag);
    if (ta !== tb) return ta - tb;
    return a.pattern.localeCompare(b.pattern);
  });

  return hits.slice(0, limit);
}

/** 供 UI 分组展示 */
export function groupByTag(hits: PatternHit[]): Array<{ tag: PatternDef['tag']; items: PatternHit[] }> {
  const map = new Map<PatternDef['tag'], PatternHit[]>();
  for (const h of hits) {
    const arr = map.get(h.tag) ?? [];
    arr.push(h);
    map.set(h.tag, arr);
  }
  return PATTERN_TAG_ORDER
    .filter((t) => map.has(t))
    .map((t) => ({ tag: t, items: map.get(t)! }));
}
