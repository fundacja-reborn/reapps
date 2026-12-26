import { verifyToken } from '@reborn/auth/server';
import { forUser } from '@reborn/database';
import { createLogger } from '@reborn/utils';

const logger = createLogger('Notes-API-Auth');

export interface TokenInfo {
  userId: string;
  sessionId?: string;
}

/**
 * Extract and verify the user ID from an Authorization: Bearer <token> header.
 * Returns null if the token is missing, malformed, or invalid.
 *
 * Only ACCESS tokens are accepted: a refresh token is also a validly signed
 * JWT (same issuer/audience, 30-day expiry) but bypasses rotation and
 * family-reuse revocation, so it must never authenticate data endpoints.
 */
export async function getUserFromToken(authorization: string | null): Promise<string | null> {
  if (!authorization?.startsWith('Bearer ')) return null;
  try {
    const payload = await verifyToken(authorization.slice(7), 'access');
    return payload?.userId ?? null;
  } catch (err: unknown) {
    logger.error('Token verification failed:', err);
    return null;
  }
}

/**
 * Extract user ID and session ID from an Authorization: Bearer <token> header.
 * Returns null if the token is missing, malformed, or invalid.
 * Access tokens only - see getUserFromToken.
 */
export async function getTokenInfo(authorization: string | null): Promise<TokenInfo | null> {
  if (!authorization?.startsWith('Bearer ')) return null;
  try {
    const payload = await verifyToken(authorization.slice(7), 'access');
    if (!payload?.userId) return null;
    return { userId: payload.userId, sessionId: payload.sessionId };
  } catch (err: unknown) {
    logger.error('Token verification failed:', err);
    return null;
  }
}

/**
 * Does the account behind a verified access token still exist? Deleting an
 * account removes its rows, but the access tokens its other devices already
 * hold stay validly signed until they expire (15 minutes). Unchecked, such a
 * device reads empty lists as the account's state and its writes fail on the
 * missing owner. One primary-key lookup per authenticated request, made in
 * hooks.server.ts; both apps ask the same database, so it does not matter
 * which of them deleted the account.
 */
export async function accountExists(userId: string): Promise<boolean> {
  const account = await forUser(userId).user.findUnique({
    where: { id: userId },
    select: { id: true }
  });
  return account !== null;
}
