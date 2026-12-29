import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createLogger } from '@reborn/utils';
import {
  consumeSingleUseToken,
  endDeviceSession,
  generateTokens,
  readSecondFactorCode,
  REFRESH_TOKEN_TTL_SECONDS,
  refreshTokenExpiryDate,
  startDeviceSession,
  TWO_FACTOR_CHALLENGE_PURPOSE,
  verifySecondFactor,
  verifySingleUseToken,
  isNativeClient,
  NATIVE_SESSION_HEADER
} from '@reborn/auth/server';
import { forLogin, forRefreshToken, forUser } from '@reborn/database';
import { v4 as uuidv4 } from 'uuid';
import { twoFactorLockout } from '$lib/server/rate-limit';

const logger = createLogger('Notes-2FA-Verify');

/**
 * POST /api/auth/2fa/verify - Verify TOTP code during login (Reborn Notes)
 * Identical logic to reborn-task - both apps share the same user database.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
  try {
    const body = await request.json();
    const { challengeToken, code: rawCode } = body ?? {};

    if (!challengeToken || typeof challengeToken !== 'string' || challengeToken.length > 2048) {
      return json({ success: false, error: 'Missing challenge token' }, { status: 400 });
    }
    const code = readSecondFactorCode(rawCode);
    if (code === null) {
      return json({ success: false, error: 'Invalid verification code' }, { status: 400 });
    }

    // The challenge token (issued by /login after a successful password step)
    // is the only accepted proof of identity here - a bare userId is not,
    // so the second factor cannot be attempted without the password
    // (audit 012 S4). Consumed only after a SUCCESSFUL code check below:
    // a typo in the TOTP must not force the user back to the password step.
    const challenge = await verifySingleUseToken(challengeToken, TWO_FACTOR_CHALLENGE_PURPOSE);
    if (!challenge) {
      return json({ success: false, error: 'Invalid or expired challenge' }, { status: 401 });
    }
    const userId = challenge.userId;
    const db = forUser(userId);

    // Per-userId lockout check
    if (twoFactorLockout.isLocked(userId)) {
      const retryAfter = twoFactorLockout.retryAfter(userId);
      return json(
        { success: false, error: 'Account temporarily locked. Too many failed attempts.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
      );
    }

    const user = await db.user.findUnique({
      where: { id: userId },
      include: { twoFactorAuth: true }
    });

    if (!user || !user.twoFactorAuth?.is_enabled) {
      return json({ success: false, error: 'Invalid verification request' }, { status: 400 });
    }

    // TOTP or recovery code: one check for every endpoint that asks for the
    // second factor. It counts a wrong code against the lockout and clears
    // the lockout on a right one.
    const secondFactor = await verifySecondFactor({
      db,
      lockout: twoFactorLockout,
      userId,
      secretServer: user.twoFactorAuth.secret_server,
      code
    });
    if (!secondFactor.ok) {
      if (secondFactor.reason === 'locked') {
        return json(
          { success: false, error: 'Account temporarily locked. Too many failed attempts.' },
          { status: 429, headers: { 'Retry-After': String(secondFactor.retryAfter) } }
        );
      }
      return json({ success: false, error: 'Invalid verification code' }, { status: 400 });
    }
    // A recovery code is gone once used: tell the client how many are left,
    // so it can say so and point to the 2FA settings.
    let recoveryCodesRemaining: number | undefined;
    if (secondFactor.method === 'recovery_code') {
      logger.info(`Recovery code used for 2FA verification, user ${userId}`);
      try {
        recoveryCodesRemaining = await db.recoveryCode.count({
          where: { user_id: userId, is_used: false }
        });
      } catch (err: unknown) {
        // The sign-in itself succeeded; the count is a courtesy.
        logger.warn('Failed to count the remaining recovery codes:', err);
      }
    }

    // 2FA verified - consume the challenge (single-use)
    consumeSingleUseToken(challenge.jti, challenge.expiresAt);

    // A login on a device that still holds a session replaces it: the device
    // gets the new refresh token below and no longer has the old one. Read the
    // device's cookies before they are overwritten.
    try {
      await endDeviceSession({ forUser, forLogin, forRefreshToken }, user.id, {
        refreshToken: cookies.get('refresh_token'),
        sessionId:
          cookies.get('session_id') ?? request.headers.get(NATIVE_SESSION_HEADER) ?? undefined
      });
    } catch (err: unknown) {
      logger.warn('Failed to end the previous session of this device:', err);
    }

    // Generate tokens
    const { accessToken, refreshToken } = await generateTokens(user.id);
    const expiresAt = refreshTokenExpiryDate();

    await db.refreshToken.create({
      data: { token: refreshToken, user_id: user.id, family_id: uuidv4(), expires_at: expiresAt }
    });

    cookies.set('refresh_token', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: REFRESH_TOKEN_TTL_SECONDS,
      path: '/'
    });

    let nativeSessionId: string | undefined;
    try {
      // Link the refresh token to a new session
      const sessionId = await startDeviceSession(db, user.id, refreshToken);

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
    } catch {
      /* Non-critical */
    }

    await db.user.update({
      where: { id: user.id },
      data: { last_login_at: new Date() }
    });

    logger.info(`2FA verification successful for user ${user.username}`);

    const responseBody: Record<string, unknown> = {
      user: {
        id: user.id,
        username: user.username,
        created_at: user.created_at.toISOString(),
        updated_at: user.updated_at.toISOString()
      },
      encryptedMasterKey: user.master_key_encrypted,
      masterKeySalt: user.master_key_salt,
      access_token: accessToken,
      secondFactorMethod: secondFactor.method
    };
    if (recoveryCodesRemaining !== undefined) {
      responseBody.recoveryCodesRemaining = recoveryCodesRemaining;
    }
    // Native (Capacitor) client persists the refresh token in secure storage (it
    // cannot use the httpOnly cookie cross-origin). Web clients send no native
    // header -> response stays byte-identical. See $lib/utils/native-client.
    if (isNativeClient(request)) {
      responseBody.refresh_token = refreshToken;
      // Native names its current session with this (device-info, list highlight).
      if (nativeSessionId) responseBody.session_id = nativeSessionId;
    }

    return json({ success: true, data: responseBody });
  } catch (error: unknown) {
    logger.error('2FA verify error:', error);
    return json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
};
