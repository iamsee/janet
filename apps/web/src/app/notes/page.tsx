import { NotesView, type NoteRecord } from '@/components/NotesView';
import { query } from '@/lib/db';
import { getSessionUser } from '@/lib/logto';
import { getMediaCatalog } from '@/lib/media';
import { isAdminId } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function NotesPage() {
  const user = await getSessionUser();
  const catalog = await getMediaCatalog(false, { userId: user.userId, admin: isAdminId(user.userId) });
  let notes: NoteRecord[] = [];
  let wordCount = 0;

  if (user.userId) {
    const [rows, wordRows] = await Promise.all([
      query<{
        id: number;
        media_id: string;
        cue_index: number;
        start_ms: number;
        end_ms: number;
        primary_text: string;
        secondary_text: string | null;
        is_marked: boolean;
        note_text: string | null;
        updated_at: string;
      }>(
        `SELECT id, media_id, cue_index, start_ms, end_ms, primary_text, secondary_text, is_marked, note_text, updated_at
         FROM subtitle_marks
         WHERE user_id = $1 AND (is_marked = TRUE OR (note_text IS NOT NULL AND note_text <> ''))
         ORDER BY updated_at DESC`,
        [user.userId]
      ),
      query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM user_words WHERE user_id = $1', [
        user.userId,
      ]),
    ]);

    const mediaMap = new Map(catalog.map((m) => [m.id, m]));
    wordCount = wordRows[0]?.cnt ?? 0;
    notes = rows.map((r) => {
      const m = mediaMap.get(r.media_id);
      return {
        id: r.id,
        mediaId: r.media_id,
        mediaKind: m?.kind || 'video',
        mediaTitle: m?.title || r.media_id,
        cueIndex: r.cue_index,
        startMs: r.start_ms,
        endMs: r.end_ms,
        primaryText: r.primary_text,
        secondaryText: r.secondary_text || '',
        isMarked: r.is_marked,
        noteText: r.note_text,
        updatedAt: String(r.updated_at),
      };
    });
  }

  return <NotesView user={user} wordCount={wordCount} initialNotes={notes} />;
}
