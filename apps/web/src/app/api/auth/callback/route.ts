import LogtoClient from '@logto/next/server-actions';
import { NextRequest, NextResponse } from 'next/server';
import { getLogtoConfig } from '@/lib/logto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const config = getLogtoConfig();
  const client = new LogtoClient(config);
  try {
    const callbackUrl = `${config.baseUrl}/api/auth/callback?${request.nextUrl.searchParams.toString()}`;
    const postRedirectUri = await client.handleSignInCallback(callbackUrl);
    return NextResponse.redirect(postRedirectUri || config.baseUrl);
  } catch (error) {
    console.error('[auth/callback] error:', error);
    return NextResponse.redirect(`${config.baseUrl}/?authError=callback_failed`);
  }
}
