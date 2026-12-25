import { describe, expect, it } from 'vitest';
import {
  compactSecondFactorCode,
  isSecondFactorCodeShape,
  isTotpCodeShape,
  secondFactorFieldErrorKey
} from './second-factor-code';

describe('second factor code shape', () => {
  it('takes six digits as a code from the authenticator app', () => {
    expect(isTotpCodeShape('123456')).toBe(true);
    expect(isSecondFactorCodeShape('123456')).toBe(true);
  });

  it('ignores the spaces apps show and people paste', () => {
    expect(compactSecondFactorCode(' 123 456\n')).toBe('123456');
    expect(isTotpCodeShape('123 456')).toBe(true);
    expect(isSecondFactorCodeShape(' abcde-fghij ')).toBe(true);
  });

  it('takes a recovery code with or without its dash, in any case', () => {
    expect(isSecondFactorCodeShape('ABCDE-FGHIJ')).toBe(true);
    expect(isSecondFactorCodeShape('ABCDEFGHIJ')).toBe(true);
    expect(isSecondFactorCodeShape('abcde-fgh23')).toBe(true);
    expect(isTotpCodeShape('ABCDE-FGHIJ')).toBe(false);
  });

  it.each(['', '12345', '1234567', '12345a', 'ABCDE-FGHI', 'ABCDE-FGHIJK', 'ABCDE_FGHIJ'])(
    'rejects %j: neither six digits nor a recovery code',
    (code) => {
      expect(isSecondFactorCodeShape(code)).toBe(false);
    }
  );
});

describe('secondFactorFieldErrorKey', () => {
  it('shows nothing before the form is submitted', () => {
    expect(secondFactorFieldErrorKey('', { attempted: false, rejected: false })).toBeNull();
    expect(secondFactorFieldErrorKey('12', { attempted: false, rejected: false })).toBeNull();
  });

  it('an empty field is required', () => {
    const state = { attempted: true, rejected: false };

    expect(secondFactorFieldErrorKey('', state)).toBe('auth.validation.required');
    expect(secondFactorFieldErrorKey('   ', state)).toBe('auth.validation.required');
  });

  it('a text that cannot be a code is invalid without asking the server', () => {
    expect(secondFactorFieldErrorKey('12345', { attempted: true, rejected: false })).toBe(
      'auth.second_factor.code_invalid'
    );
  });

  it('a well-formed code passes until the server refuses it', () => {
    expect(secondFactorFieldErrorKey('123456', { attempted: true, rejected: false })).toBeNull();
    expect(secondFactorFieldErrorKey('ABCDE-FGHIJ', { attempted: true, rejected: false })).toBeNull();
    expect(secondFactorFieldErrorKey('123456', { attempted: true, rejected: true })).toBe(
      'auth.second_factor.code_invalid'
    );
  });
});
