/**
 * What the recovery code components show and get back. The shapes match
 * `RecoveryCodesStatus`, `RecoveryCodesLevel` and `RecoveryCodesAnswer` of
 * `@reborn/utils`, where the logic lives; this package does not depend on it,
 * so the pages pass the values in.
 */

/** The set of recovery codes of an account. */
export interface RecoveryCodesView {
  total: number;
  /** Codes not used yet. */
  available: number;
  /** When the set was made (ISO), null without codes. */
  generatedAt: string | null;
  /** When a code of the set was last used (ISO), null when none was. */
  lastUsedAt: string | null;
}

/** `none`: no unused code; `low`: time for a new set; `ok` otherwise. */
export type RecoveryCodesLevelView = 'none' | 'low' | 'ok';

/** What asking the server for a new set came to. */
export type RecoveryCodesAnswerView =
  | { ok: true; codes: string[] }
  | { ok: false; reason: 'code_required' | 'code_invalid' | 'locked' | 'failed' };

/** What the code field of a form has been through. */
export interface RecoveryCodesFieldState {
  attempted: boolean;
  rejected: boolean;
}
