import Link from 'next/link';
import { query } from '@/lib/db';
import { getSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';
import { TopNav } from '@/components/TopNav';
import { PatternsView, type IndexedPattern, type PatternRecord } from '@/components/PatternsView';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface IndexRow {
  id: string;
  canonical: string;
  zh: string | null;
  tag: string | null;
  kind: string;
  count: number;
  videos: number;
  example: {
    mediaId?: string;
    mediaTitle?: string;
    cueIndex?: number;
    startMs?: number;
    text?: string;
    trans?: string;
  } | null;
}

export default async function PatternsPage() {
  const user = await getSessionUser();
  if (!user.isAuthenticated) {
    // 不强制跳 Logto：门户用 iframe 嵌入时，Logto 的 X-Frame-Options 会把它变成灰白页。
    // 这里给一个就地登录入口，顶层浏览器与内嵌门户都能用（内嵌时由 SignInGuard 开新窗口）。
    return (
      <div className="min-h-screen bg-canvas text-ink">
        <TopNav user={user} />
        <main className="mx-auto w-full max-w-[1104px] px-3 pt-4 sm:px-6 sm:pt-6">
          <h1 className="text-[19px] font-medium leading-6 tracking-[-0.01em] sm:text-2xl sm:leading-7">
            句式本
          </h1>
          <section className="mt-3 rounded-panel border border-line bg-surface p-4 sm:p-5">
            <p className="text-[13px] font-medium leading-5 text-ink">登录后查看句式索引</p>
            <p className="mt-1 text-xs leading-5 text-ink-2">
              句式是从你的字幕里统计出来的，需要挂在账号下；登录后换设备也能看。
            </p>
            <a
              href="/api/auth/sign-in"
              className="mt-3 inline-flex h-10 items-center gap-2 rounded-control bg-accent px-4 text-[13px] font-medium text-white transition-colors hover:bg-accent/90"
            >
              登录
            </a>
          </section>
          <p className="mt-3 text-[11px] leading-5 text-ink-3">
            在门户内嵌页里登录会打开一个新窗口，完成后回到门户刷新即可。
            <Link href="/" className="ml-1 text-accent-ink hover:underline">
              先去媒体库
            </Link>
          </p>
        </main>
      </div>
    );
  }

  const [rows, saved, words, jobs, counts] = await Promise.all([
    query<IndexRow>(
      `SELECT id, canonical, zh, tag, kind, count, videos, examples->0 AS example
       FROM pattern_index ORDER BY count DESC, videos DESC LIMIT 800`
    ),
    query<{
      id: number;
      pattern: string;
      media_id: string | null;
      media_title: string | null;
      cue_index: number | null;
      cue_start_ms: number | null;
      cue_text: string | null;
      cue_trans: string | null;
      note: string | null;
      created_at: string;
    }>(
      `SELECT id, pattern, media_id, media_title, cue_index, cue_start_ms, cue_text, cue_trans, note, created_at
       FROM user_patterns WHERE user_id = $1 ORDER BY created_at DESC`,
      [user.userId]
    ),
    query<{ count: string }>('SELECT COUNT(*)::text AS count FROM user_words WHERE user_id = $1', [user.userId]),
    query<{
      status: string;
      progress: number;
      total: number;
      message: string | null;
      finished_at: string | null;
    }>(
      `SELECT status, progress, total, message, finished_at FROM pattern_index_jobs ORDER BY id DESC LIMIT 1`
    ),
    query<{ total: string }>('SELECT COUNT(*)::text AS total FROM pattern_index'),
  ]);

  const index: IndexedPattern[] = rows.map((r) => ({
    id: r.id,
    canonical: r.canonical,
    zh: r.zh,
    tag: r.tag,
    kind: r.kind === 'library' ? 'library' : 'syntax',
    count: r.count,
    videos: r.videos,
    example: r.example
      ? {
          mediaId: r.example.mediaId || '',
          mediaTitle: r.example.mediaTitle || '',
          cueIndex: r.example.cueIndex ?? 0,
          startMs: r.example.startMs ?? 0,
          text: r.example.text || '',
          trans: r.example.trans || '',
        }
      : null,
  }));

  const savedPatterns: PatternRecord[] = saved.map((r) => ({
    id: r.id,
    pattern: r.pattern,
    mediaId: r.media_id,
    mediaTitle: r.media_title,
    cueIndex: r.cue_index,
    cueStartMs: r.cue_start_ms,
    cueText: r.cue_text,
    cueTrans: r.cue_trans,
    note: r.note,
    createdAt: r.created_at,
  }));

  return (
    <div className="min-h-screen bg-canvas">
      <TopNav user={user} wordCount={Number(words[0]?.count || 0)} />
      <PatternsView
        initialIndex={index}
        initialSaved={savedPatterns}
        initialJob={jobs[0] ?? null}
        indexTotal={Number(counts[0]?.total || 0)}
        isAdmin={isAdminId(user.userId)}
      />
    </div>
  );
}
