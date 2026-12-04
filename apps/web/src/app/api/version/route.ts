import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 构建版本：用于排查"手机上是旧 JS 缓存"这类问题 */
export async function GET() {
  let buildId = 'dev';
  try {
    buildId = fs.readFileSync(path.join(process.cwd(), '.next', 'BUILD_ID'), 'utf8').trim();
  } catch {
    // ignore
  }
  return NextResponse.json(
    { buildId, short: buildId.slice(-6) },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}
