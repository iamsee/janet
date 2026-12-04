import { notFound, redirect } from 'next/navigation';
import { DEFAULT_PREFERENCES, type PlayerPreferences } from '@/lib/types';
import { loadMediaSubtitles } from '@/lib/subtitles-loader';
import { JanetPlayer } from '@/components/JanetPlayer';
import { query } from '@/lib/db';
import { getSessionUser } from '@/lib/logto';
import { computeGains } from '@/lib/media-gain';
import { getEpisodesBySeries, getMediaForViewer } from '@/lib/media';
import { isAdminId } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function WatchPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cue?: string; t?: string; q?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const initialQuality: 'original' | '480p' | null =
    sp.q === 'original' || sp.q === '480p' ? sp.q : null;
  const user = await getSessionUser();
  const viewer = { userId: user.userId, admin: isAdminId(user.userId) };
  const item = await getMediaForViewer(id, viewer);

  if (!item) {
    notFound();
  }
  if (item.kind === 'pdf' || item.kind === 'document' || item.kind === 'text') {
    redirect(`/read/${item.id}`);
  }

  // 只取本系列剧集，避免为选集拉全库 500+ 条目进 RSC payload
  // 同时把 480p 转码状态带进首屏：首帧未就绪时直接显示「正在转码 N%」，不等客户端轮询
  const [seriesItems, subData, renditionRows] = await Promise.all([
    getEpisodesBySeries(item.seriesSlug, viewer),
    loadMediaSubtitles(id, user.userId),
    query<{ status: string; progress: number }>(
      "SELECT status, progress FROM media_renditions WHERE media_id = $1 AND kind = '480p' LIMIT 1",
      [id]
    ),
  ]);
  const initialRendition = renditionRows[0]
    ? { status: renditionRows[0].status, progress: renditionRows[0].progress, ready: renditionRows[0].status === 'done' }
    : null;

  let savedWords: string[] = [];
  let positionMs = 0;
  let playbackRate = 1.0;
  let subtitleOffsetMs = 0;
  let preferences: PlayerPreferences = DEFAULT_PREFERENCES;

  if (user.userId) {
    const [wordRows, progRows, prefRows] = await Promise.all([
      query<{ word: string }>('SELECT word FROM user_words WHERE user_id = $1', [user.userId]),
      query<{
        position_ms: number;
        playback_rate: number;
        subtitle_offset_ms: number;
      }>(
        'SELECT position_ms, playback_rate, subtitle_offset_ms FROM watch_progress WHERE user_id = $1 AND media_id = $2',
        [user.userId, id]
      ),
      query<{ preferences: Partial<PlayerPreferences> }>(
        'SELECT preferences FROM user_preferences WHERE user_id = $1',
        [user.userId]
      ),
    ]);
    savedWords = wordRows.map((r) => r.word);
    if (progRows[0]) {
      positionMs = progRows[0].position_ms;
      // 倍速不跨会话恢复：进入任何视频都从 1x 开始（避免"莫名 1.25 倍速"）
      playbackRate = 1.0;
      subtitleOffsetMs = progRows[0].subtitle_offset_ms || 0;
    }
    if (prefRows[0]?.preferences) {
      preferences = { ...DEFAULT_PREFERENCES, ...prefRows[0].preferences };
    }
  }

  if (sp.t && !Number.isNaN(Number(sp.t))) {
    positionMs = Number(sp.t);
  }
  const initialCueIndex = sp.cue !== undefined && !Number.isNaN(Number(sp.cue)) ? Number(sp.cue) : null;

  // 学完这部片能涨多少总进度（服务端算一次，避免在 JSX 里 await）
  const gain = user.userId && item.vocab
    ? (await computeGains(user.userId, [item.id])).get(item.id) ?? null
    : null;

  const episodes = seriesItems.map((m) => ({
      id: m.id,
      title: m.title,
      episodeNumber: m.episodeNumber,
      durationSec: m.durationSec,
      hasSubtitle: Boolean(m.subtitlePath),
    }));

  return (
    <JanetPlayer
      media={{
        id: item.id,
        title: item.title,
        series: item.series,
        seriesSlug: item.seriesSlug,
        episodeNumber: item.episodeNumber,
        filename: item.filename,
        ext: item.ext,
        durationSec: item.durationSec,
        videoCodec: item.videoCodec,
        audioCodec: item.audioCodec,
        width: item.width,
        height: item.height,
        sizeBytes: item.sizeBytes,
        hasSubtitle: subData.cues.length > 0 || Boolean(item.subtitlePath),
        subtitleFilename: subData.filename,
        vocab: item.vocab
          ? {
              uniqueWords: item.vocab.uniqueWords,
              core3000: item.vocab.core3000,
              core5000: item.vocab.core5000,
              levels: item.vocab.levels,
              tokenLevels: item.vocab.tokenLevels ?? null,
              contentLevels: item.vocab.contentLevels ?? null,
              contentTokens: item.vocab.contentTokens ?? 0,
              offLexical: item.vocab.offLexical ?? 0,
              offProper: item.vocab.offProper ?? 0,
              offFiller: item.vocab.offFiller ?? 0,
              offTypes: item.vocab.offTypes ?? 0,
              statsVersion: item.vocab.statsVersion ?? 0,
              gain,
            }
          : null,
      }}
      episodes={episodes}
      initialCues={subData.cues}
      initialSavedWords={savedWords}
      initialPositionMs={positionMs}
      initialPlaybackRate={playbackRate}
      initialSubtitleOffsetMs={subtitleOffsetMs}
      initialPreferences={preferences}
      initialCueIndex={initialCueIndex}
      initialRendition={initialRendition}
      initialQuality={initialQuality}
      initialPositionFromUrl={Boolean(sp.t && !Number.isNaN(Number(sp.t)))}
      canEdit={item.ownerId === user.userId || isAdminId(user.userId)}
      user={user}
    />
  );
}
