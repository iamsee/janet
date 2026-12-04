import { NextResponse } from 'next/server';
import { downloadManager, type DownloadTask } from '@/lib/downloader';
import { requireAdmin } from '@/lib/roles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      // Send initial snapshot of all tasks
      const initialTasks = downloadManager.getTasks();
      controller.enqueue(
        encoder.encode(`event: init\ndata: ${JSON.stringify(initialTasks)}\n\n`)
      );

      // Subscribe to live task updates
      const unsubscribe = downloadManager.subscribe((task: DownloadTask) => {
        try {
          controller.enqueue(
            encoder.encode(`event: task\ndata: ${JSON.stringify(task)}\n\n`)
          );
        } catch {
          unsubscribe();
        }
      });

      // Heartbeat every 15s to keep connection alive
      const timer = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': heartbeat\n\n'));
        } catch {
          clearInterval(timer);
          unsubscribe();
        }
      }, 15000);

      // Clean up when stream is cancelled
      return () => {
        clearInterval(timer);
        unsubscribe();
      };
    },
  });

  return new NextResponse(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
