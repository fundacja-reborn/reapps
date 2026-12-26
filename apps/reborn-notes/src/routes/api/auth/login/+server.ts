import type { RequestHandler } from '@sveltejs/kit';
import { json } from '@sveltejs/kit';
import {
  handleLogin,
  createDefaultHandlerOptions,
  endDeviceSession,
  generateSingleUseToken,
  REFRESH_TOKEN_TTL_SECONDS,
  startDeviceSession,
  staleSessionsWhere,
  TWO_FACTOR_CHALLENGE_PURPOSE,
  TWO_FACTOR_CHALLENGE_TTL_MINUTES,
  isNativeClient,
  NATIVE_SESSION_HEADER
} from '@reborn/auth/server';
import { forLogin, forRefreshToken, forUser } from '@reborn/database';
import { loginLockout } from '$lib/server/rate-limit';
import { createLogger } from '@reborn/utils';

const logger = createLogger('Notes-Login');

/** Delete stale sessions of the user (non-blocking, fire-and-forget). */
function cleanupExpiredSessions(userId: string): void {
  forUser(userId)
    .userSession.deleteMany({ where: staleSessionsWhere(userId) })
    .then((result) => {
      if (result.count > 0)
        logger.info(`Cleaned up ${result.count} expired sessions for user ${userId}`);
    })
    .catch((err: unknown) => logger.debug('Session cleanup failed (non-critical):', err));
}

/**
 * POST /api/auth/login
 * Shared login endpoint for Reborn Notes.
 * Identical logic to reborn-task - both apps use the same PostgreSQL database.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
  try {
    const data = await request.json();

    // Input validation
    if (!data || typeof data !== 'object') {
      return json({ error: 'Invalid request body' }, { status: 400 });
    }
    const { username, password } = data as Record<string, unknown>;
    if (!username || typeof username !== 'string' || username.trim().length === 0) {
      return json({ error: 'Username is required' }, { status: 400 });
    }
    if (!password || typeof password !== 'string' || password.length === 0) {
      return json({ error: 'Password is required' }, { status: 400 });
    }
    if (username.trim().length > 50 || password.length > 128) {
      return json({ error: 'Invalid credentials' }, { status: 400 });
    }
    // Signing in again from a device that already holds an account (session-
    // expired banner, unlock fallback) names that account. Deleting an account
    // frees its username, so the password may now open a different account;
    // such a device must not get its session (checked below, after the password).
    const { expectedUserId } = data as Record<string, unknown>;
    if (
      expectedUserId !== undefined &&
      (typeof expectedUserId !== 'string' ||
        expectedUserId.length === 0 ||
        expectedUserId.length > 64)
    ) {
      return json({ error: 'Invalid request body' }, { status: 400 });
    }

    // Per-username lockout check (before attempting login)
    if (loginLockout.isLocked(username)) {
      const retryAfter = loginLockout.retryAfter(username);
      return json(
        { success: false, error: 'Account temporarily locked. Too many failed attempts.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
      );
    }

    const handlerOptions = createDefaultHandlerOptions({ forUser, forLogin, forRefreshToken });

    const result = await handleLogin(data, handlerOptions);

    if (result.success && result.data) {
      // Password verified, but for a different account than the device holds:
      // no tokens, no cookie, no session, no 2FA challenge. The refresh token
      // handleLogin already stored is removed (same as the 2FA branch below). Not
      // a failed attempt - the password was right - so the lockout is untouched.
      if (
        typeof expectedUserId === 'string' &&
        result.data.user?.id &&
        result.data.user.id !== expectedUserId
      ) {
        if (result.data.refreshToken) {
          await forUser(result.data.user.id).refreshToken.deleteMany({
            where: { token: result.data.refreshToken }
          });
        }
        return json(
          { success: false, error: 'Account mismatch', code: 'account_mismatch' },
          { status: 409 }
        );
      }
      // Check for 2FA
      if (result.data.user?.id) {
        const db = forUser(result.data.user.id);
        const twoFactor = await db.twoFactorAuth.findUnique({
          where: { user_id: result.data.user.id, is_enabled: true }
        });

        if (twoFactor) {
          if (result.data.refreshToken) {
            await db.refreshToken.deleteMany({
              where: { token: result.data.refreshToken }
            });
          }
          // Short-lived challenge token binds /2fa/verify to this password-
          // verified login: the second factor cannot be attempted with a bare
          // userId (audit 012 S4).
          const challengeToken = await generateSingleUseToken(
            result.data.user.id,
            TWO_FACTOR_CHALLENGE_PURPOSE,
            TWO_FACTOR_CHALLENGE_TTL_MINUTES
          );
          return json({
            success: true,
            data: {
              twoFactorRequired: true,
              userId: result.data.user.id,
              challengeToken,
              encryptedMasterKey: result.data.encryptedMasterKey,
              masterKeySalt: result.data.masterKeySalt
            }
          });
        }
      }

      // Password verified, clear per-username lockout
      loginLockout.reset(username);

      if (!result.data.refreshToken) {
        return json({ error: 'Missing refresh token' }, { status: 500 });
      }

      // A login on a device that still holds a session replaces it: the device
      // gets the new refresh token below and no longer has the old one, so the
      // old session would linger in the list (e.g. registration, then the
      // automatic login). Read the device's cookies before they are overwritten.
      if (result.data.user?.id) {
        try {
          await endDeviceSession(handlerOptions.db, result.data.user.id, {
            refreshToken: cookies.get('refresh_token'),
            sessionId:
              cookies.get('session_id') ?? request.headers.get(NATIVE_SESSION_HEADER) ?? undefined
          });
        } catch (err: unknown) {
          logger.warn('Failed to end the previous session of this device:', err);
        }
      }

      cookies.set('refresh_token', result.data.refreshToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: REFRESH_TOKEN_TTL_SECONDS,
        path: '/'
      });

      // Track session
      let nativeSessionId: string | undefined;
      if (result.data.user?.id) {
        try {
          // Link the refresh token (created by handleLogin) to a new session
          const sessionId = await startDeviceSession(
            forUser(result.data.user.id),
            result.data.user.id,
            result.data.refreshToken
          );

          // Native clients can't read the httpOnly session_id cookie below
          // (cross-site), so capture the id to hand back in the body.
          nativeSessionId = sessionId;

          cookies.set('session_id', sessionId, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            maxAge: REFRESH_TOKEN_TTL_SECONDS,
            path: '/'
          });

          // Piggyback cleanup: remove expired sessions (non-blocking)
          cleanupExpiredSessions(result.data.user.id);
        } catch {
          // Non-critical
        }
      }

      const { refreshToken, accessToken, ...responseData } = result.data;
      const responseBody: Record<string, unknown> = {
        ...responseData,
        access_token: accessToken
      };
      // Native (Capacitor) client cannot use the httpOnly cookie cross-origin, so
      // it additionally receives the refresh token in the body to persist in secure
      // storage. Web clients send no native header -> response stays byte-identical
      // (refresh token only in the httpOnly cookie). See $lib/utils/native-client.
      if (isNativeClient(request)) {
        responseBody.refresh_token = refreshToken;
        // Native names its current session with this (device-info, list highlight).
        if (nativeSessionId) responseBody.session_id = nativeSessionId;
      }
      return json({ success: true, data: responseBody });
    } else {
      // Record failed login attempt for per-username lockout
      loginLockout.recordFailure(username);
      return json({ error: result.error }, { status: 401 });
    }
  } catch (error: unknown) {
    logger.error('Login endpoint error:', error);
    return json({ error: 'Internal server error' }, { status: 500 });
  }
};
