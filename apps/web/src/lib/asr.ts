import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { translateSubtitleLines } from './ai';
import type { SubtitleCue } from './subtitle';
import { getFfmpegPath, getFfprobePath } from './media';

const execFileAsync = promisify(execFile);

/**
 * 无字幕视频的 ASR 兜底：本地 ffmpeg 切片 + 集群内 SenseVoiceSmall 转写
 * ---------------------------------------------------------------------------
 * 为什么用「静音切窗」而不是整段转写：
 * SenseVoice 的 OpenAI 兼容接口不返回时间戳（segments 为空），
 * 整段转写只能拿到一大段文本，无法做逐句精读/跟读。
 * 这里先用 silencedetect 找到自然停顿，再按 12~18s 切窗逐段转写，
 * 每个窗口自带起止时间，即可还原成可逐句点击的字幕。
 */

const TRANSCRIBE_URL = process.env.ASR_ENDPOINT || '';
const ASR_KEY =
  process.env.ASR_API_KEY ||
  process.env.OPENAI_API_KEY ||
  '';
const ASR_MODEL = process.env.ASR_MODEL || 'SenseVoiceSmall';

/** 首选：集群内 faster-whisper sidecar（带段级时间戳，英文准确率明显更高） */
const WHISPER_SIDECAR = process.env.ASR_SIDECAR_URL || '';

export interface AsrProgress {
  stage: 'extract' | 'silence' | 'transcribe' | 'translate' | 'done';
  done: number;
  total: number;
  message?: string;
}

interface Window {
  start: number;
  end: number;
}

async function extractWav(input: string, outWav: string): Promise<void> {
  await execFileAsync(getFfmpegPath(), [
    '-y',
    '-loglevel',
    'error',
    '-i',
    input,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-c:a',
    'pcm_s16le',
    outWav,
  ]);
}

async function probeDuration(file: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(getFfprobePath(), [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      file,
    ]);
    return Number(stdout.trim()) || 0;
  } catch {
    return 0;
  }
}

async function detectSilences(wav: string): Promise<Array<{ start: number; end: number }>> {
  try {
    const { stderr } = await execFileAsync(
      getFfmpegPath(),
      ['-hide_banner', '-nostats', '-i', wav, '-af', 'silencedetect=noise=-32dB:d=0.35', '-f', 'null', '-'],
      { maxBuffer: 32 * 1024 * 1024 }
    );
    const out = String(stderr || '');
    const silences: Array<{ start: number; end: number }> = [];
    const starts = [...out.matchAll(/silence_start:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    const ends = [...out.matchAll(/silence_end:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    for (let i = 0; i < starts.length; i++) {
      silences.push({ start: starts[i], end: ends[i] ?? starts[i] + 0.5 });
    }
    return silences;
  } catch {
    return [];
  }
}

/** 以静音为天然切点，把音频切成 12~18 秒的窗口 */
function buildWindows(duration: number, silences: Array<{ start: number; end: number }>): Window[] {
  const TARGET = 14;
  const MAX = 20;
  const windows: Window[] = [];
  let cursor = 0;

  const midpoints = silences
    .map((s) => ({ at: (s.start + s.end) / 2, dur: s.end - s.start }))
    .filter((s) => s.dur >= 0.35)
    .map((s) => s.at)
    .sort((a, b) => a - b);

  while (cursor < duration - 0.4) {
    const elapsed = 0;
    const target = cursor + TARGET;
    let cut = -1;
    for (const m of midpoints) {
      if (m > cursor + 6 && m <= cursor + MAX) {
        if (Math.abs(m - target) < Math.abs(cut - target) || cut < 0) cut = m;
      }
    }
    if (cut < 0) cut = Math.min(cursor + TARGET, duration);
    if (duration - cut < 3) cut = duration;
    windows.push({ start: cursor, end: cut });
    cursor = cut;
    if (cut >= duration) break;
    void elapsed;
  }
  return windows;
}

async function sliceWav(wav: string, start: number, end: number, out: string): Promise<void> {
  await execFileAsync(getFfmpegPath(), [
    '-y',
    '-loglevel',
    'error',
    '-ss',
    start.toFixed(2),
    '-to',
    end.toFixed(2),
    '-i',
    wav,
    '-c',
    'copy',
    out,
  ]);
}

async function transcribeChunk(wavChunk: string): Promise<string> {
  const buf = fs.readFileSync(wavChunk);
  const form = new FormData();
  form.append('model', ASR_MODEL);
  form.append('response_format', 'json');
  form.append('file', new Blob([buf], { type: 'audio/wav' }), path.basename(wavChunk));

  const resp = await fetch(TRANSCRIBE_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ASR_KEY}` },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  if (!resp.ok) {
    throw new Error(`ASR HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  }
  const json = (await resp.json()) as { text?: string };
  return (json.text || '').trim();
}

/** 按标点/长度把窗口文本拆成多条字幕，时间按字符数比例分配 */
function splitToCues(
  startMs: number,
  endMs: number,
  text: string,
  indexStart: number
): SubtitleCue[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const MAX_CHARS = 90;
  if (clean.length <= MAX_CHARS) {
    return [{ index: indexStart, startMs, endMs, primaryText: clean, secondaryText: '' }];
  }

  const parts: string[] = [];
  const sentences = clean.split(/(?<=[.!?。！？])\s*/);
  for (const s of sentences) {
    if (s.length <= MAX_CHARS) {
      if (s.trim()) parts.push(s.trim());
      continue;
    }
    const clauses = s.split(/(?<=[,;，；:])\s*/);
    let buf = '';
    for (const c of clauses) {
      if (buf && (buf + ' ' + c).length > MAX_CHARS) {
        parts.push(buf.trim());
        buf = c;
      } else {
        buf = buf ? `${buf} ${c}` : c;
      }
    }
    if (buf.trim()) parts.push(buf.trim());
  }

  const totalChars = parts.reduce((acc, p) => acc + p.length, 0) || 1;
  const span = Math.max(500, endMs - startMs);
  let cursor = startMs;
  return parts.map((p, i) => {
    const dur = Math.max(600, Math.round((p.length / totalChars) * span));
    const cueStart = cursor;
    const cueEnd = Math.min(endMs, cursor + dur);
    cursor = cueEnd;
    return { index: indexStart + i, startMs: cueStart, endMs: cueEnd, primaryText: p, secondaryText: '' };
  });
}

/**
 * 用 Whisper 的**词级时间戳**重建字幕：按句末标点归句，句子起止取首尾词的真实时间。
 * 这样既不会被 30s 窗口切断单词（"mega|speed"），也不会因按字数硬切产生半句。
 */
function cuesFromWords(
  words: Array<{ start: number; end: number; word: string }>
): SubtitleCue[] {
  const ABBREV = /\b(Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|vs|etc|Inc|Ltd|Co|No|Fig|U\.S|U\.K|a\.m|p\.m)\.$/;
  const cues: SubtitleCue[] = [];
  let cur: { startMs: number; endMs: number; text: string } | null = null;

  const flush = () => {
    if (!cur) return;
    const text = cur.text.replace(/\s+/g, ' ').trim();
    if (text) cues.push(...splitIntoCues(cur.startMs, cur.endMs, text, cues.length));
    cur = null;
  };

  for (const w of words) {
    const token = w.word ?? '';
    if (!token.trim()) continue;
    if (!cur) {
      cur = { startMs: Math.round(w.start * 1000), endMs: Math.round(w.end * 1000), text: token.trim() };
    } else {
      cur.text += token;
      cur.endMs = Math.round(w.end * 1000);
    }
    const t = token.trim();
    if (/[.!?。！？]$/.test(t) && !ABBREV.test(t)) flush();
  }
  flush();
  return cues;
}

/**
 * Whisper 原生段落 → 字幕 cue（词级时间戳缺失时的兜底）：
 * 1) 把落在句中的段边界并回整句
 * 2) 按句末标点重新切句
 * 3) 单句过长才退到分号/逗号/空格边界
 */
function cuesFromWhisperSegments(
  segs: Array<{ start: number; end: number; text: string }>
): SubtitleCue[] {
  const raw = segs
    .map((s) => ({
      startMs: Math.round(s.start * 1000),
      endMs: Math.round(s.end * 1000),
      text: (s.text || '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((s) => s.text.length > 0);

  const merged: typeof raw = [];
  const MAX_MERGE_CHARS = 320;
  for (const cur of raw) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const gap = cur.startMs - prev.endMs;
      const prevEndsSentence = /[.!?。！？]$/.test(prev.text);
      const mergedLen = prev.text.length + 1 + cur.text.length;
      // Whisper 的段边界常落在句中（30s 窗口切分），上一段无句末标点且间隔很短 → 并回整句
      const joinable = !prevEndsSentence && gap < 600 && mergedLen <= MAX_MERGE_CHARS;
      if (joinable) {
        prev.text = `${prev.text} ${cur.text}`.replace(/\s+/g, ' ').trim();
        prev.endMs = Math.max(prev.endMs, cur.endMs);
        continue;
      }
    }
    merged.push({ ...cur });
  }

  const cues: SubtitleCue[] = [];
  for (const m of merged) {
    cues.push(...splitIntoCues(m.startMs, m.endMs, m.text, cues.length));
  }
  return cues;
}

/** 按句末标点切句（避免 U.S. / Mr. 之类缩写误切） */
function splitSentences(text: string): string[] {
  const guarded = text
    .replace(/\b(Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|vs|etc|Inc|Ltd|Co|No|Fig|U\.S|U\.K|a\.m|p\.m)\.\s/gi, '$1<DOT> ');
  const parts = guarded
    .split(/(?<=[.!?。！？])\s+(?=[A-Z0-9"“'（(\u4e00-\u9fff])|(?<=[。！？])/)
    .map((p) => p.replace(/<DOT>/g, '.').trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [text];
}

/** 一句话一条字幕；过长才退化到分号→逗号→空格 */
function splitIntoCues(
  startMs: number,
  endMs: number,
  text: string,
  indexStart: number
): SubtitleCue[] {
  const MAX_SENTENCE = 220;
  const MAX_HARD = 280;
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  let parts = splitSentences(clean);

  // 超长句：分号 → 逗号 → 空格（绝不切断单词）
  const refine = (p: string, re?: RegExp): string[] => {
    if (p.length <= MAX_SENTENCE) return [p];
    if (re) {
      const pieces = p.split(re).filter(Boolean);
      if (pieces.length > 1) return pieces.flatMap((x) => refine(x));
    }
    if (p.length <= MAX_HARD) return [p];
    const out: string[] = [];
    let rest = p;
    while (rest.length > MAX_SENTENCE) {
      let cut = rest.lastIndexOf(' ', MAX_SENTENCE);
      if (cut < Math.floor(MAX_SENTENCE * 0.5)) cut = MAX_SENTENCE;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
    return out;
  };

  parts = parts.flatMap((p) => refine(p, /(?<=[;；])\s+/)).flatMap((p) => refine(p, /(?<=[,，])\s+/));

  if (parts.length <= 1) {
    return [{ index: indexStart, startMs, endMs, primaryText: clean, secondaryText: '' }];
  }

  const total = parts.reduce((acc, p) => acc + p.length, 0) || 1;
  const span = Math.max(600, endMs - startMs);
  let cursor = startMs;
  return parts.map((p, i) => {
    const dur = Math.max(500, Math.round((p.length / total) * span));
    const cueStart = cursor;
    const cueEnd = Math.min(endMs, cursor + dur);
    cursor = cueEnd;
    return {
      index: indexStart + i,
      startMs: cueStart,
      endMs: cueEnd,
      primaryText: p.trim(),
      secondaryText: '',
    };
  });
}

/**
 * 首选路径：faster-whisper sidecar 整段转写（自带 VAD + 段级时间戳）
 * 失败返回 null，交由 SenseVoice 窗口兜底。
 */
async function transcribeWithWhisper(
  videoAbsPath: string,
  onProgress?: (p: AsrProgress) => void,
  forcedLanguage?: string
): Promise<{ cues: SubtitleCue[]; language: string } | null> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'janet-whisper-'));
  const wav = path.join(tmpDir, 'audio.wav');
  try {
    onProgress?.({ stage: 'extract', done: 0, total: 1, message: '抽取音轨（Whisper）' });
    await extractWav(videoAbsPath, wav);
    const buf = fs.readFileSync(wav);
    const form = new FormData();
    form.append('file', new Blob([buf], { type: 'audio/wav' }), 'audio.wav');
    // 需要词级时间戳来还原「按句」字幕（避免 Whisper 30s 窗口把单词切断）
    form.append('word_timestamps', '1');
    // 已知语言的频道（如 CGTN English）强制指定，避免开头几十秒误判成中文
    if (forcedLanguage) form.append('language', forcedLanguage);
    // 不传 language：交给 Whisper 自动识别（英文视频识别为 en，中文为 zh）
    // 注意：中文素材千万不要强制 language=en，否则 Whisper 会把中文"翻译"成英文

    onProgress?.({ stage: 'transcribe', done: 0, total: 1, message: 'Whisper 整段转写中' });
    const resp = await fetch(`${WHISPER_SIDECAR}/transcribe`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(60 * 60 * 1000),
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      language?: string;
      words?: Array<{ start: number; end: number; word: string }>;
      segments?: Array<{ start: number; end: number; text: string }>;
    };
    const words = json.words || [];
    const segs = json.segments || [];
    if (words.length === 0 && segs.length === 0) return null;

    const cues = words.length > 0 ? cuesFromWords(words) : cuesFromWhisperSegments(segs);
    onProgress?.({ stage: 'transcribe', done: 1, total: 1, message: `Whisper 完成 ${cues.length} 句` });
    return { cues, language: (json.language || '').toLowerCase() };
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * 对本地视频文件做 ASR，返回带时间轴的 cue。
 * 策略：asr-service（faster-whisper，GPU）优先 → SenseVoice 静音切窗兜底。
 */
export async function transcribeVideoToCues(
  videoAbsPath: string,
  onProgress?: (p: AsrProgress) => void,
  forcedLanguage?: string
): Promise<SubtitleCue[]> {
  const viaWhisper = await transcribeWithWhisper(videoAbsPath, onProgress, forcedLanguage);
  if (viaWhisper && viaWhisper.cues.length > 0) return viaWhisper.cues;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'janet-asr-'));
  const wav = path.join(tmpDir, 'audio.wav');
  try {
    onProgress?.({ stage: 'extract', done: 0, total: 1, message: '抽取音轨' });
    await extractWav(videoAbsPath, wav);
    const duration = await probeDuration(wav);
    if (!duration || duration < 1) return [];

    onProgress?.({ stage: 'silence', done: 0, total: 1, message: '检测语音停顿' });
    const silences = await detectSilences(wav);
    const windows = buildWindows(duration, silences);

    const cues: SubtitleCue[] = [];
    for (let i = 0; i < windows.length; i++) {
      const w = windows[i];
      const chunk = path.join(tmpDir, `chunk-${i}.wav`);
      try {
        await sliceWav(wav, w.start, w.end, chunk);
        const text = await transcribeChunk(chunk);
        if (text) {
          cues.push(
            ...splitToCues(
              Math.round(w.start * 1000),
              Math.round(w.end * 1000),
              text,
              cues.length
            )
          );
        }
      } catch {
        // 单个窗口失败不影响整体
      } finally {
        try {
          fs.unlinkSync(chunk);
        } catch {
          // ignore
        }
      }
      onProgress?.({
        stage: 'transcribe',
        done: i + 1,
        total: windows.length,
        message: `转写 ${i + 1}/${windows.length}`,
      });
    }
    return cues;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * ASR + 自动生成对照译文：
 * - 英文素材 → 主英、副中（英语学习主线）
 * - 中文素材 → 主中、副英（避免中文再"翻译成中文"）
 */
export async function transcribeVideoToBilingualCues(
  videoAbsPath: string,
  onProgress?: (p: AsrProgress) => void,
  opts?: { language?: string }
): Promise<SubtitleCue[]> {
  const forced = opts?.language;
  const viaWhisper = await transcribeWithWhisper(videoAbsPath, onProgress, forced);
  const cues = viaWhisper?.cues?.length
    ? viaWhisper.cues
    : await transcribeVideoToCues(videoAbsPath, onProgress, forced);
  if (cues.length === 0) return cues;

  const isChinese = forced
    ? forced.startsWith('zh')
    : Boolean(viaWhisper?.language?.startsWith('zh'));
  const target: 'zh' | 'en' = isChinese ? 'en' : 'zh';

  onProgress?.({
    stage: 'translate',
    done: 0,
    total: cues.length,
    message: target === 'zh' ? '生成中文对照' : '生成英文对照',
  });
  const translated = await translateSubtitleLines(
    cues.map((c) => c.primaryText),
    target
  );
  return cues.map((c, i) => ({ ...c, secondaryText: translated[i] || '' }));
}
