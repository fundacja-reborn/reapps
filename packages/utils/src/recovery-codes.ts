/**
 * The recovery codes of an account with 2FA on, as the settings pages of both
 * apps show them: how many are left, when that is too few, and the file the
 * user keeps.
 *
 * The codes themselves are made and checked on the server
 * (`@reborn/auth/server`, `second-factor.ts`); the pages only ever see a set
 * once, right after it is made.
 */

import { TWO_FACTOR_INVALID, TWO_FACTOR_REQUIRED } from './second-factor-code';

/** The set of recovery codes of an account (`GET /api/auth/2fa`). */
export interface RecoveryCodesStatus {
  total: number;
  /** Codes not used yet. */
  available: number;
  /** When the set was made (ISO), null without codes. */
  generatedAt: string | null;
  /** When a code of the set was last used (ISO), null when none was. */
  lastUsedAt: string | null;
}

/**
 * At or below this many unused codes the pages suggest a new set.
 *
 * Two, because losing the authenticator app costs two codes: one to sign in
 * and one to turn 2FA off before setting it up again. An account down to one
 * code can still sign in, but can then neither turn 2FA off nor make new codes.
 */
export const RECOVERY_CODES_LOW_THRESHOLD = 2;

/** How the pages treat the number of unused codes. */
export type RecoveryCodesLevel = 'none' | 'low' | 'ok';

/** `none`: no unused code; `low`: time for a new set; `ok` otherwise. */
export function recoveryCodesLevel(
  status: Pick<RecoveryCodesStatus, 'available'>
): RecoveryCodesLevel {
  if (status.available <= 0) return 'none';
  return status.available <= RECOVERY_CODES_LOW_THRESHOLD ? 'low' : 'ok';
}

/**
 * The status of a set the server has just made: its answer carried the codes,
 * so the page knows the counts without asking again. A page that asked again
 * and failed (offline) would lose the one view of the new codes.
 */
export function newRecoveryCodesStatus(count: number, now: Date = new Date()): RecoveryCodesStatus {
  return {
    total: count,
    available: count,
    generatedAt: count > 0 ? now.toISOString() : null,
    lastUsedAt: null
  };
}

/** The parts of the file with the codes, already translated. */
export interface RecoveryCodesFileText {
  /** What the file holds. */
  header: string;
  /** Which account the codes belong to. */
  account: string;
  /** When the set was made. */
  generated: string;
  /** What a code does and how to keep it. */
  note: string;
}

/**
 * The text file a user saves: what it is, whose it is, when it was made, then
 * the numbered codes. One set serves the whole account in both apps, so the
 * file names the account, not the app it was saved from.
 */
export function recoveryCodesFileContent(
  text: RecoveryCodesFileText,
  codes: readonly string[]
): string {
  return [
    text.header,
    text.account,
    text.generated,
    '',
    text.note,
    '',
    ...codes.map((code, index) => `${index + 1}. ${code}`),
    ''
  ].join('\n');
}

/** Characters of a username that are safe in a file name on every system. */
const FILE_NAME_SAFE = /[^A-Za-z0-9._-]/g;

/** Name of the file with the codes: the same in both apps, with the account. */
export function recoveryCodesFileName(username: string | null | undefined): string {
  const account = (username ?? '').replace(FILE_NAME_SAFE, '').slice(0, 50);
  return account ? `reborn-recovery-codes-${account}.txt` : 'reborn-recovery-codes.txt';
}

/** `recoveryCodes` of `GET /api/auth/2fa`: the set, or null when it is not one. */
export function readRecoveryCodesStatus(value: unknown): RecoveryCodesStatus | null {
  if (!value || typeof value !== 'object') return null;
  const { total, available, generatedAt, lastUsedAt } = value as Record<string, unknown>;
  if (typeof total !== 'number' || typeof available !== 'number') return null;
  return {
    total,
    available,
    generatedAt: typeof generatedAt === 'string' ? generatedAt : null,
    lastUsedAt: typeof lastUsedAt === 'string' ? lastUsedAt : null
  };
}

/** What asking the server for a new set of codes came to. */
export type RecoveryCodesAnswer =
  | { ok: true; codes: string[] }
  | { ok: false; reason: 'code_required' | 'code_invalid' | 'locked' | 'failed' };

/**
 * Read the answer of `POST /api/auth/recovery-codes`. The server's `error` is
 * English text for logs and is never shown: the page gets the reason and picks
 * its own words.
 */
export function readRecoveryCodesAnswer(status: number, body: unknown): RecoveryCodesAnswer {
  const answer = (body && typeof body === 'object' ? body : {}) as {
    success?: unknown;
    code?: unknown;
    data?: { codes?: unknown };
  };
  const codes = answer.data?.codes;
  if (
    answer.success === true &&
    Array.isArray(codes) &&
    codes.length > 0 &&
    codes.every((code) => typeof code === 'string')
  ) {
    return { ok: true, codes: codes as string[] };
  }
  if (answer.code === TWO_FACTOR_INVALID) return { ok: false, reason: 'code_invalid' };
  if (answer.code === TWO_FACTOR_REQUIRED) return { ok: false, reason: 'code_required' };
  return { ok: false, reason: status === 429 ? 'locked' : 'failed' };
}

/** A message of the `common` texts: its key and the numbers it takes. */
export interface RecoveryCodesMessage {
  key: string;
  values?: Record<string, number>;
}

/**
 * What the 2FA row of the settings list says under its title: off, or on with
 * the state of the recovery codes, so a set that is running out shows before
 * the user needs it. Null (the status is not known: still loading, offline, a
 * failed request) leaves the row with its plain description.
 */
export function twoFactorRowMessage(
  state: { isEnabled: boolean; recoveryCodes: RecoveryCodesStatus | null } | null
): RecoveryCodesMessage | null {
  if (!state) return null;
  if (!state.isEnabled) return { key: 'auth.recovery_codes.row_off' };
  const codes = state.recoveryCodes;
  if (!codes) return null;
  switch (recoveryCodesLevel(codes)) {
    case 'none':
      return { key: 'auth.recovery_codes.row_on_none' };
    case 'low':
      return { key: 'auth.recovery_codes.row_on_low', values: { count: codes.available } };
    default:
      return {
        key: 'auth.recovery_codes.row_on',
        values: { available: codes.available, total: codes.total }
      };
  }
}

/**
 * How many recovery codes are left after a sign-in that used one
 * (`POST /api/auth/2fa/verify`), or null when the sign-in used the
 * authenticator app or the server sent no number.
 */
export function recoveryCodesLeftAfterSignIn(data: unknown): number | null {
  if (!data || typeof data !== 'object') return null;
  const { secondFactorMethod, recoveryCodesRemaining } = data as Record<string, unknown>;
  if (secondFactorMethod !== 'recovery_code') return null;
  return typeof recoveryCodesRemaining === 'number' && recoveryCodesRemaining >= 0
    ? recoveryCodesRemaining
    : null;
}
