import { query } from './db';
import { cleanWordToken, generateLemmaCandidates } from './lemma';
export { cleanWordToken, generateLemmaCandidates };

export interface DictPhrase {
  pContent: string;
  pCn: string;
}

export interface DictFamilyItem {
  word: string;
  pos: string;
  uk: string | null;
  us: string | null;
  isBase: boolean;
}

export interface DictEntry {
  word: string;
  displayWord: string;
  ukPhonetic: string | null;
  usPhonetic: string | null;
  examTypes: string[];
  explains: string[];
  phrases: DictPhrase[];
  remMethod: string | null;
  source: string;
  /** 同源词形（economic / economy / economically…），按词性与长度排序 */
  family?: DictFamilyItem[];
}

interface DictRow {
  word: string;
  display_word: string;
  uk_phonetic: string | null;
  us_phonetic: string | null;
  exam_types: string[] | null;
  explains: string[] | null;
  phrases: DictPhrase[] | null;
  rem_method: string | null;
  source: string;
}

function rowToEntry(row: DictRow): DictEntry {
  return {
    word: row.word,
    displayWord: row.display_word,
    ukPhonetic: row.uk_phonetic,
    usPhonetic: row.us_phonetic,
    examTypes: row.exam_types || [],
    explains: Array.isArray(row.explains) ? row.explains : [],
    phrases: Array.isArray(row.phrases) ? row.phrases : [],
    remMethod: row.rem_method,
    source: row.source,
  };
}

async function fetchYoudaoFallback(word: string): Promise<DictEntry | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(
      `https://dict.youdao.com/jsonapi_s?doctype=json&jsonversion=4&q=${encodeURIComponent(word)}`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      ec?: {
        exam_type?: string[];
        word?: {
          ukphone?: string;
          usphone?: string;
          trs?: Array<{ pos?: string; tran?: string }>;
        };
      };
      phrs?: {
        phrs?: Array<{ headword?: string; translation?: string }>;
      };
    };

    const ecWord = data.ec?.word;
    const trs = ecWord?.trs || [];
    if (trs.length === 0) return null;

    const explains = trs
      .map((t) => `${t.pos ? t.pos + ' ' : ''}${t.tran || ''}`.trim())
      .filter(Boolean);
    const phrases: DictPhrase[] = (data.phrs?.phrs || [])
      .slice(0, 8)
      .map((p) => ({ pContent: p.headword || '', pCn: p.translation || '' }))
      .filter((p) => p.pContent && p.pCn);

    const entry: DictEntry = {
      word: word.toLowerCase(),
      displayWord: word,
      ukPhonetic: ecWord?.ukphone || null,
      usPhonetic: ecWord?.usphone || null,
      examTypes: data.ec?.exam_type || [],
      explains,
      phrases,
      remMethod: null,
      source: 'youdao',
    };

    // Persist into dict_words so subsequent lookups hit local PostgreSQL
    await query(
      `INSERT INTO dict_words (word, display_word, uk_phonetic, us_phonetic, exam_types, explains, phrases, rem_method, source)
       VALUES ($1, $2, $3, $4, $5::text[], $6::jsonb, $7::jsonb, NULL, 'youdao')
       ON CONFLICT (word) DO NOTHING`,
      [
        entry.word,
        entry.displayWord,
        entry.ukPhonetic,
        entry.usPhonetic,
        entry.examTypes,
        JSON.stringify(entry.explains),
        JSON.stringify(entry.phrases),
      ]
    ).catch(() => {});

    return entry;
  } catch {
    return null;
  }
}

export async function lookupWord(rawToken: string): Promise<{
  queryWord: string;
  entry: DictEntry | null;
}> {
  const clean = cleanWordToken(rawToken);
  if (!clean) {
    return { queryWord: rawToken, entry: null };
  }

  const candidates = generateLemmaCandidates(clean);
  const rows = await query<DictRow>(
    `SELECT word, display_word, uk_phonetic, us_phonetic, exam_types, explains, phrases, rem_method, source
     FROM dict_words
     WHERE word = ANY($1::text[])`,
    [candidates]
  );

  if (rows.length > 0) {
    const byWord = new Map(rows.map((r) => [r.word, r]));
    for (const c of candidates) {
      const hit = byWord.get(c);
      if (hit) {
        return { queryWord: clean, entry: rowToEntry(hit) };
      }
    }
  }

  // Fallback to Youdao dictionary API for inflected/new words (e.g., bewilderingly, antitrust)
  const online = await fetchYoudaoFallback(clean);
  return { queryWord: clean, entry: online };
}

export async function lookupWordsBatch(
  words: string[],
  options?: { allowOnlineFallback?: boolean }
): Promise<Map<string, DictEntry>> {
  const result = new Map<string, DictEntry>();
  if (words.length === 0) return result;

  const normalized = Array.from(new Set(words.map((w) => w.trim().toLowerCase()).filter(Boolean)));
  const candidatePool = new Set<string>();
  const candidatesByWord = new Map<string, string[]>();

  for (const w of normalized) {
    const cands = generateLemmaCandidates(w);
    candidatesByWord.set(w, cands);
    for (const c of cands) candidatePool.add(c);
  }

  const rows = await query<DictRow>(
    `SELECT word, display_word, uk_phonetic, us_phonetic, exam_types, explains, phrases, rem_method, source
     FROM dict_words
     WHERE word = ANY($1::text[])`,
    [Array.from(candidatePool)]
  );
  const byWord = new Map(rows.map((r) => [r.word, r]));

  const missing: string[] = [];
  for (const w of normalized) {
    const cands = candidatesByWord.get(w) || [w];
    let hit: DictRow | undefined;
    for (const c of cands) {
      hit = byWord.get(c);
      if (hit) break;
    }
    if (hit) {
      result.set(w, rowToEntry(hit));
    } else {
      missing.push(w);
    }
  }

  if (options?.allowOnlineFallback && missing.length > 0) {
    // Bounded concurrency for missing words (up to 30 words to keep request snappy)
    const toFetch = missing.slice(0, 30);
    const concurrency = 5;
    for (let i = 0; i < toFetch.length; i += concurrency) {
      const slice = toFetch.slice(i, i + concurrency);
      const fetched = await Promise.all(slice.map((w) => fetchYoudaoFallback(w)));
      slice.forEach((w, idx) => {
        if (fetched[idx]) result.set(w, fetched[idx]!);
      });
    }
  }

  return result;
}

export interface AnalyzedWord {
  word: string;
  count: number;
  ukPhonetic: string | null;
  usPhonetic: string | null;
  examTypes: string[];
  explains: string[];
  firstCueIndex: number;
  firstStartMs: number;
}

export async function analyzeSubtitleVocabulary(
  cues: Array<{ index: number; startMs: number; primaryText: string }>
): Promise<{
  words: AnalyzedWord[];
  examCounts: Record<string, number>;
}> {
  const tokenStats = new Map<string, { count: number; firstCueIndex: number; firstStartMs: number }>();
  const candidatePool = new Set<string>();
  const tokenToCandidates = new Map<string, string[]>();

  for (const cue of cues) {
    const matches = cue.primaryText.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) || [];
    for (const raw of matches) {
      const clean = cleanWordToken(raw);
      if (!clean || clean.length < 2) continue;
      if (!tokenStats.has(clean)) {
        tokenStats.set(clean, { count: 0, firstCueIndex: cue.index, firstStartMs: cue.startMs });
        const cands = generateLemmaCandidates(clean);
        tokenToCandidates.set(clean, cands);
        for (const c of cands) candidatePool.add(c);
      }
      tokenStats.get(clean)!.count += 1;
    }
  }

  if (candidatePool.size === 0) {
    return { words: [], examCounts: {} };
  }

  const rows = await query<DictRow>(
    `SELECT word, display_word, uk_phonetic, us_phonetic, exam_types, explains, phrases, rem_method, source
     FROM dict_words
     WHERE word = ANY($1::text[])`,
    [Array.from(candidatePool)]
  );
  const dictMap = new Map(rows.map((r) => [r.word, r]));

  const merged = new Map<string, AnalyzedWord>();
  for (const [token, stat] of tokenStats.entries()) {
    const cands = tokenToCandidates.get(token) || [token];
    let matched: DictRow | undefined;
    for (const c of cands) {
      matched = dictMap.get(c);
      if (matched) break;
    }
    if (!matched) continue;

    const existing = merged.get(matched.word);
    if (existing) {
      existing.count += stat.count;
      if (stat.firstCueIndex < existing.firstCueIndex) {
        existing.firstCueIndex = stat.firstCueIndex;
        existing.firstStartMs = stat.firstStartMs;
      }
    } else {
      merged.set(matched.word, {
        word: matched.display_word,
        count: stat.count,
        ukPhonetic: matched.uk_phonetic,
        usPhonetic: matched.us_phonetic,
        examTypes: matched.exam_types || [],
        explains: Array.isArray(matched.explains) ? matched.explains : [],
        firstCueIndex: stat.firstCueIndex,
        firstStartMs: stat.firstStartMs,
      });
    }
  }

  const examCounts: Record<string, number> = {};
  const list = Array.from(merged.values());
  for (const w of list) {
    for (const ex of w.examTypes) {
      examCounts[ex] = (examCounts[ex] || 0) + 1;
    }
  }

  list.sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
  return { words: list, examCounts };
}
