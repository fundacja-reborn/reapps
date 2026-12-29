/**
 * The notice after a sign-in that used a recovery code.
 *
 * A recovery code is gone once used, and the user who needed one may no longer
 * have the authenticator app at all. Saying how many codes are left, with the
 * way to the 2FA settings, lets them act while they still can: make a new set,
 * or turn 2FA off and set it up again (which takes one more code).
 *
 * A toast, because the sign-in page is left right after: it lives in the app's
 * root layout and stays through the navigation. It holds longer than a
 * confirmation and carries the link, so it can be acted on.
 */
import { toastStore } from '../../stores/toast';

/** How long the notice stays: time to read two sentences and reach the button. */
export const RECOVERY_CODE_SIGN_IN_NOTICE_MS = 20_000;

/** The app's `$t`: this package's `.ts` files cannot import the translations. */
type Translate = (key: string, options?: { values?: Record<string, number> }) => string;

/**
 * Show the notice. `remaining` is `recoveryCodesLeftAfterSignIn(...)` of
 * `@reborn/utils`: null (the sign-in used the authenticator app) shows nothing.
 */
export function showRecoveryCodeSignInNotice(
  remaining: number | null,
  translate: Translate,
  openTwoFactorSettings: () => void
): void {
  if (remaining === null) return;
  toastStore.warning(
    translate('auth.recovery_codes.signed_in_notice', { values: { count: remaining } }),
    {
      description: translate('auth.recovery_codes.signed_in_detail'),
      duration: RECOVERY_CODE_SIGN_IN_NOTICE_MS,
      action: {
        label: translate('auth.recovery_codes.signed_in_action'),
        onClick: openTwoFactorSettings
      }
    }
  );
}
