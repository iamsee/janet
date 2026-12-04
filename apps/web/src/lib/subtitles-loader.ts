import fs from 'node:fs';
import { query } from './db';
import { getMediaById } from './media';
import { parseSubtitleContent, type SubtitleCue } from './subtitle';
import { s3GetText } from './s3';

export async function loadMediaSubtitles(
  mediaId: string,
  userId: string | null
): Promise<{
  cues: SubtitleCue[];
  source: 'custom' | 'disk' | 'none';
  filename: string | null;
}> {
  const item = await getMediaById(mediaId);
  if (!item) {
    return { cues: [], source: 'none', filename: null };
  }

  let cues: SubtitleCue[] = [];
  let source: 'custom' | 'disk' | 'none' = 'none';
  let filename: string | null = item.subtitleFilename;

  const customRows = userId
    ? await query<{ filename: string; format: string; content: string; user_id: string }>(
        "SELECT filename, format, content, user_id FROM custom_subtitles WHERE media_id = $1 AND user_id IN ($2, '__global__') ORDER BY CASE WHEN user_id = $2 THEN 0 ELSE 1 END LIMIT 1",
        [mediaId, userId]
      )
    : await query<{ filename: string; format: string; content: string; user_id: string }>(
        "SELECT filename, format, content, user_id FROM custom_subtitles WHERE media_id = $1 AND user_id = '__global__' LIMIT 1",
        [mediaId]
      );

  if (customRows[0]) {
    cues = parseSubtitleContent(customRows[0].content, customRows[0].format);
    source = 'custom';
    filename = customRows[0].filename;
  } else if (item.subtitlePath && fs.existsSync(item.subtitlePath)) {
    // 本地媒体库：侧车字幕就在磁盘上，直接读。
    // 注意 subtitleS3Key 在这里只是 `system/...` 占位 key，对本地库去 S3 取一定落空。
    const raw = fs.readFileSync(item.subtitlePath, 'utf8');
    cues = parseSubtitleContent(raw, item.subtitleFormat || undefined);
    source = 'disk';
    filename = item.subtitleFilename || filename;
  } else if (item.subtitleS3Key) {
    const raw = await s3GetText(item.subtitleS3Key);
    if (raw) {
      cues = parseSubtitleContent(raw, item.subtitleFormat || undefined);
      source = 'disk';
    }
  }

  if (userId && cues.length > 0) {
    const marks = await query<{ cue_index: number; is_marked: boolean; note_text: string | null }>(
      'SELECT cue_index, is_marked, note_text FROM subtitle_marks WHERE user_id = $1 AND media_id = $2',
      [userId, mediaId]
    );
    const markMap = new Map(marks.map((m) => [m.cue_index, m]));
    cues = cues.map((cue) => {
      const m = markMap.get(cue.index);
      if (!m) return cue;
      return {
        ...cue,
        isMarked: m.is_marked,
        noteText: m.note_text,
      };
    });
  }

  return { cues, source, filename };
}
