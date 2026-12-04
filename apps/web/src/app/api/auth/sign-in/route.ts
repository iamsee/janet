import LogtoClient from '@logto/next/server-actions';
import { NextResponse } from 'next/server';
import { getLogtoConfig } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  if ((process.env.AUTH_MODE || 'local').toLowerCase() === 'local') {
    return NextResponse.redirect(
      `${(process.env.LOGTO_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')}/`
    );
  }
  const config = getLogtoConfig();
  const client = new LogtoClient(config);
  const { url } = await client.handleSignIn({
    redirectUri: `${config.baseUrl}/api/auth/callback`,
  });
  return NextResponse.redirect(url);
}
