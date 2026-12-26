/**
 * A one-time message for the sign-in page.
 *
 * Changing the password and deleting the account both end with a sign-out and
 * a hard redirect to the sign-in page. A toast shown before the redirect goes
 * with the page, so the user landed on a bare sign-in form with no word on
 * whether it worked. The page that starts the sign-out leaves a notice here;
 * the sign-in page shows it above the form.
 *
 * sessionStorage: it survives the redirect, belongs to this tab only and goes
 * with the tab. The value is one of the names below, never text or user data.
 *
 * Reading does not remove it. In re/task the sign-out clears the session
 * first, the app's guard shows the sign-in page for a moment, and only then
 * the hard redirect loads it again: a notice taken by the first one was gone
 * for the one the user sees (found in the browser, 2026-12-25). The sign-in
 * page clears it when the user acts on the page (signs in, goes to
 * registration, starts without an account).
 *
 * It also expires. A tab can leave the sign-in page without any of those
 * actions: the registration page opened by its address, a session picked up
 * from another tab, the back button. The notice then waited for the next
 * sign-out and the sign-in page said "Your account was deleted" to someone
 * who had just signed out of a new account (smoke test, 2026-12-26). It is
 * a message about the redirect that brought the user here, so it holds for
 * the minute after that event and for no later visit.
 */

export type SignInNotice = 'password_changed' | 'account_deleted';

const STORAGE_KEY = 'reborn_sign_in_notice';
const NOTICES: readonly SignInNotice[] = ['password_changed', 'account_deleted'];

/**
 * How long a notice holds after it was left. The sign-out between leaving it
 * and the sign-in page (device clean-up, hard redirect) takes seconds; every
 * way of meeting a stale notice takes longer than this.
 */
export const SIGN_IN_NOTICE_LIFETIME_MS = 60_000;

/** Leaves a notice for the sign-in page this tab is about to be sent to. */
export function leaveSignInNotice(notice: SignInNotice): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, `${notice}@${Date.now()}`);
  } catch {
    // Storage unavailable (private mode): the sign-in page shows no notice.
  }
}

/**
 * The notice waiting for the sign-in page, if any. A value it does not know,
 * one without its time or one past its lifetime is dropped.
 */
export function readSignInNotice(): SignInNotice | null {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (stored === null) return null;
    const at = stored.lastIndexOf('@');
    const name = at === -1 ? stored : stored.slice(0, at);
    const leftAt = at === -1 ? Number.NaN : Number(stored.slice(at + 1));
    const age = Date.now() - leftAt;
    const notice = NOTICES.find((known) => known === name) ?? null;
    // `age >= 0` also fails for NaN (no time) and for a clock set back.
    if (!notice || !(age >= 0 && age <= SIGN_IN_NOTICE_LIFETIME_MS)) {
      sessionStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return notice;
  } catch {
    return null;
  }
}

/** The user has seen the notice and moved on: later visits show none. */
export function clearSignInNotice(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: nothing was stored either.
  }
}
