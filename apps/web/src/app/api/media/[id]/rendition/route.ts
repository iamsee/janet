import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';
import { submitDutyItem } from '@/lib/duty';
import {
  claimRendition,
  getRenditionRow,
  isSourceSmall,
  markRenditionDispatched,
  renditionOutKey,
  renditionView,
} from '@/lib/rendition';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' };

/**
 * 当前视频的 480p 播放缓存状态。
 *
 * 返回值供播放页显示「正在准备 480p 画质 · 42%」以及「谁发起的」：
 * status / progress / requestedBy / requestedAt / lastProgressAt / etaHint。
 */
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  try {
    const row = await getRenditionRow(id);
    return NextResponse.json(renditionView(row), { headers: NO_STORE });
  } catch (err) {
    console.error('[rendition] 读取状态失败', err instanceof Error ? err.message : err);
    return NextResponse.json({ status: 'none', progress: 0, ready: false }, { headers: NO_STORE });
  }
}

/**
 * 排队 480p 转码（播放页自动调用 / 资源列表按钮）。
 *
 * 幂等 + 多人共享：
 * - 已 done → 直接返回 done（reused）
 * - 已 active 且未陈旧 → 返回现有状态与发起人，**不重复提交 Duty**
 * - 卡死（queued/dispatched 30min、running 120min 无进度）→ 标记超时后重新排队一次
 * - 无记录 → `INSERT ... ON CONFLICT DO NOTHING` 抢锁，只有抢到的请求提交 Duty
 * 并发双击 / 两个用户同时点，只会产生 1 个 Duty item；`requested_by` 只写先到者。
 */
export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await getSessionUser();
  const { id } = await context.params;
  const { getMediaById } = await import('@/lib/media');
  const item = await getMediaById(id);
  if (!item) return NextResponse.json({ error: 'media not found' }, { status: 404, headers: NO_STORE });
  if (item.kind !== 'video' || !item.s3Key) {
    return NextResponse.json({ error: '只有视频可以转 480p' }, { status: 400, headers: NO_STORE });
  }
  const admin = isAdminId(auth.userId);
  const isOwner = Boolean(item.ownerId) && item.ownerId === auth.userId;
  const canManage = isOwner || admin;
  if (!canManage) {
    // 别人的视频：只允许"看"——播放缓存可以为看服务，但任务必须记在资源所有者名下，
    // 不能变成访客自己的 Duty 任务（以前就是这里把任务记到了访客/匿名，所有者看不到记录）。
    const { getMediaForViewer } = await import('@/lib/media');
    const visible = await getMediaForViewer(id, { userId: auth.userId, admin });
    if (!visible) return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: NO_STORE });
  }

  // 源本身 ≤480p：不需要转码
  if (isSourceSmall({ width: item.width ?? null, height: item.height ?? null })) {
    return NextResponse.json(
      { ok: true, status: 'done', progress: 100, ready: true, reused: true, source: 'source' },
      { headers: NO_STORE }
    );
  }

  /** 谁按下的播放：只用于页面显示「由谁发起」，不代表任务归属 */
  const actor = {
    id: auth.userId || 'anonymous',
    name: auth.name || auth.username || '访客',
  };
  /** 任务归属：自己的资源归自己；别人的公开资源归资源所有者（所有者能在个人中心看到） */
  const dutyRequester = canManage
    ? actor
    : item.ownerId
      ? { id: item.ownerId, name: item.ownerName || '资源所有者' }
      : actor;

  const claim = await claimRendition(id, actor);
  if (!claim.claimed) {
    const view = renditionView(claim.row);
    return NextResponse.json(
      {
        ok: true,
        ...view,
        reused: true,
        source: claim.reason === 'done' ? 'cache' : 'shared',
      },
      { headers: NO_STORE }
    );
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const hhmm = new Date().toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Shanghai',
  });
  const outKey = renditionOutKey(id);
  // story 同时是宿主适配器回填时的匹配键：必须有时间后缀，保证重试时唯一
  const story = `转码 480p · ${item.title} · ${hhmm}${canManage ? '' : ' · 访客播放触发'}`;

  let dutyItemId: string | null = null;
  let dutyError: string | null = null;
  try {
    const res = await submitDutyItem({
      kind: 'media.transcode',
      title: story,
      payload: {
        s3Key: item.s3Key,
        outKey,
        height: 480,
        mediaId: id,
        title: item.title,
        mode: '480p',
      },
      requester: { id: dutyRequester.id, name: dutyRequester.name },
      client: 'janet',
      idemKey: `janet-480p-${id}-${stamp}`,
    });
    dutyItemId = res.itemKey;
  } catch (err) {
    dutyError = err instanceof Error ? err.message : String(err);
    console.error('[rendition] Duty 提交失败:', dutyError.slice(0, 200));
  }

  const status = dutyItemId ? 'dispatched' : 'error';
  const message = dutyItemId
    ? '已提交 Duty 转码，等待开始'
    : `转码排队失败：${(dutyError || '未知错误').slice(0, 160)}`;

  await markRenditionDispatched(id, {
    status,
    message,
    source: dutyItemId ? 'duty' : 'local',
    dutyItemId,
    dutyStory: dutyItemId ? story : null,
  });

  const row = await getRenditionRow(id);
  return NextResponse.json(
    {
      ok: true,
      ...renditionView(row),
      reused: false,
      source: dutyItemId ? 'duty' : 'local',
      note: dutyItemId ? null : message,
    },
    { headers: NO_STORE }
  );
}
