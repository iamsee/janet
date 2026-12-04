import { query } from '@/lib/db';

/**
 * 480p 播放缓存的共享状态（多用户同一条任务）。
 *
 * 设计要点：
 * - 公网播放只提供 480p：`stream` 路由不再回落原片，未就绪一律 409，
 *   由播放页自动排队 + 显示进度。
 * - 一条媒体只有一条 `media_renditions(media_id, '480p')` 行，进程内所有用户
 *   共享同一行、同一个 Duty item、同一份进度；靠 `INSERT ... ON CONFLICT DO NOTHING`
 *   与带状态/时间守卫的条件 UPDATE 抢锁，保证并发下只提交一次 Duty。
 */

export const RENDITION_KIND = '480p';

/** 还在跑（或刚排队）的状态：这些状态不该重复提交 Duty */
export const ACTIVE_STATUSES: readonly string[] = ['queued', 'dispatched', 'running'];

/** queued/dispatched 30 分钟没动静、running 120 分钟没动静 → 视为卡死 */
const STALE_QUEUE_MS = 30 * 60 * 1000;
const STALE_RUNNING_MS = 120 * 60 * 1000;

export interface RenditionRow {
  mediaId: string;
  status: string;
  progress: number;
  message: string | null;
  s3Key: string | null;
  dutyItemId: string | null;
  outKey: string | null;
  /** requested_by（新列）→ requester_id（旧列）回退 */
  requestedBy: string | null;
  requesterName: string | null;
  requestedAt: string | null;
  lastProgressAt: string | null;
  updatedAt: string | null;
  createdAt: string | null;
}

export interface RenditionView {
  status: string;
  progress: number;
  message: string | null;
  ready: boolean;
  dutyItemId: string | null;
  requestedBy: { id: string; name: string } | null;
  requestedAt: string | null;
  lastProgressAt: string | null;
  /** 按进度线性外推的剩余秒数；拿不到就不给（null） */
  etaHint: number | null;
}

const SELECT_ROW = `
  SELECT r.media_id,
         r.status,
         r.progress,
         r.message,
         r.s3_key,
         r.duty_item_id,
         r.out_key,
         COALESCE(r.requested_by, r.requester_id) AS requested_by,
         u.name AS requester_name,
         r.requested_at,
         r.last_progress_at,
         r.updated_at,
         r.created_at
    FROM media_renditions r
    LEFT JOIN app_users u ON u.user_id = COALESCE(r.requested_by, r.requester_id)
   WHERE r.media_id = $1 AND r.kind = '480p'
   LIMIT 1`;

function toIso(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function normalize(row: Record<string, unknown> | undefined): RenditionRow | null {
  if (!row) return null;
  return {
    mediaId: String(row.media_id ?? ''),
    status: String(row.status ?? 'queued'),
    progress: Number(row.progress ?? 0),
    message: (row.message as string | null) ?? null,
    s3Key: (row.s3_key as string | null) ?? null,
    dutyItemId: (row.duty_item_id as string | null) ?? null,
    outKey: (row.out_key as string | null) ?? null,
    requestedBy: (row.requested_by as string | null) ?? null,
    requesterName: (row.requester_name as string | null) ?? null,
    requestedAt: toIso(row.requested_at),
    lastProgressAt: toIso(row.last_progress_at),
    updatedAt: toIso(row.updated_at),
    createdAt: toIso(row.created_at),
  };
}

export async function getRenditionRow(mediaId: string): Promise<RenditionRow | null> {
  const rows = await query<Record<string, unknown>>(SELECT_ROW, [mediaId]);
  return normalize(rows[0]);
}

/** 源本身已经 ≤480p：不需要转码，直接播源 */
export function isSourceSmall(item: { width: number | null; height: number | null }): boolean {
  return Boolean((item.width && item.width <= 480) || (item.height && item.height <= 480));
}

/** 任务是不是卡死了（进程重启 / Duty item 丢失 / 适配器没回填） */
export function isStaleRendition(row: RenditionRow | null): boolean {
  if (!row || !ACTIVE_STATUSES.includes(row.status)) return false;
  const last = row.lastProgressAt || row.requestedAt || row.updatedAt || row.createdAt;
  if (!last) return false;
  const age = Date.now() - new Date(last).getTime();
  if (!Number.isFinite(age)) return false;
  return age > (row.status === 'running' ? STALE_RUNNING_MS : STALE_QUEUE_MS);
}

/** 按 progress 线性外推剩余秒数（拿不到就 null，不编造） */
export function renditionEta(row: RenditionRow | null): number | null {
  if (!row) return null;
  if (row.status === 'done') return null;
  if (!(row.progress > 0 && row.progress < 100)) return null;
  const startedAt = row.requestedAt || row.createdAt;
  if (!startedAt) return null;
  const elapsedSec = (Date.now() - new Date(startedAt).getTime()) / 1000;
  if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return null;
  const remain = (elapsedSec * (100 - row.progress)) / row.progress;
  if (!Number.isFinite(remain)) return null;
  return Math.min(7200, Math.max(3, Math.round(remain)));
}

export function renditionView(row: RenditionRow | null): RenditionView {
  const requesterId = row?.requestedBy ?? null;
  const requesterName = requesterId
    ? row?.requesterName || (requesterId === 'anonymous' ? '其他用户' : requesterId)
    : null;
  return {
    status: row?.status ?? 'none',
    progress: row?.progress ?? 0,
    message: row?.message ?? null,
    ready: Boolean(row && row.status === 'done' && row.s3Key),
    dutyItemId: row?.dutyItemId ?? null,
    requestedBy: requesterId && requesterName ? { id: requesterId, name: requesterName } : null,
    requestedAt: row?.requestedAt ?? null,
    lastProgressAt: row?.lastProgressAt ?? null,
    etaHint: renditionEta(row),
  };
}

export function renditionOutKey(mediaId: string): string {
  return `renditions/${mediaId}/480p.mp4`;
}

export type ClaimResult = {
  row: RenditionRow | null;
  /** true = 本次请求抢到了排队权，需要提交 Duty（同一请求内只提交一次） */
  claimed: boolean;
  reason: 'done' | 'active' | 'fresh' | 'retry';
};

/**
 * 抢「提交 Duty」的独占权。
 *
 * 三种入口：
 * 1. 无行 → `INSERT ... ON CONFLICT DO NOTHING RETURNING`：抢到才算新任务；
 *    抢不到说明并发请求刚建好行，读回按 active 返回（并发双击只产生 1 个 Duty item）。
 * 2. 已有行、active 且未陈旧 → 直接复用（绝不重复提交）。
 * 3. 已有行但卡死（超时）或上次失败（error）→ 带状态 + 时间守卫的条件 UPDATE 抢锁，
 *    只有一行被改成功，其余请求读回现有行。
 */
export async function claimRendition(
  mediaId: string,
  requester: { id: string; name: string }
): Promise<ClaimResult> {
  const existing = await getRenditionRow(mediaId);

  if (existing) {
    if (existing.status === 'done' && existing.s3Key) {
      return { row: existing, claimed: false, reason: 'done' };
    }
    const active = ACTIVE_STATUSES.includes(existing.status);
    if (active && !isStaleRendition(existing)) {
      return { row: existing, claimed: false, reason: 'active' };
    }
    // 卡死的 active 任务 vs 上次失败的 error：都用条件 UPDATE 抢锁，只允许一个请求继续
    const staleGuard = active
      ? `AND COALESCE(last_progress_at, requested_at, updated_at, created_at) < NOW() - INTERVAL '30 minutes'`
      : '';
    const note = active ? '转码超时，已重新排队' : '已重新排队';
    const locked = await query<{ media_id: string }>(
      `UPDATE media_renditions
          SET status = 'queued',
              progress = 0,
              message = $3,
              duty_item_id = NULL,
              requested_by = COALESCE(requested_by, $2),
              requested_at = NOW(),
              last_progress_at = NOW(),
              updated_at = NOW()
        WHERE media_id = $1
          AND kind = '480p'
          AND status = $4
          ${staleGuard}
      RETURNING media_id`,
      [mediaId, requester.id, note, existing.status]
    );
    if (locked.length === 0) {
      // 别人抢到了（或状态刚变），读回真实状态
      return { row: await getRenditionRow(mediaId), claimed: false, reason: 'active' };
    }
    return { row: await getRenditionRow(mediaId), claimed: true, reason: 'retry' };
  }

  const created = await query<{ media_id: string }>(
    `INSERT INTO media_renditions
       (media_id, kind, status, progress, message, source, out_key, requested_by, requested_at, last_progress_at)
     VALUES ($1, '480p', 'queued', 0, '已排队，等待转码', 'duty', $2, $3, NOW(), NOW())
     ON CONFLICT (media_id, kind) DO NOTHING
     RETURNING media_id`,
    [mediaId, renditionOutKey(mediaId), requester.id]
  );
  if (created.length === 0) {
    // 并发：别人刚插入，按 active 复用
    return { row: await getRenditionRow(mediaId), claimed: false, reason: 'active' };
  }
  return { row: await getRenditionRow(mediaId), claimed: true, reason: 'fresh' };
}

/** 抢到排队权之后，把任务提交结果写回投影行（只有抢锁者会调用，无并发） */
export async function markRenditionDispatched(
  mediaId: string,
  opts: { status: string; message: string; source: string; dutyItemId: string | null; dutyStory: string | null }
): Promise<void> {
  // inline 队列的合成 itemKey 形如 `inline-3`：它没有对应的 Duty 条目，
  // 落库时把 source 归回 local，任务列表才会从本地表里看到进度。
  const source =
    opts.source === 'duty' && opts.dutyItemId?.startsWith('inline-') ? 'local' : opts.source;

  await query(
    `UPDATE media_renditions
        SET status = $2,
            progress = 0,
            message = $3,
            source = $4,
            duty_item_id = $5,
            duty_story = $6,
            out_key = COALESCE(out_key, $7),
            requested_at = COALESCE(requested_at, NOW()),
            last_progress_at = NOW(),
            updated_at = NOW()
      WHERE media_id = $1 AND kind = '480p'`,
    [mediaId, opts.status, opts.message, source, opts.dutyItemId, opts.dutyStory, renditionOutKey(mediaId)]
  );
}

/**
 * 进程内转码进度回写（inline 队列专用）。
 * 只更新仍处于活跃状态的行，避免把用户重新排队的任务覆盖成旧结果。
 */
export async function markRenditionRunning(mediaId: string, message = '转码中'): Promise<void> {
  await query(
    `UPDATE media_renditions
        SET status = 'running',
            message = $2,
            last_progress_at = NOW(),
            updated_at = NOW()
      WHERE media_id = $1
        AND kind = '480p'
        AND status IN ('queued', 'dispatched', 'running')`,
    [mediaId, message]
  );
}

export async function markRenditionProgress(
  mediaId: string,
  progress: number,
  message?: string | null
): Promise<void> {
  const pct = Math.max(0, Math.min(99, Math.round(progress)));
  await query(
    `UPDATE media_renditions
        SET status = 'running',
            progress = $2,
            message = COALESCE($3, message),
            last_progress_at = NOW(),
            updated_at = NOW()
      WHERE media_id = $1
        AND kind = '480p'
        AND status IN ('queued', 'dispatched', 'running')`,
    [mediaId, pct, message ?? null]
  );
}

export async function markRenditionDone(
  mediaId: string,
  opts: { s3Key: string; sizeBytes: number; message?: string }
): Promise<void> {
  await query(
    `UPDATE media_renditions
        SET status = 'done',
            progress = 100,
            message = $3,
            s3_key = $2,
            out_key = $2,
            size_bytes = $4,
            last_progress_at = NOW(),
            updated_at = NOW()
      WHERE media_id = $1
        AND kind = '480p'
        AND status IN ('queued', 'dispatched', 'running')`,
    [mediaId, opts.s3Key, opts.message || '480p 已就绪', Math.max(0, Math.round(opts.sizeBytes))]
  );
}

export async function markRenditionError(mediaId: string, message: string): Promise<void> {
  await query(
    `UPDATE media_renditions
        SET status = 'error',
            message = $2,
            last_progress_at = NOW(),
            updated_at = NOW()
      WHERE media_id = $1
        AND kind = '480p'
        AND status IN ('queued', 'dispatched', 'running')`,
    [mediaId, message.slice(0, 500)]
  );
}
