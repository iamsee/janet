import { NextRequest, NextResponse } from 'next/server';
import { downloadManager } from '@/lib/downloader';
import { requireAdmin } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  // 下载队列里含 URL / 文件名 / 目标目录，属于个人数据：只给管理员（=面板唯一使用者）看
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const tasks = downloadManager.getTasks();
  return NextResponse.json({ tasks });
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  try {
    const body = (await request.json()) as {
      url?: string;
      targetDir?: string;
      extractAudio?: boolean;
      subtitles?: boolean;
      translateSubtitles?: boolean;
      asrFallback?: boolean;
    };

    if (!body.url || !body.url.trim()) {
      return NextResponse.json({ error: '请输入有效的音视频链接' }, { status: 400 });
    }

    const task = await downloadManager.enqueue({
      url: body.url.trim(),
      targetDir: body.targetDir,
      ownerId: auth.user.userId,
      extractAudio: Boolean(body.extractAudio),
      subtitles: body.subtitles !== false,
      translateSubtitles: body.translateSubtitles !== false,
      asrFallback: body.asrFallback !== false,
    });

    return NextResponse.json({ ok: true, task });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '创建下载任务失败' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const id = request.nextUrl.searchParams.get('id') || '';
  if (!id) {
    return NextResponse.json({ error: 'id is required' }, { status: 400 });
  }

  const cancelled = downloadManager.cancel(id);
  return NextResponse.json({ ok: true, cancelled });
}
