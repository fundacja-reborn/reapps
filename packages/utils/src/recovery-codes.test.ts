import { describe, expect, it } from 'vitest';
import {
  newRecoveryCodesStatus,
  readRecoveryCodesAnswer,
  readRecoveryCodesStatus,
  RECOVERY_CODES_LOW_THRESHOLD,
  recoveryCodesFileContent,
  recoveryCodesFileName,
  recoveryCodesLeftAfterSignIn,
  recoveryCodesLevel,
  twoFactorRowMessage
} from './recovery-codes';

describe('recoveryCodesLevel', () => {
  it.each([
    [0, 'none'],
    [1, 'low'],
    [2, 'low'],
    [3, 'ok'],
    [8, 'ok']
  ] as const)('%i unused codes: %s', (available, level) => {
    expect(recoveryCodesLevel({ available })).toBe(level);
  });

  it('warns while a lost authenticator can still be replaced', () => {
    // Signing in takes one code and turning 2FA off another.
    expect(RECOVERY_CODES_LOW_THRESHOLD).toBeGreaterThanOrEqual(2);
  });
});

describe('recoveryCodesFileContent', () => {
  const text = {
    header: 'Recovery codes for two-factor authentication',
    account: 'Account: anna (re/task and re/notes)',
    generated: 'Generated: 2026-12-29 12:00',
    note: 'Each code works once.'
  };

  it('names the account and the date before the numbered codes', () => {
    expect(recoveryCodesFileContent(text, ['AAAAA-BBBBB', 'CCCCC-DDDDD'])).toBe(
      [
        'Recovery codes for two-factor authentication',
        'Account: anna (re/task and re/notes)',
        'Generated: 2026-12-29 12:00',
        '',
        'Each code works once.',
        '',
        '1. AAAAA-BBBBB',
        '2. CCCCC-DDDDD',
        ''
      ].join('\n')
    );
  });
});

describe('recoveryCodesFileName', () => {
  it('carries the account', () => {
    expect(recoveryCodesFileName('anna.k_1-x')).toBe('reborn-recovery-codes-anna.k_1-x.txt');
  });

  it('drops what a file name cannot hold', () => {
    expect(recoveryCodesFileName('a/b\\c:d e')).toBe('reborn-recovery-codes-abcde.txt');
  });

  it.each([null, undefined, '', '///'])('no usable name (%s): the plain file name', (username) => {
    expect(recoveryCodesFileName(username)).toBe('reborn-recovery-codes.txt');
  });
});

describe('readRecoveryCodesStatus', () => {
  it('reads the set of an account with 2FA on', () => {
    expect(
      readRecoveryCodesStatus({
        total: 8,
        available: 7,
        generatedAt: '2026-12-01T10:00:00.000Z',
        lastUsedAt: null
      })
    ).toEqual({
      total: 8,
      available: 7,
      generatedAt: '2026-12-01T10:00:00.000Z',
      lastUsedAt: null
    });
  });

  it.each([null, undefined, 'x', {}, { total: '8', available: 7 }])(
    'not a set (%j): null',
    (value) => {
      expect(readRecoveryCodesStatus(value)).toBeNull();
    }
  );
});

describe('readRecoveryCodesAnswer', () => {
  it('a new set', () => {
    expect(
      readRecoveryCodesAnswer(200, { success: true, data: { codes: ['AAAAA-BBBBB'], count: 1 } })
    ).toEqual({ ok: true, codes: ['AAAAA-BBBBB'] });
  });

  it.each([
    [400, { success: false, code: 'two_factor_invalid' }, 'code_invalid'],
    [400, { success: false, code: 'two_factor_required' }, 'code_required'],
    [429, { success: false, error: 'Too many attempts' }, 'locked'],
    [409, { success: false, error: 'Recovery codes are being replaced. Try again.' }, 'failed'],
    [500, { success: false, error: 'Internal server error' }, 'failed'],
    [200, { success: true, data: { codes: [] } }, 'failed'],
    [200, { success: true }, 'failed'],
    [502, null, 'failed']
  ] as const)('%i %j: %s', (status, body, reason) => {
    expect(readRecoveryCodesAnswer(status, body)).toEqual({ ok: false, reason });
  });
});

describe('twoFactorRowMessage', () => {
  const codes = (available: number) => ({
    total: 8,
    available,
    generatedAt: '2026-12-01T10:00:00.000Z',
    lastUsedAt: null
  });

  it('status not known: the row keeps its plain description', () => {
    expect(twoFactorRowMessage(null)).toBeNull();
  });

  it('2FA off', () => {
    expect(twoFactorRowMessage({ isEnabled: false, recoveryCodes: null })).toEqual({
      key: 'auth.recovery_codes.row_off'
    });
  });

  it('2FA on with spare codes', () => {
    expect(twoFactorRowMessage({ isEnabled: true, recoveryCodes: codes(7) })).toEqual({
      key: 'auth.recovery_codes.row_on',
      values: { available: 7, total: 8 }
    });
  });

  it('2FA on, codes running out', () => {
    expect(twoFactorRowMessage({ isEnabled: true, recoveryCodes: codes(2) })).toEqual({
      key: 'auth.recovery_codes.row_on_low',
      values: { count: 2 }
    });
  });

  it('2FA on, no unused code', () => {
    expect(twoFactorRowMessage({ isEnabled: true, recoveryCodes: codes(0) })).toEqual({
      key: 'auth.recovery_codes.row_on_none'
    });
  });

  it('2FA on, a server that does not report the codes: the plain description', () => {
    expect(twoFactorRowMessage({ isEnabled: true, recoveryCodes: null })).toBeNull();
  });
});

describe('recoveryCodesLeftAfterSignIn', () => {
  it('a sign-in with a recovery code: the number left', () => {
    expect(
      recoveryCodesLeftAfterSignIn({
        secondFactorMethod: 'recovery_code',
        recoveryCodesRemaining: 6
      })
    ).toBe(6);
    expect(
      recoveryCodesLeftAfterSignIn({
        secondFactorMethod: 'recovery_code',
        recoveryCodesRemaining: 0
      })
    ).toBe(0);
  });

  it.each([
    { secondFactorMethod: 'totp' },
    { secondFactorMethod: 'totp', recoveryCodesRemaining: 6 },
    { secondFactorMethod: 'recovery_code' },
    { recoveryCodesRemaining: 6 },
    {},
    null
  ])('nothing to say (%j)', (data) => {
    expect(recoveryCodesLeftAfterSignIn(data)).toBeNull();
  });
});

describe('newRecoveryCodesStatus', () => {
  const now = new Date('2026-12-29T12:00:00Z');

  it('a set just made: all unused, made now, never used', () => {
    expect(newRecoveryCodesStatus(8, now)).toEqual({
      total: 8,
      available: 8,
      generatedAt: '2026-12-29T12:00:00.000Z',
      lastUsedAt: null
    });
  });

  it('no codes: nothing was made', () => {
    expect(newRecoveryCodesStatus(0, now)).toEqual({
      total: 0,
      available: 0,
      generatedAt: null,
      lastUsedAt: null
    });
  });
});
