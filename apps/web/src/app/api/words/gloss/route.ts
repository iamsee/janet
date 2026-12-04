import { NextRequest, NextResponse } from 'next/server';
import { lookupWord } from '@/lib/dictionary';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 跟读首遍朗读用的「词义」：直接用本地词典的第一条中文释义。
 *
 * 为什么不用 LLM：LLM 要 2.9s（公网实测），而词典查询 ~30ms。
 * 代价是拿不到「这句话里」的义项，但用户明确表示只需要知道这个词什么意思，
 * 速度优先 → 取 explains[0] 的前两个义项，去掉词性前缀。
 */
function pickGloss(explains: string[] | null | undefined): string | null {
  const first = (explains || []).find((x) => x && x.trim());
  if (!first) return null;
  const body = first
    .replace(/^[a-z]+\.\s*/i, '')          // 去掉 "n. " / "vt. " 等
    .replace(/^\（[^）]*\）/, '')
    .trim();
  const senses = body
    .split(/[；;]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 2);
  const gloss = senses.join('；');
  return gloss ? gloss.slice(0, 24) : body.slice(0, 24);
}

export async function GET(request: NextRequest) {
  const word = (request.nextUrl.searchParams.get('word') || '').trim();
  if (!word) return NextResponse.json({ error: 'word required' }, { status: 400 });

  try {
    const { entry } = await lookupWord(word);
    const gloss = pickGloss(entry?.explains);
    if (!gloss) return NextResponse.json({ ok: false, gloss: null }, { status: 200 });
    return NextResponse.json({ ok: true, gloss, lemma: entry?.word ?? word });
  } catch {
    return NextResponse.json({ ok: false, gloss: null }, { status: 200 });
  }
}
