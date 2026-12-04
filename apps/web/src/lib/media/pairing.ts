import crypto from 'node:crypto';
import { categorizeRelativeDir } from '../library';
import type { ResourceKind } from '../types';

/** 侧车字幕的扩展名，顺序即「同名文件」的优先级 */
export const SUBTITLE_EXTS = ['.srtx', '.vtt', '.srt', '.ass', '.ssa', '.lrc'];

/** 精确同名侧车候选：<stem><ext>，按 SUBTITLE_EXTS 顺序 */
export function exactSidecarCandidates(stem: string): Array<{ path: string; format: string }> {
  return SUBTITLE_EXTS.map((ext) => ({ path: `${stem}${ext}`, format: ext.slice(1) }));
}

/**
 * 历史批量下载产物：<stem>.<lang>.<ext>。
 * 过滤出以 `stemName.` 开头的字幕，并按「格式优先 vtt，其次 srt/srtx/ass/ssa；同格式优先 zh 轨」排序。
 */
export function rankLanguageSidecars(stemName: string, siblings: string[]): string[] {
  const candidates = siblings.filter(
    (name) =>
      name.startsWith(stemName + '.') &&
      name.length > stemName.length + 1 &&
      SUBTITLE_EXTS.some((ext) => name.toLowerCase().endsWith(ext))
  );

  const rank = (name: string): number => {
    const lower = name.toLowerCase();
    const extRank = lower.endsWith('.vtt')
      ? 0
      : lower.endsWith('.srt')
        ? 1
        : lower.endsWith('.srtx')
          ? 2
          : lower.endsWith('.ass')
            ? 3
            : lower.endsWith('.ssa')
              ? 4
              : 5;
    const zhRank = /\.(ai-zh|zh|zh-cn|zh-hans|zh-hant)/i.test(lower) ? 0 : 1;
    const enRank = /\.(en|ai-en)/i.test(lower) ? 0 : 1;
    return extRank * 10 + Math.min(zhRank, enRank);
  };

  return [...candidates].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** 从 `<stem>.<lang>.<ext>` 里取字幕格式；取不到时回退 vtt */
export function sidecarFormatFromName(filename: string): string {
  const match = filename.match(/\.([a-z0-9-]+)\.(vtt|srt|srtx|ass|ssa|lrc)$/i);
  return match ? match[2].toLowerCase() : 'vtt';
}

/** 稳定的资源 id：标题 slug + 路径哈希（default-download 保持历史 id 不变） */
export function makeMediaId(relativePath: string, sourceId = 'default-download'): string {
  const withoutExt = relativePath.replace(/\.[^.]+$/, '');
  const clean = withoutExt
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  // Keep exact historical IDs for default-download so existing links/progress/marks remain intact
  const hashInput = sourceId === 'default-download' ? relativePath : `${sourceId}:${relativePath}`;
  const hash = crypto.createHash('sha1').update(hashInput).digest('hex').slice(0, 6);
  return `${clean || 'item'}-${hash}`;
}

/** 已知的编号文件 → 标题映射（历史命名，保持既有展示不变） */
const EPISODE_LABELS: Record<string, string> = {
  ellison: '01 · Larry Ellison: Win at All Costs',
  schwarzman: '02 · Stephen Schwarzman: Blackstone & Private Markets',
  kalshi: '03 · Kalshi: Prediction Markets',
  feifei: '04 · Fei-Fei Li: Spatial Intelligence & AI',
  anthropic: '05 · Dario Amodei (Anthropic): Exponential AI',
  hassabis: '06 · Demis Hassabis: Google DeepMind Conversation',
};

/** 从文件名解析标题与集号（S01E03 / 03_xxx） */
export function parseEpisodeInfo(
  filename: string,
  kind: ResourceKind
): { title: string; episodeNumber: number | null } {
  const base = filename.replace(/\.[^.]+$/, '');
  if (kind === 'video' || kind === 'audio') {
    const sMatch = base.match(/S\d+E(\d+)\s*(.*)/i);
    if (sMatch) {
      const epNum = Number(sMatch[1]);
      const epTitle = (sMatch[2] || '').trim();
      return {
        title: epTitle ? `E${String(epNum).padStart(2, '0')} · ${epTitle}` : base,
        episodeNumber: epNum,
      };
    }
    const numMatch = base.match(/^(\d+)[_-](.+)$/);
    if (numMatch) {
      const num = Number(numMatch[1]);
      const suffix = numMatch[2].toLowerCase();
      return {
        title: EPISODE_LABELS[suffix] || `${String(num).padStart(2, '0')} · ${numMatch[2]}`,
        episodeNumber: num,
      };
    }
  }
  return { title: base, episodeNumber: null };
}

function beautifySeriesName(
  dirName: string,
  kind: ResourceKind
): { series: string; seriesSlug: string } {
  if (!dirName || dirName === '.') {
    if (kind === 'pdf' || kind === 'document' || kind === 'text') {
      return { series: 'PDF 读物', seriesSlug: 'doc-pdf' };
    }
    return { series: '单集视频', seriesSlug: 'vsingle' };
  }
  if (dirName.toLowerCase().startsWith('modern family')) {
    return { series: 'Modern Family · Season 1', seriesSlug: 'modern-family-s01' };
  }
  if (dirName === 'EN Resources') {
    return { series: 'EN Resources · 商业与科技访谈精读', seriesSlug: 'en-resources' };
  }
  return {
    series: dirName,
    seriesSlug:
      dirName
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
        .replace(/^-|-$/g, '') || 'series',
  };
}

/** 依据相对目录推导所属系列：优先套用规范分区，其次回退到历史目录美化 */
export function deriveSeries(
  dirRel: string,
  kind: ResourceKind
): { series: string; seriesSlug: string } {
  const category = categorizeRelativeDir(dirRel);
  if (category) return { series: category.label, seriesSlug: category.key };
  const topDir = dirRel === '.' ? '.' : dirRel.split('/')[0];
  return beautifySeriesName(topDir, kind);
}
