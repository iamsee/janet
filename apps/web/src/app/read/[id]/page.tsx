import { notFound } from 'next/navigation';
import { DocReaderView } from '@/components/DocReaderView';
import { query } from '@/lib/db';
import { getOrExtractDocument } from '@/lib/doc-extractor';
import { getSessionUser } from '@/lib/logto';
import { ensureLocalFilePath, getMediaForViewer } from '@/lib/media';
import { isAdminId } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function ReadDocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await getSessionUser();
  const item = await getMediaForViewer(id, { userId: user.userId, admin: isAdminId(user.userId) });
  if (!item) {
    notFound();
  }
  const localPath = await ensureLocalFilePath(item);
  if (!localPath) {
    notFound();
  }

  const doc = await getOrExtractDocument(item.id, localPath, item.title);
  let segments = doc.segments;
  let savedWords: string[] = [];

  if (user.userId) {
    const [marks, words] = await Promise.all([
      query<{ cue_index: number; is_marked: boolean; note_text: string | null }>(
        'SELECT cue_index, is_marked, note_text FROM subtitle_marks WHERE user_id = $1 AND media_id = $2',
        [user.userId, id]
      ),
      query<{ word: string }>('SELECT word FROM user_words WHERE user_id = $1', [user.userId]),
    ]);
    const markMap = new Map(marks.map((m) => [m.cue_index, m]));
    segments = segments.map((s) => {
      const m = markMap.get(s.index);
      if (!m) return s;
      return { ...s, isMarked: m.is_marked, noteText: m.note_text };
    });
    savedWords = words.map((w) => w.word);
  }

  return (
    <DocReaderView
      item={{
        id: item.id,
        kind: item.kind,
        title: item.title,
        series: item.series,
        filename: item.filename,
        ext: item.ext,
        sizeBytes: item.sizeBytes,
      }}
      initialDoc={{ ...doc, segments }}
      initialSavedWords={savedWords}
      user={user}
      canEdit={item.ownerId === user.userId || isAdminId(user.userId)}
    />
  );
}
