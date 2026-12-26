import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createLogger } from '@reborn/utils';
import {
  generateRecoveryCode,
  hashRecoveryCode,
  RECOVERY_CODE_COUNT,
  requireSecondFactor
} from '@reborn/auth/server';
import { getUserFromToken as getUserId } from '$lib/server/auth';
import { forUser } from '@reborn/database';
import { twoFactorLockout } from '$lib/server/rate-limit';

const logger = createLogger('Notes-RecoveryCodes');

/**
 * True when making new codes replaces a set that guards the account: 2FA is
 * on and codes exist. The session alone must not be enough then, or whoever
 * holds it could mint themselves a second factor.
 */
function replacesGuardingCodes(twoFactorEnabled: boolean, codeCount: number): boolean {
  return twoFactorEnabled && codeCount > 0;
}

/**
 * GET /api/auth/recovery-codes
 * Returns status: whether codes exist, how many unused remain, and whether
 * generating new ones needs a second factor (`secondFactorRequired`).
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
        select: { is_enabled: true }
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
        secondFactorRequired: replacesGuardingCodes(twoFactor?.is_enabled ?? false, total)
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
 * The first set of an account needs only the session, so turning 2FA on gives
 * its codes right away. Replacing a set while 2FA is on needs a code from the
 * authenticator app or one of the current recovery codes.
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

    if (twoFactor && replacesGuardingCodes(twoFactor.is_enabled, existingCount)) {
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

    const plaintextCodes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
      generateRecoveryCode()
    );

    // Old set out, new set in, as one step: a failure leaves the old codes.
    await db.transaction(async (tx) => {
      await tx.recoveryCode.deleteMany({ where: { user_id: userId } });
      await tx.recoveryCode.createMany({
        data: plaintextCodes.map((code) => ({
          user_id: userId,
          code_hash: hashRecoveryCode(code),
          is_used: false
        }))
      });
    });

    logger.info(`Generated ${RECOVERY_CODE_COUNT} recovery codes for user ${userId}`);

    // Return plaintexts - only shown once
    return json({
      success: true,
      data: { codes: plaintextCodes, count: RECOVERY_CODE_COUNT }
    });
  } catch (error: unknown) {
    logger.error('Generate recovery codes error:', error);
    return json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
};
