/**
 * Refresh-token lifetime - single source of truth.
 *
 * A session's effective lifetime is the MINIMUM of three sliding gates, each
 * reset on every successful refresh rotation:
 *   1. the `refresh_token` cookie `maxAge` (if the browser drops it, the next
 *      refresh has no cookie -> 401 "No refresh token provided"),
 *   2. the DB `RefreshToken.expires_at` (checked in `handleRefreshToken`),
 *   3. the `UserSession.expires_at` (shown in the "active devices" list and used
 *      by the cleanup; not a refresh gate itself, but slid forward on every
 *      refresh so a device does not vanish from the list while its refresh token
 *      is still valid - audit 015 N2).
 *
 * The refresh JWT's own `exp` claim is NOT a gate: `handleRefreshToken` treats the
 * refresh token as an opaque DB key and never verifies it as a JWT. We still keep
 * the JWT `exp` in sync (via REFRESH_TOKEN_TTL_TIMESPAN) so the three forms below
 * never drift from each other.
 *
 * Retune session longevity by changing ONLY this constant; every gate derives from it.
 */
export const REFRESH_TOKEN_TTL_DAYS = 30;

/** Seconds form - for cookie `maxAge` and millisecond math. */
export const REFRESH_TOKEN_TTL_SECONDS = REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60;

/** jose `setExpirationTime` timespan form (e.g. "30d") for the refresh JWT `exp`. */
export const REFRESH_TOKEN_TTL_TIMESPAN = `${REFRESH_TOKEN_TTL_DAYS}d`;

/**
 * Absolute expiry `Date` (now + TTL) for DB `expires_at` columns
 * (`RefreshToken.expires_at`, `UserSession.expires_at`).
 *
 * @param from - base instant; defaults to now. Exposed for deterministic tests.
 */
export function refreshTokenExpiryDate(from: Date = new Date()): Date {
  return new Date(from.getTime() + REFRESH_TOKEN_TTL_SECONDS * 1000);
}

/**
 * How long after a rotation the token it replaced may be presented again
 * without counting as reuse (audit 015 O69).
 *
 * Within this window `handleRefreshToken` answers a repeat of the old token with
 * the family's current token instead of revoking the family. Two cases need it:
 * two requests that raced with the same token (the loser of the conditional
 * revoke), and a client whose refresh response was lost (the client aborts a
 * refresh after 15 s, see `auth-fetch.ts`, and tries again on its next request).
 * Outside the window, a revoked token is reuse and ends the whole family.
 * Must stay well above the client's 15-second refresh timeout.
 */
export const REFRESH_TOKEN_REUSE_GRACE_SECONDS = 60;
