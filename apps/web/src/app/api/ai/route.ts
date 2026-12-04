import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import {
  analyzeSentenceGrammar,
  analyzeWordGloss,
  analyzeWordRootAffix,
  generateWordContextSentences,
} from '@/lib/ai';
import { query } from '@/lib/db';
import { requireSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  try {
    const body = (await request.json()) as {
      action: 'syntax' | 'root-affix' | 'context' | 'library-examples' | 'word-gloss';
      sentence?: string;
      word?: string;
      contextSentence?: string;
    };

    if (body.action === 'syntax') {
      if (!body.sentence?.trim()) {
        return NextResponse.json({ error: 'sentence is required' }, { status: 400 });
      }
      const result = await analyzeSentenceGrammar(body.sentence.trim());
      return NextResponse.json({ ok: true, result });
    }

    if (body.action === 'word-gloss') {
      if (!body.word?.trim()) {
        return NextResponse.json({ error: 'word is required' }, { status: 400 });
      }
      const word = body.word.trim().toLowerCase();
      const sentence = (body.sentence || body.contextSentence || '').trim();
      const hash = createHash('sha1').update(sentence).digest('hex').slice(0, 16);

      // 命中缓存直接返回（同一个词在同一句里只算一次）
      const hit = await query<{ gloss: string }>(
        'SELECT gloss FROM word_gloss WHERE word = $1 AND sentence_hash = $2 LIMIT 1',
        [word, hash]
      );
      if (hit[0]?.gloss) {
        return NextResponse.json({ ok: true, result: { gloss: hit[0].gloss }, cached: true });
      }

      const result = await analyzeWordGloss(word, sentence);
      if (result.gloss) {
        await query(
          `INSERT INTO word_gloss (word, sentence_hash, gloss)
           VALUES ($1, $2, $3)
           ON CONFLICT (word, sentence_hash) DO UPDATE SET gloss = EXCLUDED.gloss, created_at = NOW()`,
          [word, hash, result.gloss]
        );
      }
      return NextResponse.json({ ok: true, result });
    }

    if (body.action === 'root-affix') {
      if (!body.word?.trim()) {
        return NextResponse.json({ error: 'word is required' }, { status: 400 });
      }
      const result = await analyzeWordRootAffix(body.word.trim(), body.contextSentence);
      return NextResponse.json({ ok: true, result });
    }

    if (body.action === 'context') {
      if (!body.word?.trim()) {
        return NextResponse.json({ error: 'word is required' }, { status: 400 });
      }
      const result = await generateWordContextSentences(body.word.trim());
      return NextResponse.json({ ok: true, result });
    }

    if (body.action === 'library-examples') {
      const targetWord = (body.word || '').trim().toLowerCase();
      if (!targetWord) {
        return NextResponse.json({ error: 'word is required' }, { status: 400 });
      }

      // Query real sentences from documents & subtitles in pollykann database
      const docRows = await query<{
        title: string;
        resource_id: string;
        format: string;
        segments: Array<{ text: string; page: number }>;
      }>(
        "SELECT title, resource_id, format, segments FROM document_extracts WHERE status = 'ready' AND full_text ILIKE $1 LIMIT 10",
        [`%${targetWord}%`]
      );

      const matches: Array<{ sourceTitle: string; resourceId: string; text: string; page?: number }> = [];
      const wordRegex = new RegExp(`\\b${targetWord}\\b`, 'i');

      for (const row of docRows) {
        if (!Array.isArray(row.segments)) continue;
        for (const seg of row.segments) {
          if (wordRegex.test(seg.text)) {
            matches.push({
              sourceTitle: row.title,
              resourceId: row.resource_id,
              text: seg.text,
              page: seg.page,
            });
            if (matches.length >= 8) break;
          }
        }
        if (matches.length >= 8) break;
      }

      return NextResponse.json({ ok: true, matches });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'AI 分析失败' },
      { status: 500 }
    );
  }
}
