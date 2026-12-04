import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { getMediaById } from '@/lib/media';
import { requireSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';
import { submitDutyItem } from '@/lib/duty';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type JobRow = {
  id: number;
  status: string;
  progress: number;
  message: string | null;
  error: string | null;
  new_key: string | null;
  created_at: string;
  duty_item_id: string | null;
};

async function loadJob(mediaId: string) {
  const rows = await query<JobRow>(
    `SELECT id, status, progress, message, error, new_key, created_at, duty_item_id
       FROM subtitle_regen_jobs WHERE media_id = $1 ORDER BY id DESC LIMIT 1`,
    [mediaId]
  );
  return rows[0] || null;
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  const item = await getMediaById(id);
  if (!item) return NextResponse.json({ error: 'media not found' }, { status: 404 });
  if (item.ownerId !== auth.user.userId && !isAdminId(auth.user.userId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const job = await loadJob(id);
  if (!job) return NextResponse.json({ status: 'none', progress: 0, message: null });
  return NextResponse.json({
    id: job.id,
    status: job.status,
    progress: job.progress,
    message: job.message,
    error: job.error,
    newKey: job.new_key,
    dutyItemId: job.duty_item_id,
  });
}

function slugify(title: string, fallback: string): string {
  const slug = title
    .replace(/[^0-9a-zA-Z\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || fallback;
}

/**
 * 全量重生成双语字幕（Qwen3-ASR + LLM 翻译，带术语表）。
 * 一律提交到 Duty（kind=subtitle.regen）并带 requester + client=janet；
 * 本地 subtitle_regen_jobs 只作为投影（status='dispatched'），由宿主适配器回填 new_key。
 */
export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  const item = await getMediaById(id);
  if (!item) return NextResponse.json({ error: 'media not found' }, { status: 404 });
  if (item.kind !== 'video') {
    return NextResponse.json({ error: '只有视频可以重新生成字幕' }, { status: 400 });
  }
  if (!item.s3Key) {
    return NextResponse.json(
      { error: '该媒体缺少 S3 对象键，无法提交 Duty 字幕重生成；请先重新上传到媒体库' },
      { status: 400 }
    );
  }
  if (item.ownerId !== auth.user.userId && !isAdminId(auth.user.userId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const active = await query<{ id: number; status: string; progress: number }>(
    "SELECT id, status, progress FROM subtitle_regen_jobs WHERE media_id = $1 AND status IN ('queued','running','dispatched') ORDER BY id DESC LIMIT 1",
    [id]
  );
  if (active[0]) {
    return NextResponse.json(
      {
        ok: true,
        id: active[0].id,
        status: active[0].status,
        progress: active[0].progress,
        existing: true,
      },
      { status: 409 }
    );
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const hhmm = new Date().toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Shanghai',
  });
  const outKey = `subtitles/${id}/${slugify(item.title, id)}-bilingual-${stamp}.vtt`;
  // story 同时是宿主适配器回填时的匹配键：必须有时间后缀，保证重试时唯一
  const story = `重生成字幕 · ${item.title} · ${hhmm}`;
  const requester = { id: auth.user.userId, name: auth.user.name || auth.user.username };

  let dutyItemId: string | null = null;
  let dutyError: string | null = null;
  try {
    const res = await submitDutyItem({
      kind: 'subtitle.regen',
      title: story,
      payload: {
        s3Key: item.s3Key,
        mediaId: id,
        title: item.title,
        series: item.series || '',
        outKey,
      },
      requester,
      client: 'janet',
      idemKey: `janet-regen-${id}-${stamp}`,
    });
    dutyItemId = res.itemKey;
  } catch (err) {
    dutyError = err instanceof Error ? err.message : String(err);
    console.error('[subtitle.regen] Duty 提交失败，退回本地队列:', dutyError.slice(0, 200));
  }

  const status = dutyItemId ? 'dispatched' : 'queued';
  const message = dutyItemId
    ? '已提交 Duty 字幕重生成'
    : `Duty 提交失败，已退回本地队列：${(dutyError || '未知错误').slice(0, 160)}`;

  const rows = await query<{ id: number }>(
    `INSERT INTO subtitle_regen_jobs
       (media_id, status, progress, message, source, duty_item_id, duty_story, requester_id, new_key)
     VALUES ($1, $2, 0, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [id, status, message, dutyItemId ? 'duty' : 'local', dutyItemId, story, auth.user.userId, outKey]
  );

  return NextResponse.json({
    ok: true,
    id: rows[0].id,
    source: dutyItemId ? 'duty' : 'local',
    status,
    progress: 0,
    dutyItemId,
    note: dutyItemId ? null : message,
  });
}
