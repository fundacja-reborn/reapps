import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createLogger } from '@reborn/utils';
import {
  RECOVERY_CODE_COUNT,
  RecoveryCodesBusyError,
  recoveryCodesNeedSecondFactor,
  replaceRecoveryCodes,
  requireSecondFactor
} from '@reborn/auth/server';
import { getUserFromToken as getUserId } from '$lib/server/auth';
import { forUser } from '@reborn/database';
import { twoFactorLockout } from '$lib/server/rate-limit';

const logger = createLogger('Notes-RecoveryCodes');

/**
 * GET /api/auth/recovery-codes
 * Returns status: whether codes exist, how many unused remain, and whether
 * generating new ones needs a second factor (`secondFactorRequired`).
 *
 * Kept for app versions whose settings have a page of their own for the
 * codes. The current pages read the same from `GET /api/auth/2fa`.
 */
export const GET: RequestHandler = async ({ request }) => {
  try {
    const userId = await getUserId(request.headers.get('authorization'));
    if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
    const db = forUser(userId);

    const [codes, twoFactor] = await Promise.all([
      db.recoveryCode.findMany({
        where: { user_id: userId },
        select: { id: true, is_used: true, created_at: true }
      }),
      db.twoFactorAuth.findUnique({
        where: { user_id: userId },
        select: { is_enabled: true, updated_at: true }
      })
    ]);

    const total = codes.length;
    const usedCount = codes.filter((c: { is_used: boolean }) => c.is_used).length;

    return json({
      success: true,
      data: {
        hasCodesGenerated: total > 0,
        totalCount: total,
        usedCount,
        availableCount: total - usedCount,
        generatedAt: total > 0 ? codes[0].created_at : null,
        secondFactorRequired: recoveryCodesNeedSecondFactor({
          twoFactorEnabled: twoFactor?.is_enabled ?? false,
          enabledAt: twoFactor?.updated_at ?? null,
          codeCount: total
        })
      }
    });
  } catch (error: unknown) {
    logger.error('Get recovery codes status error:', error);
    return json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
};

/**
 * POST /api/auth/recovery-codes
 * Generates 8 new codes (deletes old ones), returns plaintexts ONCE.
 *
 * With 2FA on, a new set needs a code from the authenticator app or one of the
 * current recovery codes: the session alone must not mint a second factor.
 * The exception is the first set right after 2FA was turned on, which app
 * versions from before `PUT /api/auth/2fa` returned the codes ask for here
 * (`recoveryCodesNeedSecondFactor`).
 */
export const POST: RequestHandler = async ({ request }) => {
  try {
    const userId = await getUserId(request.headers.get('authorization'));
    if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
    const db = forUser(userId);

    const [twoFactor, existingCount] = await Promise.all([
      db.twoFactorAuth.findUnique({ where: { user_id: userId } }),
      db.recoveryCode.count({ where: { user_id: userId } })
    ]);

    if (
      twoFactor &&
      recoveryCodesNeedSecondFactor({
        twoFactorEnabled: twoFactor.is_enabled,
        enabledAt: twoFactor.updated_at,
        codeCount: existingCount
      })
    ) {
      // No body at all is how app versions from before this check ask.
      const body = await request.json().catch(() => null);
      const rejection = await requireSecondFactor({
        db,
        lockout: twoFactorLockout,
        userId,
        secretServer: twoFactor.secret_server,
        code: body?.code
      });
      if (rejection) {
        return json(rejection.body, { status: rejection.status, headers: rejection.headers });
      }
    }

    // Old set out, new set in, as one step and one replacement at a time: a
    // failure leaves the old codes.
    const plaintextCodes = await db.transaction((tx) => replaceRecoveryCodes(tx, userId));

    logger.info(`Generated ${RECOVERY_CODE_COUNT} recovery codes for user ${userId}`);

    // Return plaintexts - only shown once
    return json({
      success: true,
      data: { codes: plaintextCodes, count: RECOVERY_CODE_COUNT }
    });
  } catch (error: unknown) {
    if (error instanceof RecoveryCodesBusyError) {
      return json(
        { success: false, error: 'Recovery codes are being replaced. Try again.' },
        { status: 409 }
      );
    }
    logger.error('Generate recovery codes error:', error);
    return json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
};
