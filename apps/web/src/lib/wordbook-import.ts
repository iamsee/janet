export interface InvalidImportLine {
  line: number;
  text: string;
  reason: string;
}

export interface WordImportParseResult {
  valid: boolean;
  formatError: string | null;
  totalLines: number;
  nonEmptyLines: number;
  blankLines: number;
  uniqueWords: string[];
  duplicateWords: string[];
  invalidLines: InvalidImportLine[];
}

const MAX_IMPORT_BYTES = 512 * 1024; // 512 KB
const MAX_IMPORT_LINES = 5000;
// Matches single English word (e.g. rental, co-founder, o'clock) or short phrase up to 3 words
const VALID_WORD_LINE_RE = /^[A-Za-z](?:[A-Za-z'-]*[A-Za-z])?(?:\s+[A-Za-z](?:[A-Za-z'-]*[A-Za-z])?){0,2}$/;

export function parseAndValidateWordImportText(rawText: string): WordImportParseResult {
  if (!rawText || !rawText.trim()) {
    return {
      valid: false,
      formatError: '导入内容为空，请上传包含英文单词列表的 .txt 文件（每行一个单词）',
      totalLines: 0,
      nonEmptyLines: 0,
      blankLines: 0,
      uniqueWords: [],
      duplicateWords: [],
      invalidLines: [],
    };
  }

  if (Buffer.byteLength(rawText, 'utf8') > MAX_IMPORT_BYTES) {
    return {
      valid: false,
      formatError: '文件过大（超过 512KB 上限），请拆分后再导入',
      totalLines: 0,
      nonEmptyLines: 0,
      blankLines: 0,
      uniqueWords: [],
      duplicateWords: [],
      invalidLines: [],
    };
  }

  // Reject binary / NUL bytes
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(rawText)) {
    return {
      valid: false,
      formatError: '检测到非纯文本或二进制控制字符，仅支持 UTF-8 编码的 .txt 纯文本',
      totalLines: 0,
      nonEmptyLines: 0,
      blankLines: 0,
      uniqueWords: [],
      duplicateWords: [],
      invalidLines: [],
    };
  }

  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const trimmedAll = normalized.trim();

  // Early detection of wrong file types (JSON / XML / HTML / SRT / VTT)
  if (trimmedAll.startsWith('{') || trimmedAll.startsWith('[')) {
    return {
      valid: false,
      formatError: '检测到 JSON 格式。生词导入仅支持每行一个英文单词的纯文本 .txt（如：rental）',
      totalLines: 0,
      nonEmptyLines: 0,
      blankLines: 0,
      uniqueWords: [],
      duplicateWords: [],
      invalidLines: [],
    };
  }
  if (trimmedAll.startsWith('WEBVTT') || normalized.includes('-->')) {
    return {
      valid: false,
      formatError: '检测到字幕文件格式（VTT/SRT）。请上传纯英文单词列表 .txt 文件',
      totalLines: 0,
      nonEmptyLines: 0,
      blankLines: 0,
      uniqueWords: [],
      duplicateWords: [],
      invalidLines: [],
    };
  }

  const lines = normalized.split('\n');
  if (lines.length > MAX_IMPORT_LINES) {
    return {
      valid: false,
      formatError: `行数过多（${lines.length} 行，单次最多支持 ${MAX_IMPORT_LINES} 行）`,
      totalLines: lines.length,
      nonEmptyLines: 0,
      blankLines: 0,
      uniqueWords: [],
      duplicateWords: [],
      invalidLines: [],
    };
  }

  const seen = new Set<string>();
  const uniqueWords: string[] = [];
  const duplicateWords: string[] = [];
  const invalidLines: InvalidImportLine[] = [];
  let blankLines = 0;
  let nonEmptyLines = 0;

  lines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const trimmed = rawLine.trim();
    if (!trimmed) {
      blankLines += 1;
      return;
    }
    nonEmptyLines += 1;

    if (trimmed.length > 64) {
      invalidLines.push({
        line: lineNo,
        text: trimmed.slice(0, 48) + '...',
        reason: '单行长度超过 64 个字符，不符合单词格式',
      });
      return;
    }

    if (trimmed.includes(',') || trimmed.includes('\t')) {
      invalidLines.push({
        line: lineNo,
        text: trimmed,
        reason: '包含逗号或制表符，请使用每行一个单词的 .txt 格式（勿混用 CSV/TSV）',
      });
      return;
    }

    if (!VALID_WORD_LINE_RE.test(trimmed)) {
      invalidLines.push({
        line: lineNo,
        text: trimmed,
        reason: '仅允许纯英文单词（如 rental、panicked，不含数字/中文/特殊符号）',
      });
      return;
    }

    const lower = trimmed.replace(/\s+/g, ' ').toLowerCase();
    if (seen.has(lower)) {
      duplicateWords.push(lower);
    } else {
      seen.add(lower);
      uniqueWords.push(lower);
    }
  });

  const valid = uniqueWords.length > 0 && invalidLines.length === 0;
  let formatError: string | null = null;
  if (uniqueWords.length === 0 && invalidLines.length === 0) {
    formatError = '未识别到任何有效单词';
  } else if (invalidLines.length > 0) {
    formatError = `共有 ${invalidLines.length} 行不符合“每行一个英文单词”格式规范`;
  }

  return {
    valid,
    formatError,
    totalLines: lines.length,
    nonEmptyLines,
    blankLines,
    uniqueWords,
    duplicateWords,
    invalidLines,
  };
}
