export type ResourceKind = 'video' | 'audio' | 'pdf' | 'document' | 'text';

export interface ResourceSourceConfig {
  id: string;
  name: string;
  path: string;
  resolvedPath: string;
  exists: boolean;
  sourceType: 'local_dir' | 'upload';
  enabled: boolean;
  includeTypes: ResourceKind[];
  lastScannedAt: string | null;
  itemCount: number;
}

export interface DocumentSegment {
  index: number;
  page: number;
  text: string;
  secondaryText?: string;
  isMarked?: boolean;
  noteText?: string | null;
}

export interface DocumentExtractRecord {
  resourceId: string;
  format: string;
  title: string;
  pageCount: number;
  isScanned: boolean;
  isEncrypted: boolean;
  ocrEngine: string | null;
  fullText: string;
  segments: DocumentSegment[];
  status: 'pending' | 'extracting' | 'ready' | 'error';
  errorMsg: string | null;
  updatedAt: string;
}

export interface SessionUser {
  isAuthenticated: boolean;
  userId: string | null;
  username: string | null;
  name: string | null;
  email: string | null;
  avatar: string | null;
}

export interface PlayerPreferences {
  tabPause: boolean; // 点击单词自动暂停 (stvTabPause)
  wordAutoPlay: boolean; // 查词自动发音 (stvWordAutoPlay)
  accent: 'us' | 'uk'; // 默认发音口音
  subtitleMode: 'bilingual' | 'primary' | 'secondary' | 'hidden'; // 字幕显示切换
  primaryFontSize: number; // px
  secondaryFontSize: number; // px
  subtitlePosition: 'bottom' | 'middle' | 'top';
  showSubtitleIndex: boolean; // 显示字幕序号 (stvShowSubtitleIndex)
  autoCenter: boolean; // 自动居中当前句 (ivKeepCenter)
  singleLoopCount: number; // 逐句复读次数 (2, 3, 5, 0=无限)
  wordHoldRepeatSec: number; // 按住单词多少秒后开始重复（0=关闭，默认 3）
  sentencePauseSec: number; // 句间跟读停顿秒数
  highlightSavedWords: boolean; // 高亮生词本单词
  savedWordPop: boolean; // 播放到含生词的句子时，右上角飘出「词 + 释义」小卡
  wordGlossFirst: boolean; // 跟读按住复读时，首遍英文后读一次该词在本句中的中文意思
  glossVoice: string; // 中文释义音色（预生成音频的 voices[].id）
  glossSpeed: number; // 中文释义语速（播放倍率，1 = 原始）
  highlightExamTag: string; // 高亮考纲词
}

export const DEFAULT_PREFERENCES: PlayerPreferences = {
  tabPause: true,
  wordAutoPlay: true,
  accent: 'us',
  subtitleMode: 'bilingual',
  primaryFontSize: 20,
  secondaryFontSize: 15,
  subtitlePosition: 'bottom',
  showSubtitleIndex: true,
  autoCenter: true,
  singleLoopCount: 0,
  wordHoldRepeatSec: 3,
  sentencePauseSec: 0,
  highlightSavedWords: true,
  savedWordPop: true,
  wordGlossFirst: true,
  glossVoice: 'xiaoxiao',
  glossSpeed: 1,
  highlightExamTag: '',
};

export interface UserWordRecord {
  id: number;
  word: string;
  ukPhonetic: string | null;
  usPhonetic: string | null;
  explains: string[];
  examTypes: string[];
  mediaId: string | null;
  mediaTitle: string | null;
  cueIndex: number | null;
  cueStartMs: number | null;
  cueText: string | null;
  cueTrans: string | null;
  note: string | null;
  mastery: number;
  reviewCount: number;
  createdAt: string;
}

export interface LibraryResourceItem {
  id: string;
  kind: ResourceKind;
  title: string;
  series: string;
  seriesSlug: string;
  sourceId: string;
  sourceName: string;
  episodeNumber: number | null;
  filename: string;
  relativePath: string;
  ext: string;
  sizeBytes: number;
  durationSec: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number | null;
  height: number | null;
  hasSubtitle: boolean;
  subtitleFormat: string | null;
  visibility: 'private' | 'public';
  ownerName: string | null;
  ownerId: string | null;
  canEdit: boolean;
  rendition480: { status: string; progress: number } | null;
  subtitleRegen: { status: string; progress: number } | null;
  docStatus: 'ready' | 'pending' | 'extracting' | 'error' | null;
  pageCount: number | null;
  isScanned: boolean;
  ocrEngine: string | null;
  segmentCount: number | null;
  progress: {
    positionMs: number;
    durationMs: number;
    updatedAt: string;
  } | null;
  markCount: number;
  /** 字幕词汇统计：本片去重词头 + 其中属于牛津 3000/5000 的数量 */
  vocab: {
    uniqueWords: number;
    core3000: number;
    core5000: number;
    levels: Record<string, number>;
    /** token 级 CEFR 分布（算难度用） */
    tokenLevels?: Record<string, number> | null;
    /** 词汇口径 v2：内容词分布 / 内容词总数 / 非考纲实词 / 专名 / 语气词 */
    contentLevels?: Record<string, number> | null;
    contentTokens?: number;
    offLexical?: number;
    offProper?: number;
    offFiller?: number;
    offTypes?: number;
    statsVersion?: number;
    /** 学完这部片能提升多少总进度（按当前用户已覆盖集合算） */
    gain?: { new3000: number; gain3000: number; new5000: number; gain5000: number } | null;
  } | null;
}
