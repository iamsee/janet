import { query } from '@/lib/db';
import { getMediaForViewer } from '@/lib/media';
import { isAdminId } from '@/lib/roles';
import { parseSubtitleContent, serializeToVtt, type SubtitleCue } from '@/lib/subtitle';
import { loadMediaSubtitles } from '@/lib/subtitles-loader';

export interface SubtitleListPayload {
  mediaId: string;
  source: 'custom' | 'disk' | 'none';
  filename: string | null;
  total: number;
  cues: SubtitleCue[];
  savedWords: string[];
}

export interface SubtitleUpsertInput {
  content?: string;
  format?: string;
  filename?: string;
  cues?: SubtitleCue[];
  sharedGlobal?: boolean;
}

export type SubtitleUpsertResult =
  | { ok: true; total: number; cues: SubtitleCue[]; filename: string }
  | { ok: false; status: number; error: string };

/** 播放页字幕：优先个人覆盖，其次全局覆盖，最后侧车文件；附带生词本里的词供高亮 */
export async function getMediaSubtitles(
  mediaId: string,
  viewer: { userId: string | null; admin: boolean }
): Promise<SubtitleListPayload | null> {
  const item = await getMediaForViewer(mediaId, viewer);
  if (!item) return null;

  const { cues, source, filename } = await loadMediaSubtitles(mediaId, viewer.userId);

  let savedWords: string[] = [];
  if (viewer.userId) {
    const rows = await query<{ word: string }>(
      'SELECT word FROM user_words WHERE user_id = $1',
      [viewer.userId]
    );
    savedWords = rows.map((r) => r.word);
  }

  return { mediaId, source, filename, total: cues.length, cues, savedWords };
}

/**
 * 写入个人字幕覆盖（sharedGlobal=true 时写全局版本，仅 owner/admin 允许）。
 * 传 cues 时先序列化成 VTT，保证格式统一。
 */
export async function upsertMediaSubtitles(
  mediaId: string,
  viewer: { userId: string; admin: boolean },
  item: { ownerId: string | null; filename: string },
  body: SubtitleUpsertInput
): Promise<SubtitleUpsertResult> {
  let format = (body.format || 'vtt').toLowerCase();
  let content = body.content || '';
  const filename = body.filename || `${item.filename.replace(/\.[^.]+$/, '')}.${format}`;

  if (Array.isArray(body.cues) && body.cues.length > 0) {
    content = serializeToVtt(body.cues);
    format = 'vtt';
  }

  if (!content.trim()) {
    return { ok: false, status: 400, error: 'Empty subtitle content' };
  }

  const parsed = parseSubtitleContent(content, format);
  if (parsed.length === 0) {
    return { ok: false, status: 400, error: '未能解析出有效字幕条目，请检查 SRT/VTT/SRTX 格式' };
  }

  // 个人覆盖只写自己那一行；「全局字幕」会替换所有观众看到的版本，必须 owner/admin
  if (body.sharedGlobal && item.ownerId !== viewer.userId && !isAdminId(viewer.userId)) {
    return { ok: false, status: 403, error: '只有资源所有者可以把字幕设为全局' };
  }
  const targetUserId = body.sharedGlobal ? '__global__' : viewer.userId;

  await query(
    `INSERT INTO custom_subtitles (user_id, media_id, filename, format, content, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (user_id, media_id) DO UPDATE SET
       filename = EXCLUDED.filename,
       format = EXCLUDED.format,
       content = EXCLUDED.content,
       updated_at = NOW()`,
    [targetUserId, mediaId, filename, format, content]
  );

  return { ok: true, total: parsed.length, cues: parsed, filename };
}
