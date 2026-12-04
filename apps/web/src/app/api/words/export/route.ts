import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { requireSessionUser } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function csvCell(val: string | null | undefined): string {
  const s = (val || '').replace(/"/g, '""');
  return `"${s}"`;
}

export async function GET(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const fmtParam = request.nextUrl.searchParams.get('format');
  const format = fmtParam === 'tsv' ? 'tsv' : fmtParam === 'txt' ? 'txt' : 'csv';
  const rows = await query<{
    word: string;
    uk_phonetic: string | null;
    us_phonetic: string | null;
    explains: string[];
    exam_types: string[];
    media_title: string | null;
    cue_text: string | null;
    cue_trans: string | null;
    note: string | null;
  }>(
    `SELECT word, uk_phonetic, us_phonetic, explains, exam_types, media_title, cue_text, cue_trans, note
     FROM user_words WHERE user_id = $1 ORDER BY created_at DESC`,
    [auth.user.userId]
  );

  if (format === 'txt') {
    const body = rows.map((r) => r.word).join('\n') + (rows.length > 0 ? '\n' : '');
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="janet-words.txt"',
      },
    });
  }

  if (format === 'tsv') {
    // Anki-friendly TSV: Front (Word + Phonetic + Context) \t Back (Explains + Translation)
    const lines = rows.map((r) => {
      const phon = r.us_phonetic ? `/${r.us_phonetic}/` : r.uk_phonetic ? `/${r.uk_phonetic}/` : '';
      const front = `${r.word} ${phon}${r.cue_text ? `<br><small>${r.cue_text}</small>` : ''}`.replace(/\t/g, ' ');
      const back = `${(r.explains || []).join('<br>')}${r.cue_trans ? `<br><small>${r.cue_trans}</small>` : ''}`.replace(/\t/g, ' ');
      return `${front}\t${back}\t${(r.exam_types || []).join(' ')}`;
    });
    return new NextResponse(lines.join('\n'), {
      headers: {
        'Content-Type': 'text/tab-separated-values; charset=utf-8',
        'Content-Disposition': 'attachment; filename="janet-anki-words.tsv"',
      },
    });
  }

  const header = 'Word,US Phonetic,UK Phonetic,Exam Tags,Explains,Source Video,Context Sentence,Context Translation,Note';
  const lines = rows.map((r) =>
    [
      csvCell(r.word),
      csvCell(r.us_phonetic),
      csvCell(r.uk_phonetic),
      csvCell((r.exam_types || []).join(' / ')),
      csvCell((r.explains || []).join(' | ')),
      csvCell(r.media_title),
      csvCell(r.cue_text),
      csvCell(r.cue_trans),
      csvCell(r.note),
    ].join(',')
  );

  return new NextResponse('\uFEFF' + [header, ...lines].join('\n'), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="janet-wordbook.csv"',
    },
  });
}
