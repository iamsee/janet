import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import { createWorker } from 'tesseract.js';
import { query } from './db';
import type { DocumentExtractRecord, DocumentSegment } from './types';

const MAX_CONTENT_BYTES = 2 * 1024 * 1024; // 2 MB extracted text cap
const MAX_OCR_PAGES = 20; // Matches Kensaku's scanned PDF per-pass page budget

export type SniffedDocFormat = 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'epub' | 'md' | 'txt' | 'csv' | 'unknown';

/**
 * Comprehensive document & OCR text sanitization (Kensaku whitespace & control character normalization).
 * Eliminates ASCII SOH (0x01), nulls, unprintable control codes, zero-width chars,
 * non-breaking spaces, and unifies ligatures so text renders cleanly without tofu boxes.
 */
export function sanitizeDocumentText(text: string): string {
  if (!text) return '';
  return text
    // Replace ASCII control codes (0x00-0x08, 0x0B, 0x0C, 0x0E-0x1F, 0x7F) with a standard space
    // Notice: \t (0x09) and \n (0x0A) are preserved
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    // Strip zero-width characters and soft hyphens
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    // Normalize various Unicode spaces (NBSP, em space, en space, ideographic space, etc.) to standard space
    .replace(/[\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g, ' ')
    // Normalize typographic ligatures to individual characters
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/\uFB05/g, 'ft')
    .replace(/\uFB06/g, 'st');
}

/**
 * Port of Kensaku's `content.rs::fold()` for OCR noise-tolerant search
 * (rn -> m, vv -> w, cl -> d, 0 -> o, 1/l/| -> i, 5/$ -> s, 8 -> b).
 */
export function foldOcrText(text: string): string {
  const lower = text.toLowerCase();
  let out = '';
  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i];
    const next = lower[i + 1];
    if (ch === 'r' && next === 'n') {
      out += 'm';
      i += 1;
    } else if (ch === 'v' && next === 'v') {
      out += 'w';
      i += 1;
    } else if (ch === 'c' && next === 'l') {
      out += 'd';
      i += 1;
    } else if (ch === '0') {
      out += 'o';
    } else if (ch === '1' || ch === 'l' || ch === '|') {
      out += 'i';
    } else if (ch === '5' || ch === '$') {
      out += 's';
    } else if (ch === '8') {
      out += 'b';
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Magic-byte format sniffing modeled after Kensaku's `extract/mod.rs::sniff_format()`.
 */
export async function sniffDocumentFormat(filePath: string): Promise<SniffedDocFormat> {
  const ext = path.extname(filePath).toLowerCase().slice(1);
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);

    if (bytesRead >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
      return 'pdf';
    }
    if (bytesRead >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
      // ZIP-based Office / EPUB container
      if (ext === 'docx' || ext === 'pptx' || ext === 'xlsx' || ext === 'epub') {
        return ext;
      }
      const raw = fs.readFileSync(filePath);
      const zip = await JSZip.loadAsync(raw);
      if (zip.file('word/document.xml')) return 'docx';
      if (zip.file('ppt/presentation.xml')) return 'pptx';
      if (zip.file('xl/workbook.xml')) return 'xlsx';
      if (zip.file('META-INF/container.xml')) return 'epub';
    }
  } catch {
    // fallback to extension
  }

  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx' || ext === 'pptx' || ext === 'xlsx' || ext === 'epub') return ext;
  if (ext === 'md' || ext === 'markdown') return 'md';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  if (ext === 'txt' || ext === 'log') return 'txt';
  return 'unknown';
}

function decodeXmlEntities(xml: string): string {
  return xml
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num) || 32))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16) || 32));
}

function getOcrLangPath(): string {
  return (
    process.env.OCR_LANG_PATH ||
    path.join(
      process.env.DATA_DIR || '/data',
      'ocr-lang'
    )
  );
}

async function runOfflineOcrOnPages(
  parser: PDFParse,
  pageCount: number
): Promise<{ textByPage: Array<{ page: number; text: string }>; engine: string }> {
  const langPath = getOcrLangPath();
  const hasChi = fs.existsSync(path.join(langPath, 'chi_sim.traineddata.gz'));
  const hasEng = fs.existsSync(path.join(langPath, 'eng.traineddata.gz'));
  const langs = hasEng && hasChi ? 'eng+chi_sim' : hasEng ? 'eng' : 'eng';

  const worker = await createWorker(langs, 1, {
    langPath: hasEng ? langPath : undefined,
    cachePath: '/tmp',
  });

  const limit = Math.min(pageCount, MAX_OCR_PAGES);
  const textByPage: Array<{ page: number; text: string }> = [];

  try {
    // Stream one page at a time (mirroring Kensaku pdf_image.rs memory budget)
    for (let pageNum = 1; pageNum <= limit; pageNum++) {
      const shot = await parser.getScreenshot({
        partial: [pageNum],
        desiredWidth: 1600,
        imageBuffer: true,
        imageDataUrl: false,
      });
      const imgBuf = shot.pages[0]?.data;
      if (!imgBuf || imgBuf.length === 0) continue;

      const res = await worker.recognize(Buffer.from(imgBuf));
      const cleaned = (res.data.text || '').trim();
      if (cleaned) {
        textByPage.push({ page: pageNum, text: cleaned });
      }
    }
  } finally {
    await worker.terminate();
  }

  return { textByPage, engine: `tesseract-offline(${langs})` };
}

/**
 * Cleans PDF/OCR lines and splits into natural English/bilingual study sentences.
 */
export function segmentPagesForStudy(
  pages: Array<{ page: number; text: string }>
): DocumentSegment[] {
  const segments: DocumentSegment[] = [];

  for (const p of pages) {
    const rawCleaned = sanitizeDocumentText(p.text);
    const normalized = rawCleaned
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/-\n([a-z])/g, '$1') // De-hyphenate wrapped English PDF words
      .trim();
    if (!normalized) continue;

    // Split into paragraphs on double-newline or markdown headings
    const paragraphs = normalized
      .split(/\n{2,}/)
      .map((para) => para.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim())
      .filter((para) => para.length > 0);

    for (const para of paragraphs) {
      // Split paragraph into sentences while preserving abbreviations/decimals decently
      const sentences = para
        .split(/(?<=[.!?。！？])\s+(?=[A-Z0-9"“'(\u4e00-\u9fff])/)
        .map((s) => s.trim())
        .filter(Boolean);

      for (const sent of sentences) {
        if (sent.length <= 260) {
          segments.push({
            index: segments.length,
            page: p.page,
            text: sent,
          });
        } else {
          // Break overly long sentences at clause boundaries
          const clauses = sent.split(/(?<=[,;；:])\s+/);
          let buf = '';
          for (const cl of clauses) {
            if (buf && buf.length + cl.length > 220) {
              segments.push({ index: segments.length, page: p.page, text: buf.trim() });
              buf = cl;
            } else {
              buf = buf ? `${buf} ${cl}` : cl;
            }
          }
          if (buf.trim()) {
            segments.push({ index: segments.length, page: p.page, text: buf.trim() });
          }
        }
      }
    }
  }

  return segments;
}

async function extractRawDocument(filePath: string, format: SniffedDocFormat): Promise<{
  pageCount: number;
  isScanned: boolean;
  isEncrypted: boolean;
  ocrEngine: string;
  pages: Array<{ page: number; text: string }>;
}> {
  if (format === 'pdf') {
    const data = fs.readFileSync(filePath);
    const parser = new PDFParse({ data });
    try {
      const textRes = await parser.getText();
      const pageCount = textRes.total || textRes.pages.length || 1;
      const nonEmptyPages = textRes.pages
        .map((p) => ({
          page: p.num,
          text: sanitizeDocumentText(p.text || '').trim(),
        }))
        .filter((p) => p.text.length > 0);
      const totalChars = nonEmptyPages.reduce((acc, p) => acc + p.text.length, 0);

      // Kensaku scanned PDF heuristic: < 50 characters across the document
      if (pageCount > 0 && totalChars < 50) {
        const ocr = await runOfflineOcrOnPages(parser, pageCount);
        return {
          pageCount,
          isScanned: true,
          isEncrypted: false,
          ocrEngine: ocr.engine,
          pages: ocr.textByPage,
        };
      }

      return {
        pageCount,
        isScanned: false,
        isEncrypted: false,
        ocrEngine: 'pdf-text-layer',
        pages: nonEmptyPages,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/password|encrypt/i.test(msg)) {
        return {
          pageCount: 0,
          isScanned: false,
          isEncrypted: true,
          ocrEngine: 'encrypted',
          pages: [],
        };
      }
      throw err;
    } finally {
      await parser.destroy().catch(() => {});
    }
  }

  if (format === 'docx') {
    const res = await mammoth.extractRawText({ path: filePath });
    const text = (res.value || '').trim();
    return {
      pageCount: 1,
      isScanned: false,
      isEncrypted: false,
      ocrEngine: 'mammoth-docx',
      pages: text ? [{ page: 1, text }] : [],
    };
  }

  if (format === 'pptx') {
    const zip = await JSZip.loadAsync(fs.readFileSync(filePath));
    const slideFiles = Object.keys(zip.files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml/)?.[1] || 0);
        const nb = Number(b.match(/slide(\d+)\.xml/)?.[1] || 0);
        return na - nb;
      });
    const pages: Array<{ page: number; text: string }> = [];
    for (let i = 0; i < slideFiles.length; i++) {
      const xml = await zip.file(slideFiles[i])!.async('string');
      const matches = Array.from(xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)).map((m) =>
        decodeXmlEntities(m[1])
      );
      const slideText = matches.join(' ').replace(/\s+/g, ' ').trim();
      if (slideText) pages.push({ page: i + 1, text: slideText });
    }
    return {
      pageCount: Math.max(1, slideFiles.length),
      isScanned: false,
      isEncrypted: false,
      ocrEngine: 'zip-xml-pptx',
      pages,
    };
  }

  if (format === 'xlsx') {
    const zip = await JSZip.loadAsync(fs.readFileSync(filePath));
    const ssFile = zip.file('xl/sharedStrings.xml');
    if (!ssFile) {
      return { pageCount: 1, isScanned: false, isEncrypted: false, ocrEngine: 'zip-xml-xlsx', pages: [] };
    }
    const xml = await ssFile.async('string');
    const items = Array.from(xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g))
      .map((m) => decodeXmlEntities(m[1]).trim())
      .filter(Boolean);
    return {
      pageCount: 1,
      isScanned: false,
      isEncrypted: false,
      ocrEngine: 'zip-xml-xlsx',
      pages: items.length > 0 ? [{ page: 1, text: items.join('\n') }] : [],
    };
  }

  if (format === 'epub') {
    const zip = await JSZip.loadAsync(fs.readFileSync(filePath));
    const htmlFiles = Object.keys(zip.files)
      .filter((k) => /\.(xhtml|html|htm)$/i.test(k) && !k.includes('__MACOSX'))
      .sort();
    const pages: Array<{ page: number; text: string }> = [];
    for (let i = 0; i < htmlFiles.length; i++) {
      const html = await zip.file(htmlFiles[i])!.async('string');
      const text = decodeXmlEntities(
        html
          .replace(/<script[\s\S]*?<\/script>/gi, '')
          .replace(/<style[\s\S]*?<\/style>/gi, '')
          .replace(/<\/(p|div|h[1-6]|li|br)>/gi, '\n')
          .replace(/<[^>]+>/g, ' ')
      )
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (text) pages.push({ page: i + 1, text });
    }
    return {
      pageCount: Math.max(1, pages.length),
      isScanned: false,
      isEncrypted: false,
      ocrEngine: 'zip-xml-epub',
      pages,
    };
  }

  // Plain text / Markdown / CSV
  const raw = fs.readFileSync(filePath, 'utf8').slice(0, MAX_CONTENT_BYTES);
  const cleaned =
    format === 'md'
      ? raw
          .replace(/^```[\s\S]*?^```/gm, '')
          .replace(/^#+\s*/gm, '')
          .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
          .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      : raw;
  return {
    pageCount: 1,
    isScanned: false,
    isEncrypted: false,
    ocrEngine: 'plain-text',
    pages: cleaned.trim() ? [{ page: 1, text: cleaned.trim() }] : [],
  };
}

const inFlightExtractions = new Map<string, Promise<DocumentExtractRecord>>();

export async function getOrExtractDocument(
  resourceId: string,
  filePath: string,
  title: string,
  options?: { force?: boolean }
): Promise<DocumentExtractRecord> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Document not found: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  const mtimeMs = Math.round(stat.mtimeMs);
  const fileSize = stat.size;

  if (!options?.force) {
    const cached = await query<{
      resource_id: string;
      file_mtime_ms: string;
      file_size: string;
      format: string;
      title: string;
      page_count: number;
      is_scanned: boolean;
      is_encrypted: boolean;
      ocr_engine: string | null;
      full_text: string;
      segments: DocumentSegment[];
      status: DocumentExtractRecord['status'];
      error_msg: string | null;
      updated_at: string;
    }>('SELECT * FROM document_extracts WHERE resource_id = $1', [resourceId]);

    if (
      cached[0] &&
      cached[0].status === 'ready' &&
      Number(cached[0].file_mtime_ms) === mtimeMs &&
      Number(cached[0].file_size) === fileSize
    ) {
      return {
        resourceId: cached[0].resource_id,
        format: cached[0].format,
        title: cached[0].title,
        pageCount: cached[0].page_count,
        isScanned: cached[0].is_scanned,
        isEncrypted: cached[0].is_encrypted,
        ocrEngine: cached[0].ocr_engine,
        fullText: cached[0].full_text,
        segments: Array.isArray(cached[0].segments) ? cached[0].segments : [],
        status: cached[0].status,
        errorMsg: cached[0].error_msg,
        updatedAt: String(cached[0].updated_at),
      };
    }
  }

  const existingJob = inFlightExtractions.get(resourceId);
  if (existingJob) return existingJob;

  const job = (async (): Promise<DocumentExtractRecord> => {
    const format = await sniffDocumentFormat(filePath);
    try {
      const extracted = await extractRawDocument(filePath, format);
      let fullText = extracted.pages
        .map((p) => (extracted.pageCount > 1 ? `--- Page ${p.page} ---\n${p.text}` : p.text))
        .join('\n\n');
      if (fullText.length > MAX_CONTENT_BYTES) {
        fullText = fullText.slice(0, MAX_CONTENT_BYTES) + '\n... [content truncated at limit]';
      }
      const folded = foldOcrText(fullText);
      const segments = segmentPagesForStudy(extracted.pages);

      await query(
        `INSERT INTO document_extracts (
           resource_id, file_path, file_mtime_ms, file_size, format, title,
           page_count, is_scanned, is_encrypted, ocr_engine, full_text, folded_text,
           segments, status, error_msg, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, 'ready', NULL, NOW())
         ON CONFLICT (resource_id) DO UPDATE SET
           file_path = EXCLUDED.file_path,
           file_mtime_ms = EXCLUDED.file_mtime_ms,
           file_size = EXCLUDED.file_size,
           format = EXCLUDED.format,
           title = EXCLUDED.title,
           page_count = EXCLUDED.page_count,
           is_scanned = EXCLUDED.is_scanned,
           is_encrypted = EXCLUDED.is_encrypted,
           ocr_engine = EXCLUDED.ocr_engine,
           full_text = EXCLUDED.full_text,
           folded_text = EXCLUDED.folded_text,
           segments = EXCLUDED.segments,
           status = 'ready',
           error_msg = NULL,
           updated_at = NOW()`,
        [
          resourceId,
          filePath,
          mtimeMs,
          fileSize,
          format,
          title,
          extracted.pageCount,
          extracted.isScanned,
          extracted.isEncrypted,
          extracted.ocrEngine,
          fullText,
          folded,
          JSON.stringify(segments),
        ]
      );

      return {
        resourceId,
        format,
        title,
        pageCount: extracted.pageCount,
        isScanned: extracted.isScanned,
        isEncrypted: extracted.isEncrypted,
        ocrEngine: extracted.ocrEngine,
        fullText,
        segments,
        status: 'ready',
        errorMsg: null,
        updatedAt: new Date().toISOString(),
      };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      await query(
        `INSERT INTO document_extracts (
           resource_id, file_path, file_mtime_ms, file_size, format, title, status, error_msg, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'error', $7, NOW())
         ON CONFLICT (resource_id) DO UPDATE SET
           status = 'error',
           error_msg = EXCLUDED.error_msg,
           updated_at = NOW()`,
        [resourceId, filePath, mtimeMs, fileSize, format, title, errorMsg]
      ).catch(() => {});

      return {
        resourceId,
        format,
        title,
        pageCount: 1,
        isScanned: false,
        isEncrypted: false,
        ocrEngine: null,
        fullText: '',
        segments: [],
        status: 'error',
        errorMsg,
        updatedAt: new Date().toISOString(),
      };
    } finally {
      inFlightExtractions.delete(resourceId);
    }
  })();

  inFlightExtractions.set(resourceId, job);
  return job;
}
