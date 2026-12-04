export interface SubtitleCue {
  index: number;
  startMs: number;
  endMs: number;
  primaryText: string;
  secondaryText: string;
  isMarked?: boolean;
  noteText?: string | null;
}

const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const LATIN_RE = /[A-Za-z]/;

export function parseTimestampToMs(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]) || 0;
    const m = Number(parts[1]) || 0;
    const s = Number(parts[2]) || 0;
    return Math.round((h * 3600 + m * 60 + s) * 1000);
  }
  if (parts.length === 2) {
    const m = Number(parts[0]) || 0;
    const s = Number(parts[1]) || 0;
    return Math.round((m * 60 + s) * 1000);
  }
  return 0;
}

export function formatMsToTimestamp(ms: number, comma = false): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor((clamped % 3600000) / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const rem = clamped % 1000;
  const sep = comma ? ',' : '.';
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(rem).padStart(3, '0')}`;
}

export function formatMsClock(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function stripTags(line: string): string {
  return line
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function splitPrimarySecondary(lines: string[]): {
  primaryText: string;
  secondaryText: string;
  isMarked: boolean;
  noteText: string | null;
} {
  // Handle Janet SRTX format ([MARK:]1, [NOTE:]..., [en:]..., [zh:]...)
  const hasSrtxLang = lines.some((l) => /^\[(en|zh|ja|ko|fr|de|es|MARK|NOTE):\]/i.test(l));
  if (hasSrtxLang) {
    let isMarked = false;
    let noteText: string | null = null;
    const enParts: string[] = [];
    const zhParts: string[] = [];
    for (const raw of lines) {
      if (raw.startsWith('[MARK:]')) {
        isMarked = raw.slice('[MARK:]'.length).trim() === '1';
      } else if (raw.startsWith('[NOTE:]')) {
        noteText = raw.slice('[NOTE:]'.length).trim() || null;
      } else if (raw.startsWith('[en:]')) {
        enParts.push(raw.slice('[en:]'.length).trim());
      } else if (raw.startsWith('[zh:]')) {
        zhParts.push(raw.slice('[zh:]'.length).trim());
      }
    }
    return {
      primaryText: enParts.join(' '),
      secondaryText: zhParts.join(' '),
      isMarked,
      noteText,
    };
  }

  // Standard VTT / SRT bilingual cues: separate non-CJK (English/Latin) lines and CJK lines
  const enLines: string[] = [];
  const zhLines: string[] = [];

  for (const raw of lines) {
    const clean = stripTags(raw);
    if (!clean) continue;
    const hasCjk = CJK_RE.test(clean);
    const hasLatin = LATIN_RE.test(clean);

    if (hasCjk && !hasLatin) {
      zhLines.push(clean);
    } else if (hasCjk && hasLatin) {
      // Mixed line (e.g. "他们谈论AI和甲骨文（Oracle）"), treat as Chinese translation if >= 2 CJK chars
      const cjkCount = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
      if (cjkCount >= 2 || zhLines.length > 0) {
        zhLines.push(clean);
      } else {
        enLines.push(clean);
      }
    } else {
      enLines.push(clean);
    }
  }

  // Fallback: if all lines went into zh or en when there are 2 lines, keep line1=primary, line2=secondary
  if (enLines.length === 0 && zhLines.length > 1) {
    return {
      primaryText: zhLines[0],
      secondaryText: zhLines.slice(1).join(' '),
      isMarked: false,
      noteText: null,
    };
  }

  return {
    primaryText: enLines.join(' ').replace(/\s+/g, ' ').trim(),
    secondaryText: zhLines.join('').trim(),
    isMarked: false,
    noteText: null,
  };
}

export function parseSubtitleContent(rawContent: string, formatHint?: string): SubtitleCue[] {
  const normalized = rawContent.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  if (formatHint === 'ass' || formatHint === 'ssa' || /^\[Script Info\]/m.test(normalized)) {
    return parseAssSubtitles(normalized);
  }

  if (formatHint === 'lrc' || /^\[\d{2}:\d{2}\.\d{2,3}\]/m.test(normalized)) {
    return parseLrcSubtitles(normalized);
  }

  const blocks = normalized.split(/\n\n+/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    // Skip VTT headers / metadata blocks
    const first = lines[0];
    if (
      first.startsWith('WEBVTT') ||
      first.startsWith('NOTE') ||
      first.startsWith('STYLE') ||
      first.startsWith('REGION') ||
      first.startsWith('origin:')
    ) {
      // Sometimes "WEBVTT\nKind: captions\nLanguage: en" has no blank line before first cue if malformed, check if --> exists
      if (!lines.some((l) => l.includes('-->'))) continue;
    }

    const timingLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx];
    const [startRaw, restRaw] = timingLine.split('-->');
    if (!startRaw || !restRaw) continue;
    const endRaw = restRaw.trim().split(/\s+/)[0];
    const startMs = parseTimestampToMs(startRaw);
    const endMs = parseTimestampToMs(endRaw);
    if (endMs <= startMs) continue;

    const textLines = lines.slice(timingLineIdx + 1);
    if (textLines.length === 0) continue;

    const parsed = splitPrimarySecondary(textLines);
    if (!parsed.primaryText && !parsed.secondaryText) continue;

    cues.push({
      index: cues.length,
      startMs,
      endMs,
      primaryText: parsed.primaryText || parsed.secondaryText,
      secondaryText: parsed.primaryText ? parsed.secondaryText : '',
      isMarked: parsed.isMarked,
      noteText: parsed.noteText,
    });
  }

  return cues;
}

function parseAssSubtitles(content: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const lines = content.split('\n');
  let formatOrder = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('Format:') && line.includes('Start') && line.includes('Text')) {
      formatOrder = line
        .slice('Format:'.length)
        .split(',')
        .map((s) => s.trim());
      continue;
    }
    if (!line.startsWith('Dialogue:')) continue;
    const body = line.slice('Dialogue:'.length).trim();
    const parts: string[] = [];
    let current = '';
    for (let i = 0; i < body.length; i++) {
      if (body[i] === ',' && parts.length < formatOrder.length - 1) {
        parts.push(current.trim());
        current = '';
      } else {
        current += body[i];
      }
    }
    parts.push(current.trim());

    const startIdx = formatOrder.indexOf('Start');
    const endIdx = formatOrder.indexOf('End');
    const textIdx = formatOrder.indexOf('Text');
    if (startIdx === -1 || endIdx === -1 || textIdx === -1) continue;

    const startMs = parseTimestampToMs(parts[startIdx] || '0');
    const endMs = parseTimestampToMs(parts[endIdx] || '0');
    if (endMs <= startMs) continue;

    const rawText = (parts[textIdx] || '').replace(/\\N/gi, '\n').replace(/\\n/g, '\n');
    const split = splitPrimarySecondary(rawText.split('\n'));
    if (!split.primaryText && !split.secondaryText) continue;

    cues.push({
      index: cues.length,
      startMs,
      endMs,
      primaryText: split.primaryText || split.secondaryText,
      secondaryText: split.primaryText ? split.secondaryText : '',
      isMarked: false,
      noteText: null,
    });
  }

  cues.sort((a, b) => a.startMs - b.startMs);
  return cues.map((c, idx) => ({ ...c, index: idx }));
}

function parseLrcSubtitles(content: string): SubtitleCue[] {
  const regex = /^\[(\d{2}:\d{2}(?:\.\d{2,3})?)\](.*)$/;
  const rawEntries: Array<{ startMs: number; text: string }> = [];
  for (const line of content.split('\n')) {
    const m = line.trim().match(regex);
    if (!m) continue;
    const startMs = parseTimestampToMs(m[1]);
    const text = m[2].trim();
    if (text) rawEntries.push({ startMs, text });
  }
  rawEntries.sort((a, b) => a.startMs - b.startMs);
  return rawEntries.map((entry, idx) => ({
    index: idx,
    startMs: entry.startMs,
    endMs: idx + 1 < rawEntries.length ? rawEntries[idx + 1].startMs : entry.startMs + 4000,
    primaryText: entry.text,
    secondaryText: '',
    isMarked: false,
    noteText: null,
  }));
}

export function serializeToVtt(cues: SubtitleCue[]): string {
  const out = ['WEBVTT', 'Kind: captions', 'Language: en', ''];
  for (const cue of cues) {
    out.push(`${formatMsToTimestamp(cue.startMs)} --> ${formatMsToTimestamp(cue.endMs)}`);
    if (cue.primaryText) out.push(cue.primaryText);
    if (cue.secondaryText) out.push(cue.secondaryText);
    out.push('');
  }
  return out.join('\n');
}

export function serializeToSrt(cues: SubtitleCue[]): string {
  const out: string[] = [];
  cues.forEach((cue, i) => {
    out.push(String(i + 1));
    out.push(`${formatMsToTimestamp(cue.startMs, true)} --> ${formatMsToTimestamp(cue.endMs, true)}`);
    if (cue.primaryText) out.push(cue.primaryText);
    if (cue.secondaryText) out.push(cue.secondaryText);
    out.push('');
  });
  return out.join('\n');
}

export function serializeToSrtx(cues: SubtitleCue[]): string {
  const out = ['origin:en', ''];
  cues.forEach((cue, i) => {
    out.push(String(i + 1));
    out.push(`${formatMsToTimestamp(cue.startMs, true)} --> ${formatMsToTimestamp(cue.endMs, true)}`);
    if (cue.isMarked) out.push('[MARK:]1');
    if (cue.noteText) out.push(`[NOTE:]${cue.noteText.replace(/\n/g, ' ')}`);
    if (cue.primaryText) out.push(`[en:]${cue.primaryText}`);
    if (cue.secondaryText) out.push(`[zh:]${cue.secondaryText}`);
    out.push('');
  });
  return out.join('\n');
}
