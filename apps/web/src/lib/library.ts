import fs from 'node:fs';
import path from 'node:path';
import type { ResourceKind } from './types';

/**
 * ============================================================================
 * 单一学习资源库根目录规范（Library Root Convention）
 * ----------------------------------------------------------------------------
 * 全库只允许一个根目录。所有入库内容（网页上传、网络抓取、手工拷贝）
 * 必须落在该根目录下的约定子目录中，扫描器只认这一棵树。
 *
 * <ROOT>/
 * ├── 00-inbox/                 收件箱：网页上传 / 临时拖入，待归类
 * ├── 10-video/
 * │   ├── series/<系列名>/      连续剧集、课程合集（一个系列一个文件夹）
 * │   └── single/               单集视频、电影、访谈片段
 * ├── 20-audio/                 纯音频：听力磨耳朵、播客、MP3
 * │   └── <来源>/               bilibili / youtube / 手工
 * ├── 30-doc/
 * │   ├── pdf/                  PDF 读物
 * │   ├── office/               docx / pptx / xlsx
 * │   ├── ebook/                epub
 * │   └── text/                 md / txt / csv
 * ├── 40-import/
 * │   ├── bilibili/<UP主>/      B 站抓取自动落盘
 * │   └── youtube/<频道>/       YouTube 抓取自动落盘
 * └── .janet/                   系统目录（缓存/临时），扫描器跳过
 * ============================================================================
 */

export const LIBRARY_DIRS = {
  inbox: '00-inbox',
  video: '10-video',
  videoSeries: '10-video/series',
  videoSingle: '10-video/single',
  audio: '20-audio',
  doc: '30-doc',
  docPdf: '30-doc/pdf',
  docOffice: '30-doc/office',
  docEbook: '30-doc/ebook',
  docText: '30-doc/text',
  importRoot: '40-import',
  importBilibili: '40-import/bilibili',
  importYoutube: '40-import/youtube',
  system: '.janet',
} as const;

/** 需要自动创建的空目录骨架（顺序即展示顺序） */
export const LIBRARY_SKELETON: Array<{ dir: string; label: string; note: string }> = [
  { dir: LIBRARY_DIRS.inbox, label: '00-inbox 收件箱', note: '网页上传/临时文件默认落点，待人工归类' },
  { dir: LIBRARY_DIRS.videoSeries, label: '10-video/series 剧集与课程', note: '每个系列一个子文件夹，如 毕老师侃英语/' },
  { dir: LIBRARY_DIRS.videoSingle, label: '10-video/single 单集视频', note: '电影、单集访谈、零散视频' },
  { dir: LIBRARY_DIRS.audio, label: '20-audio 音频', note: '听力磨耳朵、播客、MP3' },
  { dir: LIBRARY_DIRS.docPdf, label: '30-doc/pdf PDF 读物', note: '带文本层或扫描件，自动 OCR' },
  { dir: LIBRARY_DIRS.docOffice, label: '30-doc/office Office 文档', note: 'docx / pptx / xlsx' },
  { dir: LIBRARY_DIRS.docEbook, label: '30-doc/ebook 电子书', note: 'epub' },
  { dir: LIBRARY_DIRS.docText, label: '30-doc/text 文本', note: 'md / txt / csv' },
  { dir: LIBRARY_DIRS.importBilibili, label: '40-import/bilibili 抓取', note: '按 UP 主自动建子目录' },
  { dir: LIBRARY_DIRS.importYoutube, label: '40-import/youtube 抓取', note: '按频道自动建子目录' },
  { dir: LIBRARY_DIRS.system, label: '.janet 系统目录', note: '缓存与临时文件，不参与扫描' },
];

/** 页面/接口展示用的约定说明 */
export function describeConvention(): Array<{ dir: string; label: string; note: string }> {
  return LIBRARY_SKELETON;
}

/** 在指定根目录下创建缺失的骨架目录，返回本次新建的相对路径 */
export function ensureLibrarySkeleton(rootResolved: string): string[] {
  const created: string[] = [];
  for (const item of LIBRARY_SKELETON) {
    const abs = path.join(rootResolved, item.dir);
    if (!fs.existsSync(abs)) {
      fs.mkdirSync(abs, { recursive: true, mode: 0o775 });
      created.push(item.dir);
    }
    // 某些 NAS/FUSE 挂载会忽略 mkdir 的 mode，显式补一次权限，避免出现 000 目录
    try {
      const mode = fs.statSync(abs).mode & 0o777;
      if (mode !== 0o775) fs.chmodSync(abs, 0o775);
    } catch {
      // ignore
    }
  }
  return created;
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** 清洗文件/目录名：去掉路径分隔符与非法字符，压缩空白 */
export function sanitizeEntryName(name: string, fallback = 'untitled'): string {
  const cleaned = name
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

/** 按资源类型给出「规范化落点」相对路径（不含文件名） */
export function libraryDirForKind(kind: ResourceKind, opts?: { series?: string }): string {
  switch (kind) {
    case 'video':
      return opts?.series
        ? path.posix.join(LIBRARY_DIRS.videoSeries, sanitizeEntryName(opts.series))
        : LIBRARY_DIRS.videoSingle;
    case 'audio':
      return LIBRARY_DIRS.audio;
    case 'pdf':
      return LIBRARY_DIRS.docPdf;
    case 'document':
      return LIBRARY_DIRS.docOffice;
    case 'text':
      return LIBRARY_DIRS.docText;
    default:
      return LIBRARY_DIRS.inbox;
  }
}

/** 网络抓取落点：40-import/<平台>/<作者> */
export function importDirForPlatform(platform: string, uploader?: string): string {
  const platformDir =
    platform === 'bilibili' ? LIBRARY_DIRS.importBilibili : LIBRARY_DIRS.importYoutube;
  return uploader
    ? path.posix.join(platformDir, sanitizeEntryName(uploader))
    : platformDir;
}

export interface LibraryCategoryInfo {
  /** 稳定标识，参与 seriesSlug */
  key: string;
  /** 展示给人看的系列名 */
  label: string;
  /** 展示给人看的一句话说明 */
  note: string;
}

const DOC_LABELS: Record<string, LibraryCategoryInfo> = {
  pdf: { key: 'doc-pdf', label: 'PDF 读物', note: 'PDF 文本层/扫描件' },
  office: { key: 'doc-office', label: 'Office 文档', note: 'docx / pptx / xlsx' },
  ebook: { key: 'doc-ebook', label: '电子书', note: 'epub' },
  text: { key: 'doc-text', label: '文本笔记', note: 'md / txt / csv' },
};

/**
 * 依据相对目录识别所属规范分区。返回 null 表示这是历史遗留目录，
 * 交由原有美化逻辑处理（保持向后兼容，不破坏既有 all 链接与进度）。
 */
export function categorizeRelativeDir(dirRel: string): LibraryCategoryInfo | null {
  if (!dirRel || dirRel === '.') {
    return { key: 'loose', label: '收件箱 · 待归类', note: '直接放在根目录的散落文件' };
  }
  const segs = dirRel.split('/').filter(Boolean);
  const top = segs[0];

  if (top === LIBRARY_DIRS.inbox) {
    return { key: 'inbox', label: '收件箱 · 待归类', note: '网页上传/临时文件' };
  }

  if (top === LIBRARY_DIRS.video) {
    const sub = segs[1];
    if (sub === 'series') {
      const seriesName = segs[2];
      return seriesName
        ? { key: `vseries-${slugify(seriesName)}`, label: seriesName, note: '剧集/课程系列' }
        : { key: 'vseries', label: '剧集与课程', note: '按系列归档' };
    }
    if (sub === 'single') {
      return { key: 'vsingle', label: '单集视频', note: '电影/单集/零散视频' };
    }
    return sub
      ? { key: `video-${slugify(sub)}`, label: `视频 · ${sub}`, note: '视频分区' }
      : { key: 'video', label: '视频', note: '视频分区' };
  }

  if (top === LIBRARY_DIRS.audio) {
    const sub = segs[1];
    return sub
      ? { key: `audio-${slugify(sub)}`, label: `音频 · ${sub}`, note: '音频听力' }
      : { key: 'audio', label: '音频听力', note: '听力磨耳朵/播客/MP3' };
  }

  if (top === LIBRARY_DIRS.doc) {
    const sub = segs[1] || '';
    const docInfo = DOC_LABELS[sub];
    if (docInfo) return docInfo;
    return sub
      ? { key: `doc-${slugify(sub)}`, label: `文档 · ${sub}`, note: '文档分区' }
      : { key: 'doc', label: '文档读物', note: '文档分区' };
  }

  if (top === LIBRARY_DIRS.importRoot) {
    const platform = segs[1] || '';
    const uploader = segs[2];
    const platformLabel =
      platform === 'bilibili' ? 'B站' : platform === 'youtube' ? 'YouTube' : platform || '网络抓取';
    return {
      key: uploader
        ? `import-${slugify(platform)}-${slugify(uploader)}`
        : `import-${slugify(platform) || 'misc'}`,
      label: uploader ? `${platformLabel} · ${uploader}` : `${platformLabel} 抓取`,
      note: '网络抓取自动入库',
    };
  }

  return null;
}

/** 判断某个绝对路径是否位于库根之内（防目录穿越） */
export function isInsideRoot(rootResolved: string, target: string): boolean {
  const root = path.resolve(rootResolved);
  const abs = path.resolve(target);
  return abs === root || abs.startsWith(root + path.sep);
}

/**
 * 把库根下「直接散落」的文件按类型归入规范目录。
 * onlyPreview=true 时只统计不移动。
 */
export function organizeLooseFiles(rootResolved: string, onlyPreview = true): {
  moved: Array<{ from: string; to: string }>;
  count: number;
} {
  const moved: Array<{ from: string; to: string }> = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootResolved, { withFileTypes: true });
  } catch {
    return { moved, count: 0 };
  }

  const resolvedExtKind = (ext: string): ResourceKind | null => {
    const e = ext.toLowerCase();
    if (['.mp4', '.mkv', '.webm', '.mov', '.m4v'].includes(e)) return 'video';
    if (['.mp3', '.m4a', '.wav', '.flac', '.ogg', '.aac'].includes(e)) return 'audio';
    if (e === '.pdf') return 'pdf';
    if (['.docx', '.pptx', '.xlsx'].includes(e)) return 'document';
    if (e === '.epub') return 'text';
    if (['.md', '.txt', '.csv', '.tsv'].includes(e)) return 'text';
    return null;
  };

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.startsWith('.')) continue;
    const ext = path.extname(entry.name);
    const kind = resolvedExtKind(ext);
    if (!kind) continue;
    const dirRel = libraryDirForKind(kind);
    const from = path.join(rootResolved, entry.name);
    let fileName = entry.name;
    const toDir = path.join(rootResolved, dirRel);
    let to = path.join(toDir, fileName);
    // 避免重名覆盖
    let seq = 1;
    while (fs.existsSync(to)) {
      const stem = path.basename(fileName, ext);
      to = path.join(toDir, `${stem} (${seq})${ext}`);
      seq += 1;
    }
    moved.push({ from, to });
    if (!onlyPreview) {
      fs.mkdirSync(toDir, { recursive: true });
      try {
        fs.renameSync(from, to);
      } catch {
        // 跨设备时退化为复制+删除
        try {
          fs.copyFileSync(from, to);
          fs.unlinkSync(from);
        } catch {
          moved.pop();
        }
      }
    }
  }

  return { moved, count: moved.length };
}
