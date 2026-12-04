import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { requireAdmin } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 全库句式索引任务。
 * 索引本身由宿主机的 janet-pattern-index 服务批量跑（spaCy 依存句法），
 * 这里只负责「入队 + 读进度」，避免在 Next 里跑重活、也避免每开一个视频就现算。
 */

export async function GET() {
  const [jobs, stats] = await Promise.all([
    query<{
      id: number;
      status: string;
      progress: number;
      total: number;
      message: string | null;
      created_at: string;
      started_at: string | null;
      finished_at: string | null;
    }>(
      `SELECT id, status, progress, total, message, created_at, started_at, finished_at
       FROM pattern_index_jobs ORDER BY id DESC LIMIT 1`
    ),
    query<{ total: string; updated_at: string | null; videos: string }>(
      `SELECT COUNT(*)::text AS total, MAX(updated_at)::text AS updated_at, COALESCE(MAX(videos),0)::text AS videos
       FROM pattern_index`
    ),
  ]);

  const job = jobs[0] ?? null;
  const s = stats[0] ?? { total: '0', updated_at: null, videos: '0' };
  return NextResponse.json({
    job: job
      ? {
          id: job.id,
          status: job.status,
          progress: job.progress,
          total: job.total,
          message: job.message,
          createdAt: job.created_at,
          startedAt: job.started_at,
          finishedAt: job.finished_at,
        }
      : null,
    patternCount: Number(s.total || 0),
    indexedVideos: Number(s.videos || 0),
    updatedAt: s.updated_at,
  });
}

export async function POST(_request: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  // 清理僵尸任务：宿主索引服务重启/崩溃后可能留下 running 状态
  await query(
    `UPDATE pattern_index_jobs
     SET status = 'error', finished_at = NOW(), message = '索引服务超时未响应（超过 40 分钟）'
     WHERE status = 'running' AND COALESCE(started_at, created_at) < NOW() - INTERVAL '40 minutes'`
  );

  // 已有排队/运行中的任务就直接复用，避免连点产生多个全量任务
  const existing = await query<{ id: number; status: string }>(
    `SELECT id, status FROM pattern_index_jobs
     WHERE status IN ('queued', 'running') ORDER BY id LIMIT 1`
  );
  if (existing[0]) {
    return NextResponse.json({ ok: true, jobId: existing[0].id, status: existing[0].status, reused: true });
  }

  const rows = await query<{ id: number }>(
    `INSERT INTO pattern_index_jobs (status, message, created_by)
     VALUES ('queued', '等待索引服务接单', $1) RETURNING id`,
    [auth.user.userId]
  );
  return NextResponse.json({ ok: true, jobId: rows[0]?.id ?? null, status: 'queued' });
}

export async function DELETE() {
  // 句式索引是全站共享产物：取消正在跑的 job 属于系统操作，只有管理员可以
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  await query(`UPDATE pattern_index_jobs SET status = 'error', finished_at = NOW(), message = '管理员取消'
               WHERE status IN ('queued', 'running')`);
  return NextResponse.json({ ok: true });
}
