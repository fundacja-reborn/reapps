/**
 * Password handoff from the login page to the 2FA page.
 *
 * When the account has 2FA, the password the user just typed is needed once
 * more after the second step, to unwrap the master key. It stays in this
 * module's memory only - never in Web Storage, so nothing a browser writes to
 * disk (session restore) ever holds it - and no longer than the step itself:
 *
 * - the login page goes to the 2FA page by client-side navigation, so the
 *   module (and the password) survives the switch; a reload of the 2FA page
 *   loses it, and then the code still signs in and the unlock screen asks
 *   for the password;
 * - it expires with the server's challenge token (5 minutes): past that the
 *   step has to start over anyway;
 * - the 2FA page drops it on success, when it learns the challenge expired,
 *   when it is left without success, and when the 5 minutes run out while it
 *   is open; the login page drops any leftover when it opens.
 *
 * Builds before this one kept it in sessionStorage under LEGACY_KEY; every
 * save and clear removes such a leftover (audit 015 O100).
 */

const LEGACY_KEY = '2fa_pending_password';

/** Mirrors TWO_FACTOR_CHALLENGE_TTL_MINUTES in @reborn/auth/server (server-only). */
export const PENDING_2FA_PASSWORD_TTL_MS = 5 * 60 * 1000;

let pending: { password: string; savedAt: number } | null = null;

function removeLegacyEntry(): void {
  if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(LEGACY_KEY);
}

export function savePending2faPassword(password: string, now = Date.now()): void {
  removeLegacyEntry();
  pending = { password, savedAt: now };
}

function liveEntry(now: number): { password: string; savedAt: number } | null {
  if (!pending) return null;
  const age = now - pending.savedAt;
  if (age < 0 || age >= PENDING_2FA_PASSWORD_TTL_MS) {
    pending = null;
    return null;
  }
  return pending;
}

/** The saved password, or null when there is none or it has expired (then dropped). */
export function readPending2faPassword(now = Date.now()): string | null {
  return liveEntry(now)?.password ?? null;
}

/** Milliseconds until the saved password expires, or null when there is none. */
export function pending2faPasswordExpiresIn(now = Date.now()): number | null {
  const entry = liveEntry(now);
  return entry ? entry.savedAt + PENDING_2FA_PASSWORD_TTL_MS - now : null;
}

export function clearPending2faPassword(): void {
  pending = null;
  removeLegacyEntry();
}
