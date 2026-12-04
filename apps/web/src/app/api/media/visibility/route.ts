import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { requireSessionUser } from '@/lib/logto';
import { isAdminId } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 批量可见性上限：一次最多 500 条，避免单请求锁表过久 */
const MAX_IDS = 500;

type Visibility = 'public' | 'private';

interface BatchBody {
  ids?: unknown;
  visibility?: unknown;
}

/**
 * 批量公开 / 取消公开。
 * - 登录必需；普通用户只能改自己 owner_id 的行，管理员可改任意行；
 * - 无权限或不存在的 id 计入 skipped，不整体失败（部分成功语义）；
 * - 单条 SQL 完成，参数化，ids 去重后最多 500 条。
 */
export async function PATCH(request: NextRequest) {
  const auth = await requireSessionUser();
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => null)) as BatchBody | null;
  const visibility: Visibility | null =
    body?.visibility === 'public' ? 'public' : body?.visibility === 'private' ? 'private' : null;
  if (!visibility) {
    return NextResponse.json({ error: "visibility must be 'public' or 'private'" }, { status: 400 });
  }
  if (!Array.isArray(body?.ids)) {
    return NextResponse.json({ error: 'ids must be an array of strings' }, { status: 400 });
  }

  const ids = Array.from(
    new Set(
      body.ids
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.trim())
        .filter(Boolean)
    )
  );
  if (ids.length === 0) {
    return NextResponse.json({ error: 'ids is empty' }, { status: 400 });
  }
  if (ids.length > MAX_IDS) {
    return NextResponse.json({ error: `too many ids (max ${MAX_IDS})` }, { status: 400 });
  }

  const admin = isAdminId(auth.user.userId);
  const rows = await query<{ id: string }>(
    `UPDATE media_assets
        SET visibility = $4,
            published_at = CASE WHEN $4 = 'public' THEN NOW() ELSE NULL END
      WHERE id = ANY($1::text[])
        AND (owner_id = $2 OR $3::boolean)
      RETURNING id`,
    [ids, auth.user.userId, admin, visibility]
  );

  const updatedIds = new Set(rows.map((r) => r.id));
  return NextResponse.json({
    ok: true,
    updated: rows.length,
    skipped: ids.length - rows.length,
    skippedIds: ids.filter((id) => !updatedIds.has(id)),
    visibility,
  });
}
