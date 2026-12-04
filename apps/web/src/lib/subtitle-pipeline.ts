import fs from 'node:fs';
import path from 'node:path';
import { translateSubtitleLines } from './ai';
import { parseSubtitleContent, serializeToVtt, type SubtitleCue } from './subtitle';

/**
 * 下载后字幕管线：
 * 1) 收集 yt-dlp 落盘的多语言字幕（<stem>.<lang>.vtt）
 * 2) 选出英文轨（学习主字幕）与中文轨（对照译文）
 * 3) 按时间轴合并成双语 VTT，写回播放器唯一认识的 <stem>.vtt
 * 4) 只有英文字幕时，调用 LLM 自动补中文对照，形成「英文主 + 中文副」精读字幕
 */

const EN_CODES = ['en', 'en-US', 'en-orig', 'en-GB', 'ai-en', 'en-en'];
const ZH_CODES = ['zh', 'zh-Hans', 'zh-Hant', 'zh-CN', 'zh-TW', 'zh-Hans-CN', 'ai-zh'];

export interface SubtitleTrack {
  lang: string;
  file: string;
  cues: SubtitleCue[];
}

export interface SubtitleFinalizeResult {
  written: string | null;
  cueCount: number;
  bilingual: boolean;
  translated: boolean;
  tracks: string[];
}

const SUB_EXT_RE = /\.(vtt|srt|ass|ssa|srtx|lrc)$/i;

function listSidecarTracks(videoAbsPath: string): Array<{ lang: string; file: string }> {
  const dir = path.dirname(videoAbsPath);
  const ext = path.extname(videoAbsPath);
  const stem = path.basename(videoAbsPath, ext);
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const found: Array<{ lang: string; file: string }> = [];
  for (const name of entries) {
    if (!name.startsWith(stem + '.')) continue;
    if (!SUB_EXT_RE.test(name)) continue;
    const rest = name.slice(stem.length + 1).replace(SUB_EXT_RE, '');
    // 跳过合并后的主字幕（<stem>.vtt）以及空语言标记
    if (!rest || /^(vtt|srt|ass|ssa|srtx|lrc)$/i.test(rest)) continue;
    found.push({ lang: rest, file: path.join(dir, name) });
  }
  return found;
}

function pickTrack(tracks: SubtitleTrack[], order: string[]): SubtitleTrack | null {
  for (const code of order) {
    const hit = tracks.find((t) => t.lang.toLowerCase() === code.toLowerCase());
    if (hit) return hit;
  }
  // 退化为前缀匹配（如 en-US-x-foo）
  for (const code of order) {
    const hit = tracks.find((t) => t.lang.toLowerCase().startsWith(code.toLowerCase()));
    if (hit) return hit;
  }
  return null;
}

function isCjkLine(text: string): boolean {
  return /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

/** 把两条轨按时间轴对齐合并为双语 cue 列表 */
function mergeTracks(en: SubtitleTrack | null, zh: SubtitleTrack | null): SubtitleCue[] {
  const base = en ?? zh;
  if (!base) return [];

  if (en && zh) {
    const zhCues = [...zh.cues].sort((a, b) => a.startMs - b.startMs);
    let zhPtr = 0;
    return en.cues
      .slice()
      .sort((a, b) => a.startMs - b.startMs)
      .map((cue, idx) => {
        // 找到与英文 cue 时间重叠最大的中文字幕
        let best: SubtitleCue | null = null;
        let bestOverlap = 0;
        for (let i = zhPtr; i < zhCues.length; i++) {
          const z = zhCues[i];
          if (z.startMs > cue.endMs + 800) break;
          const overlap = Math.min(z.endMs, cue.endMs) - Math.max(z.startMs, cue.startMs);
          if (overlap > bestOverlap) {
            bestOverlap = overlap;
            best = z;
          }
          if (z.endMs < cue.startMs - 800) zhPtr = i + 1;
        }
        return {
          index: idx,
          startMs: cue.startMs,
          endMs: cue.endMs,
          primaryText: cue.primaryText || cue.secondaryText,
          secondaryText: best ? best.primaryText || best.secondaryText : '',
        };
      });
  }

  const sorted = base.cues.slice().sort((a, b) => a.startMs - b.startMs);
  return sorted.map((cue, idx) => {
    const text = cue.primaryText || cue.secondaryText;
    if (en) {
      return {
        index: idx,
        startMs: cue.startMs,
        endMs: cue.endMs,
        primaryText: text,
        secondaryText: '',
      };
    }
    // 只有中文轨：中文做主字幕
    return {
      index: idx,
      startMs: cue.startMs,
      endMs: cue.endMs,
      primaryText: text,
      secondaryText: '',
    };
  });
}

/**
 * 收尾处理某个已下载视频的字幕。
 * translate=true 且只有英文轨时，用 LLM 自动生成中文对照。
 */
export async function finalizeDownloadedSubtitles(
  videoAbsPath: string,
  opts?: { translate?: boolean }
): Promise<SubtitleFinalizeResult> {
  const tracksRaw = listSidecarTracks(videoAbsPath);
  const tracks: SubtitleTrack[] = [];

  for (const t of tracksRaw) {
    try {
      const raw = fs.readFileSync(t.file, 'utf8');
      const cues = parseSubtitleContent(raw, path.extname(t.file).slice(1));
      if (cues.length > 0) tracks.push({ ...t, cues });
    } catch {
      // 单轨解析失败不影响其他轨
    }
  }

  if (tracks.length === 0) {
    return { written: null, cueCount: 0, bilingual: false, translated: false, tracks: [] };
  }

  let en = pickTrack(tracks, EN_CODES);
  let zh = pickTrack(tracks, ZH_CODES);

  // 兜底：按内容判断语言
  if (!en) en = tracks.find((t) => !isCjkLine(t.cues[0]?.primaryText || '')) ?? null;
  if (!zh) {
    const cjkTrack = tracks.find((t) => isCjkLine(t.cues[0]?.primaryText || ''));
    if (cjkTrack && cjkTrack !== en) zh = cjkTrack;
  }

  let cues = mergeTracks(en, zh);
  let translated = false;

  if (opts?.translate !== false && en && !zh && cues.length > 0) {
    const lines = cues.map((c) => c.primaryText);
    const zhLines = await translateSubtitleLines(lines, 'zh');
    const filled = zhLines.filter(Boolean).length;
    if (filled > 0) {
      cues = cues.map((c, i) => ({ ...c, secondaryText: zhLines[i] || '' }));
      translated = true;
    }
  }

  if (cues.length === 0) {
    return { written: null, cueCount: 0, bilingual: false, translated: false, tracks: tracksRaw.map((t) => t.lang) };
  }

  const ext = path.extname(videoAbsPath);
  const stem = videoAbsPath.slice(0, videoAbsPath.length - ext.length);
  const target = `${stem}.vtt`;
  fs.writeFileSync(target, serializeToVtt(cues), 'utf8');

  // 清掉分语言侧车，避免播放器误选与目录混乱
  for (const t of tracksRaw) {
    try {
      if (path.resolve(t.file) !== path.resolve(target)) fs.unlinkSync(t.file);
    } catch {
      // ignore
    }
  }

  return {
    written: target,
    cueCount: cues.length,
    bilingual: Boolean(zh) || translated,
    translated,
    tracks: tracksRaw.map((t) => t.lang),
  };
}

/** 返回该视频可用的字幕情况（用于 UI 提示 / 兜底） */
export function inspectSubtitles(videoAbsPath: string): { main: string | null; sidecars: string[] } {
  const ext = path.extname(videoAbsPath);
  const stem = videoAbsPath.slice(0, videoAbsPath.length - ext.length);
  const main = [`${stem}.vtt`, `${stem}.srt`, `${stem}.srtx`].find((p) => fs.existsSync(p)) ?? null;
  return { main, sidecars: listSidecarTracks(videoAbsPath).map((t) => t.lang) };
}
