/**
 * The second factor of an account with 2FA on, as text: a 6-digit code from the
 * authenticator app or a single-use recovery code (`XXXXX-XXXXX`).
 *
 * Shared by the server, which decides whether a code is valid
 * (`@reborn/auth/server`, `verifySecondFactor`), and by the settings pages that
 * ask for one, so both read the same answers and the same shape.
 */

/** `code` of the 400 answer when an account with 2FA on sent no code. */
export const TWO_FACTOR_REQUIRED = 'two_factor_required';

/** `code` of the 400 answer when the code sent is wrong, used or expired. */
export const TWO_FACTOR_INVALID = 'two_factor_invalid';

/** Digits of a TOTP code. */
const TOTP_CODE = /^\d{6}$/;

/** A recovery code without its dash: 10 letters and digits. */
const RECOVERY_CODE = /^[A-Za-z0-9]{10}$/;

/**
 * The code as typed, without the spaces and line breaks people paste or type
 * into it (authenticator apps show `123 456`).
 */
export function compactSecondFactorCode(code: string): string {
  return code.replace(/\s/g, '');
}

/** True for six digits: a code from the authenticator app. */
export function isTotpCodeShape(code: string): boolean {
  return TOTP_CODE.test(compactSecondFactorCode(code));
}

/**
 * True when `code` can be a second factor at all: six digits or a recovery
 * code, with or without its dash. A page checks this before sending, so a typo
 * such as five digits does not use up one of the account's few attempts.
 */
export function isSecondFactorCodeShape(code: string): boolean {
  const compact = compactSecondFactorCode(code);
  return TOTP_CODE.test(compact) || RECOVERY_CODE.test(compact.replace(/-/g, ''));
}

/** What the code field of a form has been through. */
export interface SecondFactorFieldState {
  /** The form was submitted while the field was shown. */
  attempted: boolean;
  /** The server answered that this code is wrong. */
  rejected: boolean;
}

/** Translation keys of the errors shown under a code field (namespace `common`). */
export type SecondFactorFieldErrorKey =
  | 'auth.validation.required'
  | 'auth.second_factor.code_invalid';

/**
 * The error to show under a code field, as a translation key, or null. Nothing
 * before the first submit; then an empty field, a text that cannot be a code
 * and a code the server refused each get their text.
 */
export function secondFactorFieldErrorKey(
  code: string,
  state: SecondFactorFieldState
): SecondFactorFieldErrorKey | null {
  if (!state.attempted) return null;
  if (!code.trim()) return 'auth.validation.required';
  if (state.rejected || !isSecondFactorCodeShape(code)) return 'auth.second_factor.code_invalid';
  return null;
}
