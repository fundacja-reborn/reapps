import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createLogger } from '@reborn/utils';
import { verifyPassword } from '@reborn/crypto';
import { forUser } from '@reborn/database';
import {
  createTotpSetup,
  RecoveryCodesBusyError,
  replaceRecoveryCodes,
  requireSecondFactor,
  summarizeRecoveryCodes,
  verifyTotpCode
} from '@reborn/auth/server';
import { getUserFromToken } from '$lib/server/auth';
import { twoFactorDisableLockout, twoFactorLockout } from '$lib/server/rate-limit';

const logger = createLogger('Notes-2FA-API');

/**
 * GET /api/auth/2fa - Check 2FA status
 */
export const GET: RequestHandler = async ({ request }) => {
  try {
    const userId = await getUserFromToken(request.headers.get('authorization'));
    if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
    const db = forUser(userId);

    const twoFactor = await db.twoFactorAuth.findUnique({
      where: { user_id: userId }
    });

    const isEnabled = twoFactor?.is_enabled ?? false;
    // Recovery codes belong to a 2FA setup: without one there is nothing to show.
    const recoveryCodes = isEnabled
      ? summarizeRecoveryCodes(
          await db.recoveryCode.findMany({
            where: { user_id: userId },
            select: { is_used: true, created_at: true, used_at: true }
          })
        )
      : null;

    return json({
      success: true,
      data: {
        isEnabled,
        createdAt: twoFactor?.created_at?.toISOString() ?? null,
        recoveryCodes
      }
    });
  } catch (error: unknown) {
    logger.error('2FA status check error:', error);
    return json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
};

/**
 * POST /api/auth/2fa - Setup 2FA (generate secret + URI)
 */
export const POST: RequestHandler = async ({ request }) => {
  try {
    const userId = await getUserFromToken(request.headers.get('authorization'));
    if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
    const db = forUser(userId);

    const existing = await db.twoFactorAuth.findUnique({
      where: { user_id: userId }
    });

    if (existing?.is_enabled) {
      return json({ success: false, error: '2FA is already enabled' }, { status: 400 });
    }

    const user = await db.user.findUnique({
      where: { id: userId },
      select: { username: true }
    });

    if (!user) {
      return json({ success: false, error: 'User not found' }, { status: 404 });
    }

    const setup = createTotpSetup(user.username);

    await db.twoFactorAuth.upsert({
      where: { user_id: userId },
      update: {
        secret_server: setup.secretBase32,
        secret_encrypted: '',
        is_enabled: false
      },
      create: {
        user_id: userId,
        secret_server: setup.secretBase32,
        secret_encrypted: '',
        is_enabled: false
      }
    });

    logger.info(`2FA setup initiated for user ${userId}`);

    return json({
      success: true,
      data: {
        secret: setup.secretBase32,
        otpauthUri: setup.otpauthUri,
        issuer: setup.issuer,
        username: user.username
      }
    });
  } catch (error: unknown) {
    logger.error('2FA setup error:', error);
    return json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
};

/**
 * PUT /api/auth/2fa - Verify code and enable 2FA
 */
export const PUT: RequestHandler = async ({ request }) => {
  try {
    const userId = await getUserFromToken(request.headers.get('authorization'));
    if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
    const db = forUser(userId);

    const body = await request.json();
    const { code, secretEncrypted, withRecoveryCodes } = body;

    if (!code || typeof code !== 'string' || code.length !== 6) {
      return json({ success: false, error: 'Invalid verification code' }, { status: 400 });
    }

    const twoFactor = await db.twoFactorAuth.findUnique({
      where: { user_id: userId }
    });

    if (!twoFactor) {
      return json(
        { success: false, error: '2FA setup not found. Start setup first.' },
        { status: 400 }
      );
    }

    if (twoFactor.is_enabled) {
      return json({ success: false, error: '2FA is already enabled' }, { status: 400 });
    }

    if (!verifyTotpCode(twoFactor.secret_server, code)) {
      return json({ success: false, error: 'Invalid verification code' }, { status: 400 });
    }

    // Recovery codes belong to one 2FA setup: any left from an earlier one go
    // now. A client that asks for it (`withRecoveryCodes`) gets the first set
    // of this setup in the same step, so 2FA is never on without codes. An app
    // version from before that asks for them right after, in its own request
    // (`POST /api/auth/recovery-codes`, which allows it for a few minutes).
    const accountId = userId;
    const recoveryCodes = await db.transaction(async (tx) => {
      await tx.twoFactorAuth.update({
        where: { user_id: accountId },
        data: {
          is_enabled: true,
          secret_encrypted: secretEncrypted || ''
        }
      });
      if (withRecoveryCodes === true) return replaceRecoveryCodes(tx, accountId);
      await tx.recoveryCode.deleteMany({ where: { user_id: accountId } });
      return null;
    });

    logger.info(`2FA enabled for user ${accountId}`);

    // The codes exist as text only here: the client shows them once.
    return json(recoveryCodes ? { success: true, data: { recoveryCodes } } : { success: true });
  } catch (error: unknown) {
    if (error instanceof RecoveryCodesBusyError) {
      return json(
        { success: false, error: 'Recovery codes are being replaced. Try again.' },
        { status: 409 }
      );
    }
    logger.error('2FA verify-setup error:', error);
    return json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
};

/**
 * DELETE /api/auth/2fa - Disable 2FA
 *
 * Needs the password and, when 2FA is on, a code from the authenticator app or
 * a recovery code: the password alone would let anyone holding it and a session
 * remove the second factor. The code is checked after the password, so it can
 * be neither guessed nor used up without it. The recovery codes go with the
 * 2FA setup they belong to.
 */
export const DELETE: RequestHandler = async ({ request }) => {
  try {
    const userId = await getUserFromToken(request.headers.get('authorization'));
    if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
    const db = forUser(userId);

    const retryAfter = twoFactorDisableLockout.retryAfter(userId);
    if (retryAfter > 0) {
      return json(
        { success: false, error: 'Too many attempts. Try again later.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
      );
    }

    const body = await request.json().catch(() => null);
    const { password, code } = body ?? {};

    if (!password || typeof password !== 'string') {
      return json({ success: false, error: 'Password is required' }, { status: 400 });
    }

    const user = await db.user.findUnique({
      where: { id: userId },
      include: { twoFactorAuth: true }
    });

    if (!user) {
      return json({ success: false, error: 'User not found' }, { status: 404 });
    }

    const isValid = await verifyPassword(password, user.password_hash);
    if (!isValid) {
      twoFactorDisableLockout.recordFailure(userId);
      return json({ success: false, error: 'Invalid password' }, { status: 400 });
    }

    twoFactorDisableLockout.reset(userId);

    if (user.twoFactorAuth?.is_enabled) {
      const rejection = await requireSecondFactor({
        db,
        lockout: twoFactorLockout,
        userId,
        secretServer: user.twoFactorAuth.secret_server,
        code
      });
      if (rejection) {
        return json(rejection.body, { status: rejection.status, headers: rejection.headers });
      }
    }

    await db.transaction(async (tx) => {
      await tx.twoFactorAuth.deleteMany({ where: { user_id: userId } });
      await tx.recoveryCode.deleteMany({ where: { user_id: userId } });
    });

    logger.info(`2FA disabled for user ${userId}`);

    return json({ success: true });
  } catch (error: unknown) {
    logger.error('2FA disable error:', error);
    return json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
};
