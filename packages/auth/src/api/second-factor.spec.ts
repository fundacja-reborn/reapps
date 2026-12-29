import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';
import * as OTPAuth from 'otpauth';
import {
  createTotpSetup,
  FIRST_RECOVERY_CODES_WINDOW_MS,
  hashRecoveryCode,
  readSecondFactorCode,
  RECOVERY_CODE_COUNT,
  RecoveryCodesBusyError,
  recoveryCodesNeedSecondFactor,
  replaceRecoveryCodes,
  requireSecondFactor,
  summarizeRecoveryCodes,
  verifySecondFactor,
  verifyTotpCode
} from './second-factor';

/**
 * One check for the second factor of an account with 2FA on, behind login 2FA,
 * turning 2FA off, deleting the account and replacing the recovery codes.
 * Codes here are real TOTP codes of a test secret, not a mocked library.
 */

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const USER = 'user-1';
const PERIOD_MS = 30_000;

// A fixed clock, ten seconds into a 30 s period: the codes below cannot cross a
// period boundary between being generated and being checked.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-25T12:00:10Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

function totp() {
  return new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(SECRET)
  });
}

/** The code of the period `offset` steps away from now. */
function codeAt(offset = 0): string {
  return totp().generate({ timestamp: Date.now() + offset * PERIOD_MS });
}

/** Six digits that are none of the codes accepted right now. */
function wrongCode(): string {
  const accepted = new Set([codeAt(-1), codeAt(0), codeAt(1)]);
  let candidate = 0;
  while (accepted.has(String(candidate).padStart(6, '0'))) candidate++;
  return String(candidate).padStart(6, '0');
}

function createLockout(locked = false) {
  return {
    isLocked: vi.fn().mockReturnValue(locked),
    recordFailure: vi.fn(),
    reset: vi.fn(),
    retryAfter: vi.fn().mockReturnValue(locked ? 600 : 0)
  };
}

/** A database with the given recovery codes, each usable once. */
function createDb(codes: string[] = []) {
  const unused = new Set(codes.map((code) => hashRecoveryCode(code)));
  const updateMany = vi.fn(async (args: { where: { code_hash: string } }) => {
    return { count: unused.delete(args.where.code_hash) ? 1 : 0 };
  });
  return { recoveryCode: { updateMany } };
}

function input(overrides: { codes?: string[]; locked?: boolean } = {}) {
  return {
    db: createDb(overrides.codes),
    lockout: createLockout(overrides.locked),
    userId: USER,
    secretServer: SECRET
  };
}

describe('hashRecoveryCode', () => {
  it('hashes the code without its dash, in upper case', () => {
    const expected = createHash('sha256').update('ABCDEFGHIJ').digest('hex');

    expect(hashRecoveryCode('ABCDE-FGHIJ')).toBe(expected);
    expect(hashRecoveryCode('abcde-fghij')).toBe(expected);
    expect(hashRecoveryCode('ABCDEFGHIJ')).toBe(expected);
    expect(hashRecoveryCode(' abcde fghij ')).toBe(expected);
  });
});

describe('verifyTotpCode', () => {
  it('accepts the current code and the ones 30 s before and after', () => {
    expect(verifyTotpCode(SECRET, codeAt(0))).toBe(true);
    expect(verifyTotpCode(SECRET, codeAt(-1))).toBe(true);
    expect(verifyTotpCode(SECRET, codeAt(1))).toBe(true);
  });

  it('rejects a wrong code and a code from further away', () => {
    expect(verifyTotpCode(SECRET, wrongCode())).toBe(false);
    expect(verifyTotpCode(SECRET, codeAt(-2))).toBe(false);
    expect(verifyTotpCode(SECRET, codeAt(2))).toBe(false);
  });

  it('reads a code typed with a space', () => {
    const code = codeAt(0);

    expect(verifyTotpCode(SECRET, `${code.slice(0, 3)} ${code.slice(3)}`)).toBe(true);
  });

  it.each(['', '12345', '1234567', 'abcdef', 'ABCDE-FGHIJ'])(
    'rejects %j without asking the library',
    (code) => {
      expect(verifyTotpCode(SECRET, code)).toBe(false);
    }
  );
});

describe('readSecondFactorCode', () => {
  it('returns the trimmed code', () => {
    expect(readSecondFactorCode(' 123456 ')).toBe('123456');
    expect(readSecondFactorCode('ABCDE-FGHIJ')).toBe('ABCDE-FGHIJ');
  });

  it.each([undefined, null, 123456, '', '   ', 'A'.repeat(21), { code: '123456' }])(
    'returns null for %j',
    (value) => {
      expect(readSecondFactorCode(value)).toBeNull();
    }
  );
});

describe('verifySecondFactor', () => {
  it('accepts a TOTP code, clears the lockout and leaves the recovery codes alone', async () => {
    const args = input({ codes: ['ABCDE-FGHIJ'] });

    const result = await verifySecondFactor({ ...args, code: codeAt(0) });

    expect(result).toEqual({ ok: true, method: 'totp' });
    expect(args.lockout.reset).toHaveBeenCalledWith(USER);
    expect(args.lockout.recordFailure).not.toHaveBeenCalled();
    expect(args.db.recoveryCode.updateMany).not.toHaveBeenCalled();
  });

  it('counts a wrong TOTP code as a failed attempt', async () => {
    const args = input();

    const result = await verifySecondFactor({ ...args, code: wrongCode() });

    expect(result).toEqual({ ok: false, reason: 'invalid' });
    expect(args.lockout.recordFailure).toHaveBeenCalledWith(USER);
    expect(args.lockout.reset).not.toHaveBeenCalled();
  });

  it('accepts an unused recovery code and marks it used in one conditional update', async () => {
    const args = input({ codes: ['ABCDE-FGHIJ'] });

    const result = await verifySecondFactor({ ...args, code: 'abcde-fghij' });

    expect(result).toEqual({ ok: true, method: 'recovery_code' });
    expect(args.db.recoveryCode.updateMany).toHaveBeenCalledWith({
      where: { user_id: USER, code_hash: hashRecoveryCode('ABCDE-FGHIJ'), is_used: false },
      data: { is_used: true, used_at: expect.any(Date) }
    });
    expect(args.lockout.reset).toHaveBeenCalledWith(USER);
  });

  it('a recovery code works once', async () => {
    const args = input({ codes: ['ABCDE-FGHIJ'] });

    const first = await verifySecondFactor({ ...args, code: 'ABCDE-FGHIJ' });
    const second = await verifySecondFactor({ ...args, code: 'ABCDE-FGHIJ' });

    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: false, reason: 'invalid' });
    expect(args.lockout.recordFailure).toHaveBeenCalledTimes(1);
  });

  it('two requests racing with the same recovery code: one passes', async () => {
    const args = input({ codes: ['ABCDE-FGHIJ'] });

    const results = await Promise.all([
      verifySecondFactor({ ...args, code: 'ABCDE-FGHIJ' }),
      verifySecondFactor({ ...args, code: 'ABCDE-FGHIJ' })
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
  });

  it('counts an unknown recovery code as a failed attempt', async () => {
    const args = input({ codes: ['ABCDE-FGHIJ'] });

    const result = await verifySecondFactor({ ...args, code: 'XXXXX-YYYYY' });

    expect(result).toEqual({ ok: false, reason: 'invalid' });
    expect(args.lockout.recordFailure).toHaveBeenCalledWith(USER);
  });

  it('checks nothing while the account is locked, not even a right code', async () => {
    const args = input({ codes: ['ABCDE-FGHIJ'], locked: true });

    const withTotp = await verifySecondFactor({ ...args, code: codeAt(0) });
    const withRecovery = await verifySecondFactor({ ...args, code: 'ABCDE-FGHIJ' });

    expect(withTotp).toEqual({ ok: false, reason: 'locked', retryAfter: 600 });
    expect(withRecovery).toEqual({ ok: false, reason: 'locked', retryAfter: 600 });
    expect(args.db.recoveryCode.updateMany).not.toHaveBeenCalled();
    expect(args.lockout.recordFailure).not.toHaveBeenCalled();
  });
});

describe('requireSecondFactor', () => {
  it('lets a valid code through', async () => {
    expect(await requireSecondFactor({ ...input(), code: codeAt(0) })).toBeNull();
  });

  it.each([undefined, '', '   ', 123456])(
    'no code (%j): 400 two_factor_required, not a failed attempt',
    async (code) => {
      const args = input();

      const rejection = await requireSecondFactor({ ...args, code });

      expect(rejection).toEqual({
        status: 400,
        body: { success: false, error: 'Two-factor code required', code: 'two_factor_required' }
      });
      expect(args.lockout.recordFailure).not.toHaveBeenCalled();
    }
  );

  it('wrong code: 400 two_factor_invalid, counted', async () => {
    const args = input();

    const rejection = await requireSecondFactor({ ...args, code: wrongCode() });

    expect(rejection).toEqual({
      status: 400,
      body: { success: false, error: 'Invalid two-factor code', code: 'two_factor_invalid' }
    });
    expect(args.lockout.recordFailure).toHaveBeenCalledWith(USER);
  });

  it('too many wrong codes: 429 with Retry-After', async () => {
    const rejection = await requireSecondFactor({ ...input({ locked: true }), code: codeAt(0) });

    expect(rejection?.status).toBe(429);
    expect(rejection?.headers).toEqual({ 'Retry-After': '600' });
    expect(rejection?.body.code).toBeUndefined();
  });

  it('never answers 401, which clients take for an expired session', async () => {
    const answers = await Promise.all([
      requireSecondFactor({ ...input(), code: undefined }),
      requireSecondFactor({ ...input(), code: wrongCode() }),
      requireSecondFactor({ ...input({ locked: true }), code: codeAt(0) })
    ]);

    expect(answers.map((answer) => answer?.status)).toEqual([400, 400, 429]);
  });
});

describe('createTotpSetup', () => {
  it('makes a secret whose codes the check accepts', () => {
    const setup = createTotpSetup('anna');

    const code = new OTPAuth.TOTP({
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(setup.secretBase32)
    }).generate();

    expect(verifyTotpCode(setup.secretBase32, code)).toBe(true);
  });

  it('names the account and the issuer in the address of the QR code', () => {
    const setup = createTotpSetup('anna');
    const parsed = OTPAuth.URI.parse(setup.otpauthUri) as OTPAuth.TOTP;

    expect(setup.issuer).toBe('Reborn Apps');
    expect(parsed.issuer).toBe('Reborn Apps');
    expect(parsed.label).toBe('anna');
    expect(parsed.secret.base32).toBe(setup.secretBase32);
    expect([parsed.algorithm, parsed.digits, parsed.period]).toEqual(['SHA1', 6, 30]);
  });

  it('never repeats a secret', () => {
    expect(createTotpSetup('anna').secretBase32).not.toBe(createTotpSetup('anna').secretBase32);
  });
});

describe('summarizeRecoveryCodes', () => {
  const made = new Date('2026-12-01T10:00:00Z');

  it('no rows: nothing to show', () => {
    expect(summarizeRecoveryCodes([])).toEqual({
      total: 0,
      available: 0,
      generatedAt: null,
      lastUsedAt: null
    });
  });

  it('counts unused codes and reports the latest use', () => {
    const status = summarizeRecoveryCodes([
      { is_used: false, created_at: made, used_at: null },
      { is_used: true, created_at: made, used_at: new Date('2026-12-10T08:00:00Z') },
      { is_used: true, created_at: made, used_at: new Date('2026-12-20T08:00:00Z') }
    ]);

    expect(status).toEqual({
      total: 3,
      available: 1,
      generatedAt: '2026-12-01T10:00:00.000Z',
      lastUsedAt: '2026-12-20T08:00:00.000Z'
    });
  });
});

describe('recoveryCodesNeedSecondFactor', () => {
  const now = new Date('2026-12-25T12:00:10Z');
  const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

  it('2FA off: never, nothing checks the codes there', () => {
    expect(
      recoveryCodesNeedSecondFactor({ twoFactorEnabled: false, enabledAt: null, codeCount: 8, now })
    ).toBe(false);
  });

  it('2FA on with codes: always, used codes included', () => {
    expect(
      recoveryCodesNeedSecondFactor({
        twoFactorEnabled: true,
        enabledAt: minutesAgo(1),
        codeCount: 8,
        now
      })
    ).toBe(true);
  });

  it('2FA just turned on, no codes yet: the first set of an older app needs none', () => {
    expect(
      recoveryCodesNeedSecondFactor({
        twoFactorEnabled: true,
        enabledAt: minutesAgo(9),
        codeCount: 0,
        now
      })
    ).toBe(false);
  });

  it('2FA on for longer, still no codes: the session alone no longer mints a set', () => {
    const justPast = new Date(now.getTime() - FIRST_RECOVERY_CODES_WINDOW_MS - 1);
    expect(
      recoveryCodesNeedSecondFactor({ twoFactorEnabled: true, enabledAt: justPast, codeCount: 0, now })
    ).toBe(true);
  });

  it('an unknown or future time of turning 2FA on opens no window', () => {
    expect(
      recoveryCodesNeedSecondFactor({ twoFactorEnabled: true, enabledAt: null, codeCount: 0, now })
    ).toBe(true);
    expect(
      recoveryCodesNeedSecondFactor({
        twoFactorEnabled: true,
        enabledAt: minutesAgo(-5),
        codeCount: 0,
        now
      })
    ).toBe(true);
  });
});

describe('replaceRecoveryCodes', () => {
  function transaction(locked = true) {
    const calls: string[] = [];
    const tx = {
      $queryRaw: vi.fn(async () => {
        calls.push('lock');
        return [{ locked }];
      }),
      recoveryCode: {
        deleteMany: vi.fn(async () => {
          calls.push('delete');
          return { count: 8 };
        }),
        createMany: vi.fn(async () => {
          calls.push('create');
          return { count: 8 };
        })
      }
    };
    // The tagged template of the lock query is typed as Prisma's `$queryRaw`.
    return { tx: tx as unknown as Parameters<typeof replaceRecoveryCodes>[0], spies: tx, calls };
  }

  it('takes the lock, removes the old set, stores the hashes of a new one', async () => {
    const { tx, spies, calls } = transaction();

    const codes = await replaceRecoveryCodes(tx, USER);

    expect(calls).toEqual(['lock', 'delete', 'create']);
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) expect(code).toMatch(/^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
    expect(spies.recoveryCode.deleteMany).toHaveBeenCalledWith({ where: { user_id: USER } });
    expect(spies.recoveryCode.createMany).toHaveBeenCalledWith({
      data: codes.map((code) => ({
        user_id: USER,
        code_hash: hashRecoveryCode(code),
        is_used: false
      }))
    });
  });

  it('keeps the clear text out of what is stored', async () => {
    const { tx, spies } = transaction();

    const codes = await replaceRecoveryCodes(tx, USER);

    const stored = JSON.stringify(spies.recoveryCode.createMany.mock.calls);
    for (const code of codes) {
      expect(stored).not.toContain(code);
      expect(stored).not.toContain(code.replace('-', ''));
    }
  });

  it('locks per account', async () => {
    const { tx, spies } = transaction();

    await replaceRecoveryCodes(tx, USER);

    const [strings, ...values] = spies.$queryRaw.mock.calls[0] as unknown as [string[], ...unknown[]];
    expect(strings.join('?')).toContain('pg_try_advisory_xact_lock');
    expect(values).toEqual([`recovery-codes:${USER}`]);
  });

  it('another replacement in flight: refuses and touches nothing', async () => {
    const { tx, spies } = transaction(false);

    await expect(replaceRecoveryCodes(tx, USER)).rejects.toBeInstanceOf(RecoveryCodesBusyError);

    expect(spies.recoveryCode.deleteMany).not.toHaveBeenCalled();
    expect(spies.recoveryCode.createMany).not.toHaveBeenCalled();
  });
});
