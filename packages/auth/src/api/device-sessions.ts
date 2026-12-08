/**
 * Device sessions (`UserSession`) - the rows behind Settings -> Sessions.
 *
 * One row per signed-in device. Every refresh token a device holds is linked to
 * its session (`RefreshToken.session_id`), so revoking the session from another
 * device deletes exactly that device's tokens. What keeps the list truthful
 * (audit 015 N2):
 *  - every endpoint that issues a refresh token (login, 2FA, register,
 *    change-password) links it to a session: {@link startDeviceSession}, or the
 *    device's existing session for change-password;
 *  - every refresh slides the session's `expires_at` together with the token's
 *    (`handleRefreshToken`), and gives a session to a token that has none, so an
 *    active device never ages out of the list;
 *  - the list shows the active sessions that still hold a usable refresh token
 *    ({@link activeSessionsWhere}) and the cleanup never deletes those
 *    ({@link staleSessionsWhere}).
 *
 * The session id is not a secret (a plaintext FK, sent by native shells in a
 * header): it may narrow an action the request is already authorised for, never
 * authorise one. Every write here is scoped to the user.
 */
import { refreshTokenExpiryDate } from '../config/token-ttl';

/** The Prisma delegates the helpers below need. */
export interface DeviceSessionDb {
  refreshToken: {
    updateMany: (args: any) => Promise<{ count: number }>;
  };
  userSession: {
    create: (args: any) => Promise<{ id: string }>;
  };
}

/** How long an expired session row is kept before the cleanup deletes it. */
const STALE_SESSION_RETENTION_DAYS = 30;

/**
 * Start a session for a device that has just been issued `refreshToken`, and
 * link the token to it. Returns the session id for the `session_id` cookie (web)
 * or the response body (native).
 *
 * The device label (`device_info_encrypted`) starts empty: only the client can
 * encrypt it, and it does so after unlock (`PATCH /api/auth/sessions/current`).
 */
export async function startDeviceSession(
  db: DeviceSessionDb,
  userId: string,
  refreshToken: string
): Promise<string> {
  const session = await db.userSession.create({
    data: {
      user_id: userId,
      expires_at: refreshTokenExpiryDate(),
      device_info_encrypted: null,
      is_active: true
    }
  });
  await db.refreshToken.updateMany({
    where: { token: refreshToken, user_id: userId },
    data: { session_id: session.id }
  });
  return session.id;
}

/** What a device presents to name its own session (see `LogoutDevice`). */
export interface DeviceRef {
  /** The refresh token the device holds (cookie on web, body on native). */
  refreshToken?: string;
  /** The session id the device holds (cookie on web, header on native). */
  sessionId?: string;
}

/**
 * The active session of `userId` that the device names, or null. The refresh
 * token wins (holding it proves the session); the session id is only taken when
 * it is an active session of the same user, so it cannot point anywhere else.
 */
export async function findDeviceSession(
  db: {
    refreshToken: { findUnique: (args: any) => Promise<any> };
    userSession: { findFirst: (args: any) => Promise<any> };
  },
  userId: string,
  device: DeviceRef
): Promise<string | null> {
  const candidates: string[] = [];
  if (device.refreshToken) {
    const stored = await db.refreshToken.findUnique({
      where: { token: device.refreshToken },
      select: { user_id: true, session_id: true }
    });
    if (stored?.user_id === userId && stored.session_id) candidates.push(stored.session_id);
  }
  if (device.sessionId) candidates.push(device.sessionId);

  for (const id of candidates) {
    const session = await db.userSession.findFirst({
      where: { id, user_id: userId, is_active: true },
      select: { id: true }
    });
    if (session) return session.id;
  }
  return null;
}

/** Prisma filter for a refresh token that can still be exchanged. */
function usableToken(now: Date) {
  return { is_revoked: false, expires_at: { gt: now } };
}

/**
 * `where` of the sessions list: the user's active sessions that still hold a
 * usable refresh token, i.e. the devices that can still reach the account.
 *
 * Deliberately not `expires_at > now`: before refresh slid `expires_at`, a
 * device in daily use dropped out of the list after 30 days while its tokens
 * kept working (audit 015 N2), and a session whose tokens are gone (password
 * changed elsewhere, refresh-token reuse) can no longer sign anything in.
 */
export function activeSessionsWhere(userId: string, now: Date = new Date()) {
  return {
    user_id: userId,
    is_active: true,
    refreshTokens: { some: usableToken(now) }
  };
}

/**
 * `where` of the piggyback cleanup (on login and on the sessions list): ended
 * sessions past their expiry, and any session expired for over 30 days - but
 * never a session that still holds a usable refresh token. Deleting one would
 * unlink its tokens (`onDelete: SetNull`) and make the device impossible to
 * revoke on its own.
 */
export function staleSessionsWhere(userId: string, now: Date = new Date()) {
  const retentionCutoff = new Date(
    now.getTime() - STALE_SESSION_RETENTION_DAYS * 24 * 60 * 60 * 1000
  );
  return {
    user_id: userId,
    OR: [{ is_active: false, expires_at: { lt: now } }, { expires_at: { lt: retentionCutoff } }],
    refreshTokens: { none: usableToken(now) }
  };
}
