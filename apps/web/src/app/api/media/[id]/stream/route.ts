import { NextRequest, NextResponse } from 'next/server';

import { respondWithMediaStream } from '@/server/services/media-stream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 视频流：业务策略见 services/media-stream */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return respondWithMediaStream(id, request);
}
