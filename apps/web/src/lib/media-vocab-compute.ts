import { query } from './db';
import { parseSubtitleContent } from './subtitle';
import { s3GetText } from './s3';
import { OXFORD_LEVELS, oxfordLookup, packLemmaBits, type CefrLevel } from './oxford';
import { canonicalWord } from './word-class';
import { invalidateMediaBits } from './media-gain';

/**
 * 单个视频的字幕词汇统计（供批量接口与写入钩子共用）。
 *
 * 实测成本（781 部全量）：40 部/批 ≈ 0.17–0.47s，即 **4–12ms/部**；
 * 单部新增视频 = 一次 S3 读 + 正则分词 + 620B 位图写入，不会拖慢任何用户请求。
 *
 * 2026-12-03 起口径升级（RULE_VERSION=2）：
 * - 把「名单外」拆成 **专有名词 / 语气词 / 非考纲实词**——人名和 oh/yeah 不该算难度；
 * - 统计内容词（剔除 the/a/is 这类功能词）里的考纲覆盖与非考纲比例；
 * - `stats_version` + `source_key`：规则升级或字幕被替换时，巡检能自动重算。
 */

const TOKEN_RE = /[A-Za-z][A-Za-z'’-]*/g;

/** 口径版本：改规则时 +1，全库会在巡检中自动重算 */
export const VOCAB_RULE_VERSION = 7;

/** 功能词：不算「学习内容」，否则 the/a/is 会把覆盖率和难度都灌成 A1 */
const FUNCTION_WORDS = new Set(
  `a an the this that these those some any no every each either neither both all few many much more most several
  i you he she it we they me him her us them my your his its our their mine yours hers ours theirs myself yourself himself herself itself ourselves themselves
  who whom whose which what
  in on at by for with about against between into through during before after above below to from up down out off over under again further then once here there when where why how
  and or but nor so yet if because although though while whereas unless since as than whether
  be am is are was were been being have has had having do does did doing will would shall should can could may might must ought
  not no yes just very too also only even still already ever never always often sometimes usually really quite rather`
    .split(/\s+/)
    .filter(Boolean)
);

/** 语气词/拟声：既不是学习目标，也不该算进非考纲实词 */
const FILLERS = new Set(
  `oh ooh ah ahh ahhh ahem um umm uh uhh hmm hmmm mm mmm mhm yeah yea yep nope hey wow whoa huh ha haha heh shh ugh hooray yay`
    .split(/\s+/)
    .filter(Boolean)
);

export interface MediaVocabStats {
  tokens: number;
  uniqueWords: number;
  core3000: number;
  core5000: number;
  levels: Record<string, number>;
  /** token 级 CEFR 分布（含功能词，兼容旧口径） */
  tokenLevels: Record<string, number>;
  /** 内容词（剔除功能词/专名/语气词）的 CEFR 分布 */
  contentLevels: Record<string, number>;
  contentTokens: number;
  offLexical: number;
  offProper: number;
  offFiller: number;
  offTypes: number;
  bits: Uint8Array;
}

function isAcronym(raw: string): boolean {
  const letters = raw.replace(/[^A-Za-z]/g, '');
  return letters.length >= 2 && letters === letters.toUpperCase();
}

/** 首字母大写 + 非全大写缩写 → 专有名词候选 */
function looksCapitalized(raw: string): boolean {
  if (raw.length < 2) return false;
  if (!/^[A-Z]/.test(raw)) return false;
  if (isAcronym(raw)) return false;
  return true;
}

/** 去掉 VTT/ASR 里的说话人标签（`Michael: Pam!`） */
function stripSpeakerLabel(text: string): string {
  return text.replace(/^\s*[A-Z][A-Za-z .'’-]{0,23}:\s+/, '');
}

export function statsFromCues(cues: Array<{ primaryText: string; secondaryText: string }>): MediaVocabStats {
  let tokens = 0;
  const lemmas = new Set<string>();
  const tokenLevels: Record<string, number> = {};
  const contentLevels: Record<string, number> = {};
  const offTypeSet = new Set<string>();
  let offLexical = 0;
  let offProper = 0;
  let offFiller = 0;

  for (const cue of cues) {
    const text = stripSpeakerLabel(`${cue.primaryText} ${cue.secondaryText}`);
    const matches = text.match(TOKEN_RE);
    if (!matches) continue;
    tokens += matches.length;
    // 预扫描：在别处以小写出现过的词 → 普通词（句首大写不算专名）
    // 典型作用：Blackstone 只以大写出现 → 专名；Leveraged 若别处有 leveraged → 实词。
    const lowerSeen = new Set<string>();
    for (const token of matches) {
      const raw = String(token);
      if (!/^[A-Z]/.test(raw)) lowerSeen.add(raw.toLowerCase().replace(/[’']s$/, ''));
    }
    for (const token of matches) {
      const raw = String(token);
      const word = raw.replace(/^[-'’]+|[-'’]+$/g, '').toLowerCase().replace(/[’']s$/, '');
      const norm = word || '';
      const info = norm ? oxfordLookup(norm) || oxfordLookup(canonicalWord(norm)) : null;
      if (norm) lemmas.add(info?.lemma ?? norm);

      if (info) {
        const level = info.level5000 ?? null;
        const key = level ?? 'out';
        tokenLevels[key] = (tokenLevels[key] || 0) + 1;
        if (!FUNCTION_WORDS.has(norm) && level) {
          contentLevels[level] = (contentLevels[level] || 0) + 1;
        }
      } else if (norm) {
        if (looksCapitalized(raw) && !lowerSeen.has(norm)) offProper += 1;
        else if (FILLERS.has(norm)) offFiller += 1;
        else {
          offLexical += 1;
          offTypeSet.add(norm);
        }
      }
    }
  }

  let core3000 = 0;
  let core5000 = 0;
  const levels: Record<string, number> = {};
  for (const lemma of lemmas) {
    const info = oxfordLookup(lemma);
    if (!info) continue;
    if (info.level3000) core3000 += 1;
    if (info.level5000) {
      core5000 += 1;
      levels[info.level5000] = (levels[info.level5000] || 0) + 1;
    }
  }
  const orderedLevels: Record<string, number> = {};
  for (const level of OXFORD_LEVELS as CefrLevel[]) {
    if (levels[level]) orderedLevels[level] = levels[level];
  }
  const orderedContent: Record<string, number> = {};
  let contentInList = 0;
  for (const level of OXFORD_LEVELS as CefrLevel[]) {
    if (contentLevels[level]) {
      orderedContent[level] = contentLevels[level];
      contentInList += contentLevels[level];
    }
  }

  return {
    tokens,
    uniqueWords: lemmas.size,
    core3000,
    core5000,
    levels: orderedLevels,
    tokenLevels,
    contentLevels: orderedContent,
    contentTokens: contentInList + offLexical,
    offLexical,
    offProper,
    offFiller,
    offTypes: offTypeSet.size,
    bits: packLemmaBits(lemmas),
  };
}

interface MediaRow {
  id: string;
  subtitle_s3_key: string | null;
  subtitle_format: string | null;
}

async function computeOne(row: MediaRow): Promise<{ id: string; unique: number; core3000: number; ms: number }> {
  const started = Date.now();
  const raw = await s3GetText(row.subtitle_s3_key as string);
  if (!raw) {
    // 字幕对象缺失/不可读：写一条「空统计 + 当前版本」，避免巡检每次重试同一部
    await query(
      `INSERT INTO media_vocab (media_id, stats_version, source_key, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (media_id) DO UPDATE SET
         stats_version = EXCLUDED.stats_version,
         source_key = EXCLUDED.source_key,
         updated_at = NOW()`,
      [row.id, VOCAB_RULE_VERSION, row.subtitle_s3_key]
    );
    return { id: row.id, unique: 0, core3000: 0, ms: Date.now() - started };
  }
  const cues = parseSubtitleContent(raw, row.subtitle_format || undefined);
  const stats = statsFromCues(cues);
  await query(
    `INSERT INTO media_vocab
       (media_id, tokens, unique_words, core3000, core5000, levels, token_levels,
        content_levels, content_tokens, off_lexical, off_proper, off_filler, off_types,
        core_bits, stats_version, source_key, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16,NOW())
     ON CONFLICT (media_id) DO UPDATE SET
       tokens = EXCLUDED.tokens,
       unique_words = EXCLUDED.unique_words,
       core3000 = EXCLUDED.core3000,
       core5000 = EXCLUDED.core5000,
       levels = EXCLUDED.levels,
       token_levels = EXCLUDED.token_levels,
       content_levels = EXCLUDED.content_levels,
       content_tokens = EXCLUDED.content_tokens,
       off_lexical = EXCLUDED.off_lexical,
       off_proper = EXCLUDED.off_proper,
       off_filler = EXCLUDED.off_filler,
       off_types = EXCLUDED.off_types,
       core_bits = EXCLUDED.core_bits,
       stats_version = EXCLUDED.stats_version,
       source_key = EXCLUDED.source_key,
       updated_at = NOW()`,
    [
      row.id,
      stats.tokens,
      stats.uniqueWords,
      stats.core3000,
      stats.core5000,
      JSON.stringify(stats.levels),
      JSON.stringify(stats.tokenLevels),
      JSON.stringify(stats.contentLevels),
      stats.contentTokens,
      stats.offLexical,
      stats.offProper,
      stats.offFiller,
      stats.offTypes,
      Buffer.from(stats.bits),
      VOCAB_RULE_VERSION,
      row.subtitle_s3_key,
    ]
  );
  return { id: row.id, unique: stats.uniqueWords, core3000: stats.core3000, ms: Date.now() - started };
}

/** 指定视频（新增/更新字幕时调用） */
export async function computeMediaVocabForIds(ids: string[]) {
  if (ids.length === 0) return { processed: 0, totalMs: 0, results: [] };
  const started = Date.now();
  const rows = await query<MediaRow>(
    `SELECT id, subtitle_s3_key, subtitle_format FROM media_assets
      WHERE id = ANY($1::text[]) AND subtitle_s3_key IS NOT NULL`,
    [ids]
  );
  const results = [];
  for (const row of rows) {
    try {
      results.push(await computeOne(row));
    } catch (e) {
      console.warn('[vocab] compute failed', row.id, e instanceof Error ? e.stack?.slice(0, 500) : e);
      results.push({ id: row.id, unique: 0, core3000: 0, ms: 0 });
    }
  }
  if (results.length > 0) invalidateMediaBits();
  return { processed: results.length, totalMs: Date.now() - started, results };
}

/**
 * 补齐/刷新词汇统计：
 * - 没算过（新视频）
 * - 规则版本落后（我们改了口径）
 * - 字幕文件换了（重新生成/替换字幕；source_key 与当前 subtitle_s3_key 不一致）
 */
export async function computeMissingVocab(limit = 40) {
  const started = Date.now();
  const rows = await query<MediaRow>(
    `SELECT ma.id, ma.subtitle_s3_key, ma.subtitle_format
       FROM media_assets ma
       LEFT JOIN media_vocab mv ON mv.media_id = ma.id
      WHERE ma.subtitle_s3_key IS NOT NULL
        AND (
          mv.media_id IS NULL
          OR mv.stats_version < $2
          OR mv.source_key IS DISTINCT FROM ma.subtitle_s3_key
        )
      ORDER BY ma.id
      LIMIT $1`,
    [limit, VOCAB_RULE_VERSION]
  );
  const results = [];
  for (const row of rows) {
    try {
      results.push(await computeOne(row));
    } catch (e) {
      console.warn('[vocab] compute failed', row.id, e instanceof Error ? e.stack?.slice(0, 500) : e);
      results.push({ id: row.id, unique: 0, core3000: 0, ms: 0 });
    }
  }
  if (results.length > 0) invalidateMediaBits();
  return { processed: results.length, totalMs: Date.now() - started, results };
}
