import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { getSessionUser } from '@/lib/logto';
import { getMediaForViewer } from '@/lib/media';
import { isAdminId } from '@/lib/roles';
import { formatMsClock, serializeToSrt, serializeToSrtx } from '@/lib/subtitle';
import { loadMediaSubtitles } from '@/lib/subtitles-loader';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function highlightSavedWords(text: string, savedSet: Set<string>): string {
  if (savedSet.size === 0) return escapeHtml(text);
  return text.replace(/[A-Za-z]+(?:'[A-Za-z]+)?/g, (token) => {
    const clean = token.toLowerCase().replace(/'s$/, '');
    if (savedSet.has(clean)) {
      return `<span class="new-word">${escapeHtml(token)}</span>`;
    }
    return escapeHtml(token);
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const format = (request.nextUrl.searchParams.get('format') || 'html').toLowerCase();
  const scope = (request.nextUrl.searchParams.get('scope') || 'all').toLowerCase();
  const user = await getSessionUser();
  const [item, subData] = await Promise.all([
    getMediaForViewer(id, { userId: user.userId, admin: isAdminId(user.userId) }),
    loadMediaSubtitles(id, user.userId),
  ]);

  if (!item) {
    return NextResponse.json({ error: 'Media not found' }, { status: 404 });
  }

  let cues = subData.cues;
  if (scope === 'marked') cues = cues.filter((c) => c.isMarked);
  if (scope === 'noted') cues = cues.filter((c) => Boolean(c.noteText));

  const baseName = item.filename.replace(/\.[^.]+$/, '');

  if (format === 'srtx') {
    const body = serializeToSrtx(cues);
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.srtx')}`,
      },
    });
  }

  if (format === 'srt') {
    const body = serializeToSrt(cues);
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(baseName + '.srt')}`,
      },
    });
  }

  // Printable script-book HTML modeled after APK assets/subtitle_export_preview.html
  const savedSet = new Set<string>();
  if (user.userId) {
    const rows = await query<{ word: string }>('SELECT word FROM user_words WHERE user_id = $1', [user.userId]);
    rows.forEach((r) => savedSet.add(r.word.toLowerCase()));
  }

  const linesHtml = cues
    .map((cue, idx) => {
      const star = cue.isMarked ? '<span class="star">★</span>' : '';
      const main = highlightSavedWords(cue.primaryText, savedSet);
      const sec = cue.secondaryText ? `<div class="secondary">${escapeHtml(cue.secondaryText)}</div>` : '';
      const note = cue.noteText ? `<div class="note">笔记：${escapeHtml(cue.noteText)}</div>` : '';
      return `
        <div class="cue ${cue.isMarked ? 'marked' : ''}">
          <div class="meta">${idx + 1} · ${formatMsClock(cue.startMs)} ${star}</div>
          <div class="primary">${main}</div>
          ${sec}
          ${note}
        </div>
      `;
    })
    .join('\n');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(item.title)} - 台词本</title>
  <style>
    body { margin: 0; background: #eef1f5; color: #1f2328; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
    .toolbar { position: sticky; top: 0; background: #101820; color: #fff; padding: 12px 24px; display: flex; align-items: center; justify-content: space-between; z-index: 10; }
    .toolbar button { background: #1371e6; color: #fff; border: 0; padding: 8px 16px; border-radius: 8px; cursor: pointer; font-weight: 600; }
    .page { max-width: 820px; margin: 24px auto; background: #fff; padding: 42px 36px; border-radius: 12px; box-shadow: 0 12px 32px rgba(15,23,42,0.08); }
    h1 { margin: 0 0 8px; font-size: 26px; }
    .sub { color: #667085; font-size: 13px; margin-bottom: 28px; padding-bottom: 16px; border-bottom: 1px solid #e5e7eb; }
    .cue { margin-bottom: 18px; break-inside: avoid; }
    .cue.marked .primary { font-weight: 700; }
    .meta { font-size: 11px; color: #2d9b42; font-weight: 700; margin-bottom: 3px; }
    .star { color: #fdaa09; margin-left: 6px; }
    .primary { font-size: 17px; line-height: 1.5; color: #111827; }
    .secondary { font-size: 15px; line-height: 1.55; color: #4b5563; margin-top: 3px; }
    .new-word { color: #d97706; background: #fef3c7; padding: 0 3px; border-radius: 3px; font-weight: 700; text-decoration: underline dotted #f59e0b; }
    .note { margin-top: 8px; padding: 10px 12px; background: #f6f8fb; border-left: 3px solid #2563eb; border-radius: 6px; font-size: 13px; color: #3b4252; }
    @media print { body { background: #fff; } .toolbar { display: none; } .page { box-shadow: none; margin: 0; padding: 16px; } }
  </style>
</head>
<body>
  <div class="toolbar">
    <div><strong>${escapeHtml(item.title)}</strong> · 共 ${cues.length} 句</div>
    <button onclick="window.print()">打印 / 导出 PDF</button>
  </div>
  <main class="page">
    <h1>${escapeHtml(item.title)}</h1>
    <div class="sub">${escapeHtml(item.series)} · 橘黄色高亮为生词本单词</div>
    ${linesHtml || '<p>暂无匹配的台词内容。</p>'}
  </main>
</body>
</html>`;

  return new NextResponse(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}
