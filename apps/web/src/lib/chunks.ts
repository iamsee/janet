/**
 * 短语动词 / 高频搭配抽取（语料驱动）。
 *
 * 方法论依据：
 *  - Biber (2009) 把多词单位分两类：multi-word collocations（内容词、高 PMI、低频率）
 *    与 multi-word formulaic sequences / lexical bundles（含功能词、高频率、低 PMI）。
 *  - 抽取 lexical bundle 的学界惯例：**频次阈值 + 分散度（cross-text dispersion）**，
 *    小语料用 raw ≥2，且至少出现在 3 个不同文本/片段，避免个人一次性用法
 *    (Biber et al. 1999; Cortes 2004; Chen & Baker 2010)。
 *  - 内容词搭配用 **PMI** 衡量关联强度（Biber 2009; Church & Hanks 1990），
 *    但 PMI 偏爱低频词，所以必须叠加最小频次门槛。
 *
 * 这里落地为：动词 + 小品词（up/out/off/...）的候选，
 *   条件 = 频次 ≥2 且 分散在 ≥3 个不同 cue 且 PMI ≥ 3 bits。
 * 不做「凭空词频组合」——只抽有句法形态的搭配。
 */

const PARTICLES = [
  'up', 'out', 'off', 'on', 'in', 'over', 'down', 'away', 'back',
  'through', 'along', 'across', 'apart', 'around', 'about', 'ahead', 'behind',
];

export interface ChunkHit {
  chunk: string;        // 例如 "get around to" 里的 "get around"（verb+particle）
  count: number;
  dispersion: number;   // 出现在多少个不同 cue
  pmi: number;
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

const tokenize = (t: string): string[] =>
  (t || '').toLowerCase().replace(/[^a-z'\s-]/g, ' ').split(/\s+/).filter(Boolean);

/**
 * @param cues 当前视频字幕
 * @param opts.minCount   最小出现次数（默认 2，小语料惯例）
 * @param opts.minDispersion 至少出现在几个不同 cue（默认 3）
 * @param opts.minPmi     PMI 阈值（bits，默认 3）
 */
export function extractChunks(
  cues: CueLike[],
  opts: { minCount?: number; minDispersion?: number; minPmi?: number; limit?: number } = {}
): ChunkHit[] {
  const { minCount = 2, minDispersion = 3, minPmi = 3, limit = 12 } = opts;

  // 语料统计（本视频）
  let tokenTotal = 0;
  const unigram = new Map<string, number>();
  const bigram = new Map<string, number>();
  const cuesOf = new Map<string, Set<number>>();
  const exampleOf = new Map<string, CueLike>();

  for (const cue of cues) {
    const tk = tokenize(cue.primaryText);
    tokenTotal += tk.length;
    for (const w of tk) unigram.set(w, (unigram.get(w) ?? 0) + 1);
    for (let i = 0; i + 1 < tk.length; i += 1) {
      const a = tk[i];
      const b = tk[i + 1];
      if (!PARTICLES.includes(b)) continue;
      if (a.length < 2 || /^\d+$/.test(a)) continue;
      const key = `${a} ${b}`;
      bigram.set(key, (bigram.get(key) ?? 0) + 1);
      const s = cuesOf.get(key) ?? new Set<number>();
      s.add(cue.index);
      cuesOf.set(key, s);
      if (!exampleOf.has(key)) exampleOf.set(key, cue);
    }
  }

  if (!tokenTotal) return [];

  const hits: ChunkHit[] = [];
  for (const [key, count] of bigram.entries()) {
    if (count < minCount) continue;
    const dispersion = cuesOf.get(key)?.size ?? 0;
    if (dispersion < minDispersion) continue;
    const [a, b] = key.split(' ');
    const fa = unigram.get(a) ?? 0;
    const fb = unigram.get(b) ?? 0;
    if (!fa || !fb) continue;
    // PMI = log2( P(a,b) / (P(a)P(b)) )
    const pAB = count / Math.max(1, tokenTotal - 1);
    const pA = fa / tokenTotal;
    const pB = fb / tokenTotal;
    const pmi = Math.log2(pAB / (pA * pB));
    if (!Number.isFinite(pmi) || pmi < minPmi) continue;
    const cue = exampleOf.get(key)!;
    hits.push({
      chunk: key,
      count,
      dispersion,
      pmi: Math.round(pmi * 10) / 10,
      example: cue.primaryText,
      exampleTrans: cue.secondaryText ?? undefined,
      cueIndex: cue.index,
      cueStartMs: cue.startMs,
    });
  }

  return hits
    .sort((x, y) => (y.count - x.count) || (y.pmi - x.pmi))
    .slice(0, limit);
}
