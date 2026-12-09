import type { Cookies, RequestHandler } from '@sveltejs/kit';
import { json } from '@sveltejs/kit';
import {
  handleE2ERegister,
  createDefaultHandlerOptions,
  REFRESH_TOKEN_TTL_SECONDS,
  startDeviceSession,
  isNativeClient
} from '@reborn/auth/server';
import { prisma } from '@reborn/database';
import { createLogger } from '@reborn/utils';

const logger = createLogger('Notes-Register');

/**
 * Start the session of the device that registered and name it with the httpOnly
 * `session_id` cookie. Non-critical: the account exists either way, so a failure
 * only costs the session-list entry until the token's first refresh links one.
 */
async function startNewDeviceSession(
  userId: string | undefined,
  refreshToken: string,
  cookies: Cookies
): Promise<string | undefined> {
  if (!userId) return undefined;
  try {
    const sessionId = await startDeviceSession(prisma, userId, refreshToken);
    cookies.set('session_id', sessionId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: REFRESH_TOKEN_TTL_SECONDS,
      path: '/'
    });
    return sessionId;
  } catch (err: unknown) {
    logger.warn('Failed to start a session after registration:', err);
    return undefined;
  }
}

/**
 * POST /api/auth/register
 * Handle E2E user registration with client-side hashed password.
 * Identical to reborn-task — both apps share the same PostgreSQL database and user table.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
  try {
    const data = await request.json();

    const handlerOptions = createDefaultHandlerOptions({
      user: prisma.user,
      refreshToken: prisma.refreshToken,
      taskList: prisma.taskList
    });

    const result = await handleE2ERegister(data, handlerOptions);

    if (result.success && result.data?.refreshToken) {
      cookies.set('refresh_token', result.data.refreshToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: REFRESH_TOKEN_TTL_SECONDS,
        path: '/'
      });

      // The new account is signed in on this device: give it a session like a
      // login does, so the device shows in the sessions list and can be revoked
      // on its own (audit 015 N2). A fresh account signs in again right after
      // (the client's automatic login), which replaces this session.
      const sessionId = await startNewDeviceSession(
        result.data.user?.id,
        result.data.refreshToken,
        cookies
      );

      const { refreshToken, accessToken, ...responseData } = result.data;
      const responseBody: Record<string, unknown> = {
        ...responseData,
        access_token: accessToken
        // Web: refresh_token is sent exclusively via httpOnly cookie, never in the body.
      };
      // Native client persists the refresh token in secure storage (cross-origin
      // cannot use the httpOnly cookie). Gated by the native header -> web stays
      // byte-identical. See $lib/utils/native-client.
      if (isNativeClient(request)) {
        responseBody.refresh_token = refreshToken;
        // Native names its current session with this (device info, logout).
        if (sessionId) responseBody.session_id = sessionId;
      }
      return json({ success: true, data: responseBody }, { status: 201 });
    } else {
      return json({ error: result.error }, { status: 400 });
    }
  } catch (error: unknown) {
    logger.error('Registration endpoint error:', error);
    return json({ error: 'Internal server error' }, { status: 500 });
  }
};
