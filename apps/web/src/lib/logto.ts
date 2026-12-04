import { UserScope, type LogtoNextConfig } from '@logto/next';
import { getLogtoContext } from '@logto/next/server-actions';
import { NextResponse } from 'next/server';

export function getLogtoConfig(): LogtoNextConfig {
  const baseUrl = (process.env.LOGTO_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
  return {
    endpoint: (process.env.LOGTO_ENDPOINT || '').replace(/\/+$/, ''),
    appId: process.env.LOGTO_APP_ID || '',
    appSecret: process.env.LOGTO_APP_SECRET || '',
    baseUrl,
    cookieSecret: process.env.LOGTO_COOKIE_SECRET || '',
    cookieSecure: process.env.LOGTO_COOKIE_SECURE
      ? process.env.LOGTO_COOKIE_SECURE === 'true'
      : baseUrl.startsWith('https://'),
    scopes: [UserScope.Email, UserScope.Profile],
  };
}

export interface SessionUser {
  isAuthenticated: boolean;
  userId: string | null;
  username: string | null;
  name: string | null;
  email: string | null;
  avatar: string | null;
}

const AUTH_MODE = (process.env.AUTH_MODE || 'local').toLowerCase();

export function isLocalAuthMode(): boolean {
  return AUTH_MODE === 'local';
}

/** 单用户模式：自托管的默认形态，不走 OIDC。公网部署请在反向代理上加一层认证。 */
function getLocalUser(): SessionUser {
  const id = process.env.LOCAL_USER_ID || 'local';
  const name = process.env.LOCAL_USER_NAME || 'Local user';
  return {
    isAuthenticated: true,
    userId: id,
    username: name,
    name,
    email: null,
    avatar: null,
  };
}

export async function getSessionUser(options?: { fetchUserInfo?: boolean }): Promise<SessionUser> {
  if (isLocalAuthMode()) return getLocalUser();
  try {
    const context = await getLogtoContext(getLogtoConfig(), {
      fetchUserInfo: options?.fetchUserInfo ?? false,
    });
    if (!context.isAuthenticated) {
      return {
        isAuthenticated: false,
        userId: null,
        username: null,
        name: null,
        email: null,
        avatar: null,
      };
    }
    const claims = context.claims;
    const userInfo = context.userInfo;
    const userId = claims?.sub || userInfo?.sub || null;
    return {
      isAuthenticated: Boolean(userId),
      userId,
      username: (userInfo?.username || claims?.username || null) as string | null,
      name: (userInfo?.name || claims?.name || userInfo?.username || claims?.username || null) as string | null,
      email: (userInfo?.email || claims?.email || null) as string | null,
      avatar: (userInfo?.picture || claims?.picture || null) as string | null,
    };
  } catch (err) {
    console.error('[auth] getSessionUser failed:', err);
    return {
      isAuthenticated: false,
      userId: null,
      username: null,
      name: null,
      email: null,
      avatar: null,
    };
  }
}

export async function requireSessionUser(): Promise<
  { ok: true; user: SessionUser & { userId: string } } | { ok: false; response: NextResponse }
> {
  const user = await getSessionUser({ fetchUserInfo: false });
  if (!user.isAuthenticated || !user.userId) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Unauthorized', message: '请先通过 Logto 登录后再同步或收藏学习记录' },
        { status: 401 }
      ),
    };
  }
  return { ok: true, user: user as SessionUser & { userId: string } };
}
