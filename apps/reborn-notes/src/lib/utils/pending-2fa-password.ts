/**
 * Password handoff from the login page to the 2FA page.
 *
 * When the account has 2FA, the password the user just typed is needed once
 * more after the second step, to unwrap the master key. It travels in
 * sessionStorage (this tab only; a reload of the 2FA page keeps it), but no
 * longer than the step itself:
 *
 * - it expires with the server's challenge token (5 minutes): past that the
 *   step has to start over from the password anyway, and an expired entry is
 *   removed on the next read;
 * - the 2FA page removes it on success, when it learns the challenge expired,
 *   when it is left without success, and when the 5 minutes run out while it
 *   is open;
 * - the login page removes any leftover when it opens.
 *
 * So an abandoned 2FA step leaves no password behind in the tab (or in a
 * session the browser restores later), audit 015 O100.
 */

const KEY = '2fa_pending_password';

/** Mirrors TWO_FACTOR_CHALLENGE_TTL_MINUTES in @reborn/auth/server (server-only). */
export const PENDING_2FA_PASSWORD_TTL_MS = 5 * 60 * 1000;

type Entry = { password: string; savedAt: number };

function readEntry(): Entry | null {
  const raw = sessionStorage.getItem(KEY);
  if (raw === null) return null;
  try {
    const entry = JSON.parse(raw) as Partial<Entry> | null;
    if (entry && typeof entry.password === 'string' && typeof entry.savedAt === 'number') {
      return { password: entry.password, savedAt: entry.savedAt };
    }
  } catch {
    /* a plain string from an older build, or garbage: dropped below */
  }
  sessionStorage.removeItem(KEY);
  return null;
}

export function savePending2faPassword(password: string, now = Date.now()): void {
  sessionStorage.setItem(KEY, JSON.stringify({ password, savedAt: now } satisfies Entry));
}

/** The saved password, or null when there is none or it has expired (then removed). */
export function readPending2faPassword(now = Date.now()): string | null {
  const entry = readEntry();
  if (!entry) return null;
  const age = now - entry.savedAt;
  if (age < 0 || age >= PENDING_2FA_PASSWORD_TTL_MS) {
    sessionStorage.removeItem(KEY);
    return null;
  }
  return entry.password;
}

/** Milliseconds until the saved password expires, or null when there is none. */
export function pending2faPasswordExpiresIn(now = Date.now()): number | null {
  const entry = readEntry();
  if (!entry) return null;
  return Math.max(0, entry.savedAt + PENDING_2FA_PASSWORD_TTL_MS - now);
}

export function clearPending2faPassword(): void {
  sessionStorage.removeItem(KEY);
}
