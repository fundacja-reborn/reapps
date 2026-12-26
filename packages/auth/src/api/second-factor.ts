/**
 * The second factor of an account with 2FA on: a code from the authenticator
 * app (TOTP) or a single-use recovery code.
 *
 * This is the one place that decides whether a code is valid. Every endpoint
 * that asks for one goes through it: the 2FA step of login, turning 2FA off,
 * deleting the account and replacing the recovery codes. Before, each of them
 * had its own copy, and the copies had drifted apart.
 *
 * What it guarantees:
 *  - One budget of guesses per account. A wrong code counts against the
 *    lockout passed in, and all callers pass the same one (`twoFactorLockout`),
 *    so asking for a code in more places does not multiply the attempts.
 *  - A recovery code works once. It is marked used by a single conditional
 *    update, so two requests racing with the same code cannot both pass.
 *
 * Callers check the password (or the login challenge) first: without it a code
 * can be neither guessed nor used up.
 */
import { createHash, randomBytes } from 'crypto';
import * as OTPAuth from 'otpauth';
import {
  compactSecondFactorCode,
  isTotpCodeShape,
  TWO_FACTOR_INVALID,
  TWO_FACTOR_REQUIRED
} from '@reborn/utils';

/** Longest text taken as a code. A recovery code with its dash is 11. */
export const SECOND_FACTOR_CODE_MAX_LENGTH = 20;

/** Codes of the 30 s before and after the current one are accepted too. */
const TOTP_WINDOW = 1;

/** Recovery codes in one set. */
export const RECOVERY_CODE_COUNT = 8;

/** 31 characters, without the look-alikes I, L, O, 0 and 1. */
const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Characters of a recovery code, shown as `XXXXX-XXXXX`. */
const RECOVERY_CODE_LENGTH = 10;

// Rejection sampling: the largest multiple of the alphabet length that fits in
// a byte. Bytes at or above it are discarded to keep the distribution uniform.
const UNBIASED_BYTE_CEILING =
  Math.floor(256 / RECOVERY_CODE_ALPHABET.length) * RECOVERY_CODE_ALPHABET.length;

/** The Prisma delegate the check needs. */
export interface SecondFactorDb {
  recoveryCode: {
    updateMany: (args: any) => Promise<{ count: number }>;
  };
}

/** Failure counter of the account's second factor (`twoFactorLockout`). */
export interface SecondFactorLockout {
  isLocked(key: string): boolean;
  recordFailure(key: string): void;
  reset(key: string): void;
  retryAfter(key: string): number;
}

export type SecondFactorMethod = 'totp' | 'recovery_code';

export type SecondFactorResult =
  | { ok: true; method: SecondFactorMethod }
  | { ok: false; reason: 'invalid' }
  | { ok: false; reason: 'locked'; retryAfter: number };

export interface SecondFactorInput {
  db: SecondFactorDb;
  lockout: SecondFactorLockout;
  userId: string;
  /** `TwoFactorAuth.secret_server` of the account. */
  secretServer: string;
}

/** A new recovery code, `XXXXX-XXXXX`. Only its hash is stored. */
export function generateRecoveryCode(): string {
  let code = '';
  while (code.length < RECOVERY_CODE_LENGTH) {
    const bytes = randomBytes(RECOVERY_CODE_LENGTH);
    for (let i = 0; i < bytes.length && code.length < RECOVERY_CODE_LENGTH; i++) {
      if (bytes[i] < UNBIASED_BYTE_CEILING) {
        code += RECOVERY_CODE_ALPHABET[bytes[i] % RECOVERY_CODE_ALPHABET.length];
      }
    }
  }
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

/**
 * Hash a recovery code the way it is stored: without dash and spaces, in upper
 * case. Generating and checking both go through here.
 */
export function hashRecoveryCode(code: string): string {
  const normalized = compactSecondFactorCode(code).replace(/-/g, '').toUpperCase();
  return createHash('sha256').update(normalized).digest('hex');
}

/** True when `code` is a current TOTP code of `secretBase32`. */
export function verifyTotpCode(secretBase32: string, code: string): boolean {
  const token = compactSecondFactorCode(code);
  if (!isTotpCodeShape(token)) return false;
  const totp = new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32)
  });
  return totp.validate({ token, window: TOTP_WINDOW }) !== null;
}

/**
 * The code a request carries, trimmed, or null when there is none to check:
 * missing, not a string, empty or longer than any code can be.
 */
export function readSecondFactorCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim();
  if (!code || code.length > SECOND_FACTOR_CODE_MAX_LENGTH) return null;
  return code;
}

/**
 * Check `code` against the account's second factor.
 *
 * Six digits are a TOTP code; anything else is looked up as a recovery code
 * and, when it matches an unused one, marked used. A wrong code counts against
 * `lockout`, a right one clears it; a locked account is not checked at all.
 */
export async function verifySecondFactor(
  input: SecondFactorInput & { code: string }
): Promise<SecondFactorResult> {
  const { db, lockout, userId, secretServer, code } = input;

  if (lockout.isLocked(userId)) {
    return { ok: false, reason: 'locked', retryAfter: lockout.retryAfter(userId) };
  }

  let method: SecondFactorMethod | null = null;
  if (isTotpCodeShape(code)) {
    if (verifyTotpCode(secretServer, code)) method = 'totp';
  } else {
    const used = await db.recoveryCode.updateMany({
      where: { user_id: userId, code_hash: hashRecoveryCode(code), is_used: false },
      data: { is_used: true, used_at: new Date() }
    });
    if (used.count > 0) method = 'recovery_code';
  }

  if (!method) {
    lockout.recordFailure(userId);
    return { ok: false, reason: 'invalid' };
  }
  lockout.reset(userId);
  return { ok: true, method };
}

/** The answer of an endpoint that did not get a valid second factor. */
export interface SecondFactorRejection {
  status: 400 | 429;
  body: {
    success: false;
    /** English text for logs; clients go by `code` and the status. */
    error: string;
    code?: typeof TWO_FACTOR_REQUIRED | typeof TWO_FACTOR_INVALID;
  };
  headers?: Record<string, string>;
}

/**
 * Gate of an endpoint that needs the second factor of an account with 2FA on.
 * Returns null when `code` is valid, otherwise the answer to send:
 *
 *  - no code: 400 `two_factor_required`. Not a failed attempt, the client is
 *    being told to ask for one (a page that could not read the 2FA state, an
 *    app version from before the code was asked for);
 *  - wrong code: 400 `two_factor_invalid`, counted;
 *  - too many wrong codes: 429 with `Retry-After`.
 *
 * Never 401: clients take that for an expired session and start a refresh.
 */
export async function requireSecondFactor(
  input: SecondFactorInput & { code: unknown }
): Promise<SecondFactorRejection | null> {
  const code = readSecondFactorCode(input.code);
  if (code === null) {
    return {
      status: 400,
      body: { success: false, error: 'Two-factor code required', code: TWO_FACTOR_REQUIRED }
    };
  }

  const result = await verifySecondFactor({ ...input, code });
  if (result.ok) return null;

  if (result.reason === 'locked') {
    return {
      status: 429,
      body: { success: false, error: 'Too many attempts. Try again later.' },
      headers: { 'Retry-After': String(result.retryAfter) }
    };
  }
  return {
    status: 400,
    body: { success: false, error: 'Invalid two-factor code', code: TWO_FACTOR_INVALID }
  };
}
