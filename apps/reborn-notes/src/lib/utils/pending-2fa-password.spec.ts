// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  PENDING_2FA_PASSWORD_TTL_MS,
  clearPending2faPassword,
  pending2faPasswordExpiresIn,
  readPending2faPassword,
  savePending2faPassword
} from './pending-2fa-password';

const KEY = '2fa_pending_password';
const T0 = 1_800_000_000_000;

afterEach(() => sessionStorage.clear());

describe('pending 2FA password', () => {
  it('hands the password over within the challenge lifetime', () => {
    savePending2faPassword('correct horse', T0);
    expect(readPending2faPassword(T0 + 1000)).toBe('correct horse');
    expect(readPending2faPassword(T0 + PENDING_2FA_PASSWORD_TTL_MS - 1)).toBe('correct horse');
  });

  it('drops the password once the challenge has expired', () => {
    savePending2faPassword('correct horse', T0);
    expect(readPending2faPassword(T0 + PENDING_2FA_PASSWORD_TTL_MS)).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('drops an entry saved in the future (clock moved back)', () => {
    savePending2faPassword('correct horse', T0);
    expect(readPending2faPassword(T0 - 1)).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('drops a plain-string entry left by an older build', () => {
    sessionStorage.setItem(KEY, 'correct horse');
    expect(readPending2faPassword(T0)).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    sessionStorage.setItem(KEY, '12345678');
    expect(readPending2faPassword(T0)).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('reports the time left until expiry', () => {
    expect(pending2faPasswordExpiresIn(T0)).toBeNull();
    savePending2faPassword('correct horse', T0);
    expect(pending2faPasswordExpiresIn(T0 + 60_000)).toBe(PENDING_2FA_PASSWORD_TTL_MS - 60_000);
    expect(pending2faPasswordExpiresIn(T0 + PENDING_2FA_PASSWORD_TTL_MS + 1)).toBe(0);
  });

  it('clears the password', () => {
    savePending2faPassword('correct horse', T0);
    clearPending2faPassword();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(readPending2faPassword(T0)).toBeNull();
  });
});
