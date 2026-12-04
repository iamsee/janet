import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Pool } from 'pg';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl });

async function flushBatch(items) {
  if (items.length === 0) return;
  const dedup = new Map();
  for (const item of items) {
    dedup.set(item.word, item);
  }
  const unique = Array.from(dedup.values());
  const placeholders = [];
  const values = [];
  unique.forEach((r, idx) => {
    const base = idx * 8;
    placeholders.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}::text[], $${base + 6}::jsonb, $${base + 7}::jsonb, $${base + 8}, 'offline')`
    );
    values.push(
      r.word,
      r.displayWord,
      r.ukPhonetic,
      r.usPhonetic,
      r.examTypes,
      JSON.stringify(r.explains),
      JSON.stringify(r.phrases),
      r.remMethod
    );
  });

  await pool.query(
    `INSERT INTO dict_words (word, display_word, uk_phonetic, us_phonetic, exam_types, explains, phrases, rem_method, source)
     VALUES ${placeholders.join(',')}
     ON CONFLICT (word) DO UPDATE SET
       display_word = EXCLUDED.display_word,
       uk_phonetic = COALESCE(EXCLUDED.uk_phonetic, dict_words.uk_phonetic),
       us_phonetic = COALESCE(EXCLUDED.us_phonetic, dict_words.us_phonetic),
       exam_types = EXCLUDED.exam_types,
       explains = EXCLUDED.explains,
       phrases = EXCLUDED.phrases,
       rem_method = COALESCE(EXCLUDED.rem_method, dict_words.rem_method)`,
    values
  );
}

async function main() {
  const dictPath = path.resolve(process.cwd(), 'data/tinglee.words.json');
  if (!fs.existsSync(dictPath)) {
    throw new Error(`Dictionary file not found: ${dictPath}`);
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS dict_words (
      word TEXT PRIMARY KEY,
      display_word TEXT NOT NULL,
      uk_phonetic TEXT,
      us_phonetic TEXT,
      exam_types TEXT[] NOT NULL DEFAULT '{}',
      explains JSONB NOT NULL DEFAULT '[]',
      phrases JSONB NOT NULL DEFAULT '[]',
      rem_method TEXT,
      source TEXT NOT NULL DEFAULT 'offline',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_dict_words_exam_types ON dict_words USING GIN (exam_types);
  `);

  const rl = readline.createInterface({
    input: fs.createReadStream(dictPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  const batch = [];
  let total = 0;

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const raw = JSON.parse(trimmed);
    const displayWord = String(raw.__word || '').trim();
    if (!displayWord) continue;
    batch.push({
      word: displayWord.toLowerCase(),
      displayWord,
      ukPhonetic: raw['uk-phonetic'] || null,
      usPhonetic: raw['us-phonetic'] || null,
      examTypes: Array.isArray(raw.exam_type) ? raw.exam_type : [],
      explains: Array.isArray(raw.explains) ? raw.explains : [],
      phrases: Array.isArray(raw.phrases) ? raw.phrases : [],
      remMethod: raw.remMethod || null,
    });
    if (batch.length >= 500) {
      await flushBatch(batch.splice(0, batch.length));
      total += 500;
      if (total % 5000 === 0) console.log(`Seeded ${total} words...`);
    }
  }
  if (batch.length > 0) {
    total += batch.length;
    await flushBatch(batch.splice(0, batch.length));
  }

  const countRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM dict_words');
  console.log(`Done! Processed ${total} entries; dict_words total rows: ${countRes.rows[0].cnt}`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
