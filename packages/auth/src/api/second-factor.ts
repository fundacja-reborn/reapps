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
 *
 * The file also owns what both apps do with a 2FA setup, so its parameters
 * have one source: the TOTP secret and its `otpauth://` address, the set of
 * recovery codes (made, replaced, counted) and the rule for when a new set
 * needs a second factor.
 */
import { createHash, randomBytes } from 'crypto';
import * as OTPAuth from 'otpauth';
import {
  compactSecondFactorCode,
  isTotpCodeShape,
  TWO_FACTOR_INVALID,
  TWO_FACTOR_REQUIRED,
  type RecoveryCodesStatus
} from '@reborn/utils';

/** Longest text taken as a code. A recovery code with its dash is 11. */
export const SECOND_FACTOR_CODE_MAX_LENGTH = 20;

/** Codes of the 30 s before and after the current one are accepted too. */
const TOTP_WINDOW = 1;

/** Recovery codes in one set. */
export const RECOVERY_CODE_COUNT = 8;

/** Name shown next to the account in the authenticator app. */
export const TOTP_ISSUER = 'Reborn Apps';

/**
 * How long after 2FA is turned on an account without codes may still make its
 * first set with the session alone. App versions from before the codes came
 * back with turning 2FA on ask for them in a second request, without a code.
 */
export const FIRST_RECOVERY_CODES_WINDOW_MS = 10 * 60_000;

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
  const totp = totpOf(OTPAuth.Secret.fromBase32(secretBase32));
  return totp.validate({ token, window: TOTP_WINDOW }) !== null;
}

/** The TOTP of a secret: SHA1, 6 digits, 30 s, as authenticator apps expect. */
function totpOf(secret: OTPAuth.Secret, label?: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret
  });
}

/** What a 2FA setup starts with: a new secret and its address for the QR code. */
export interface TotpSetup {
  /** Base32, stored as `TwoFactorAuth.secret_server` and shown for manual entry. */
  secretBase32: string;
  /** `otpauth://totp/...`, the content of the QR code. */
  otpauthUri: string;
  issuer: string;
}

/** A new TOTP secret for `username`. */
export function createTotpSetup(username: string): TotpSetup {
  const secret = new OTPAuth.Secret({ size: 20 });
  return {
    secretBase32: secret.base32,
    otpauthUri: totpOf(secret, username).toString(),
    issuer: TOTP_ISSUER
  };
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

/** Count the rows of an account's recovery codes, as the settings show them. */
export function summarizeRecoveryCodes(
  rows: ReadonlyArray<{ is_used: boolean; created_at: Date; used_at: Date | null }>
): RecoveryCodesStatus {
  let available = 0;
  let generatedAt: Date | null = null;
  let lastUsedAt: Date | null = null;
  for (const row of rows) {
    if (!row.is_used) available++;
    if (!generatedAt || row.created_at < generatedAt) generatedAt = row.created_at;
    if (row.used_at && (!lastUsedAt || row.used_at > lastUsedAt)) lastUsedAt = row.used_at;
  }
  return {
    total: rows.length,
    available,
    generatedAt: generatedAt?.toISOString() ?? null,
    lastUsedAt: lastUsedAt?.toISOString() ?? null
  };
}

/**
 * True when a new set of recovery codes needs a second factor.
 *
 * With 2FA on it always does, or whoever holds the session could mint
 * themselves a second factor. The one exception is an account that has no
 * codes yet and turned 2FA on within the last minutes
 * (`FIRST_RECOVERY_CODES_WINDOW_MS`): the first set of an app version that
 * still asks for it in its own request. Used codes count as codes.
 *
 * Without 2FA nothing checks the codes, so there is nothing to guard.
 */
export function recoveryCodesNeedSecondFactor(input: {
  twoFactorEnabled: boolean;
  /** `TwoFactorAuth.updated_at`: turning 2FA on is the last write to the row. */
  enabledAt: Date | null;
  codeCount: number;
  now?: Date;
}): boolean {
  if (!input.twoFactorEnabled) return false;
  if (input.codeCount > 0) return true;
  if (!input.enabledAt) return true;
  const age = (input.now ?? new Date()).getTime() - input.enabledAt.getTime();
  return age < 0 || age > FIRST_RECOVERY_CODES_WINDOW_MS;
}

/** Another request is replacing the same account's recovery codes right now. */
export class RecoveryCodesBusyError extends Error {
  constructor() {
    super('Recovery codes are being replaced');
    this.name = 'RecoveryCodesBusyError';
  }
}

/** The transaction client `replaceRecoveryCodes` needs. */
export interface RecoveryCodesTx {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  recoveryCode: {
    deleteMany(args: { where: { user_id: string } }): Promise<unknown>;
    createMany(args: {
      data: { user_id: string; code_hash: string; is_used: boolean }[];
    }): Promise<unknown>;
  };
}

/**
 * Replace the account's recovery codes with a new set and return the new codes
 * in clear. Only their hashes are stored, so this is the one moment they exist
 * as text: the caller returns them to the user once.
 *
 * Runs inside the caller's transaction (old set out, new set in, or neither).
 * A transaction-scoped advisory lock makes it one replacement at a time per
 * account: two at once would each delete the old set and add their own, and
 * the account would end with two valid sets. The second one gets
 * `RecoveryCodesBusyError`.
 */
export async function replaceRecoveryCodes(tx: RecoveryCodesTx, userId: string): Promise<string[]> {
  const lockKey = `recovery-codes:${userId}`;
  const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
    SELECT pg_try_advisory_xact_lock(hashtext(${lockKey})) AS locked`;
  if (!lock?.locked) throw new RecoveryCodesBusyError();

  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => generateRecoveryCode());
  await tx.recoveryCode.deleteMany({ where: { user_id: userId } });
  await tx.recoveryCode.createMany({
    data: codes.map((code) => ({
      user_id: userId,
      code_hash: hashRecoveryCode(code),
      is_used: false
    }))
  });
  return codes;
}
