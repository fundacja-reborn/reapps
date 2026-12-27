import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  SIGN_IN_NOTICE_LIFETIME_MS,
  clearSignInNotice,
  leaveSignInNotice,
  readSignInNotice
} from './sign-in-notice';

/**
 * After a password change or an account deletion the user is signed out with a
 * hard redirect; the confirmation toast went with the old page (audit
 * 2026-12-25). The notice crosses the redirect in sessionStorage.
 */
describe('sign-in notice', () => {
  beforeEach(() => sessionStorage.clear());

  it('is empty when nothing was left', () => {
    expect(readSignInNotice()).toBeNull();
  });

  it('survives being read: re/task shows the sign-in page twice on the way out', () => {
    // First by the app's guard (the session is cleared before the device
    // clean-up finishes), then by the hard redirect. The second one is the
    // page the user sees.
    leaveSignInNotice('account_deleted');

    expect(readSignInNotice()).toBe('account_deleted');
    expect(readSignInNotice()).toBe('account_deleted');
  });

  it('is gone once the user acts on the sign-in page', () => {
    leaveSignInNotice('password_changed');

    clearSignInNotice();

    expect(readSignInNotice()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it('keeps the latest notice', () => {
    leaveSignInNotice('password_changed');
    leaveSignInNotice('account_deleted');

    expect(readSignInNotice()).toBe('account_deleted');
  });

  it('ignores and removes a value it does not know', () => {
    sessionStorage.setItem('reborn_sign_in_notice', '<b>hello</b>');

    expect(readSignInNotice()).toBeNull();
    expect(sessionStorage.getItem('reborn_sign_in_notice')).toBeNull();
  });

  it('ignores and removes a known name with an unknown time', () => {
    for (const value of ['account_deleted', 'account_deleted@', 'account_deleted@soon']) {
      sessionStorage.setItem('reborn_sign_in_notice', value);

      expect(readSignInNotice(), value).toBeNull();
      expect(sessionStorage.getItem('reborn_sign_in_notice'), value).toBeNull();
    }
  });
});

/**
 * Regression (smoke test, 2026-12-26): an account was deleted, the tab went
 * to the registration page by its address (none of the three ways out of the
 * sign-in page), a new account was created there and later signed out. The
 * sign-in page said "Your account was deleted, together with all its data."
 */
describe('sign-in notice - holds for the redirect that left it, not for later visits', () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T21:25:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('is still there for the sign-in page a few seconds later', () => {
    leaveSignInNotice('password_changed');

    vi.advanceTimersByTime(8_000);

    expect(readSignInNotice()).toBe('password_changed');
  });

  it('is gone for a sign-in page opened after its lifetime', () => {
    leaveSignInNotice('account_deleted');

    vi.advanceTimersByTime(SIGN_IN_NOTICE_LIFETIME_MS + 1);

    expect(readSignInNotice()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it('is gone when the clock went back past the moment it was left', () => {
    leaveSignInNotice('account_deleted');

    vi.setSystemTime(new Date('2026-12-26T21:00:00Z'));

    expect(readSignInNotice()).toBeNull();
  });

  it('starts its minute again when a new notice is left', () => {
    leaveSignInNotice('password_changed');
    vi.advanceTimersByTime(SIGN_IN_NOTICE_LIFETIME_MS - 1_000);
    leaveSignInNotice('account_deleted');
    vi.advanceTimersByTime(5_000);

    expect(readSignInNotice()).toBe('account_deleted');
  });
});

describe('the sign-in page shows the notice', () => {
  const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf-8');
  const page = read('LoginPage.svelte');

  it('reads it on mount and has a text for every notice', () => {
    expect(page).toContain('signInNotice = readSignInNotice();');
    expect(page).toContain("$t('auth.login.notice_password_changed')");
    expect(page).toContain("$t('auth.login.notice_account_deleted')");
    expect(page).toContain('notice={noticeText}');
  });

  it('clears it on each way out of the page: sign-in, registration, local mode', () => {
    expect(page.match(/clearSignInNotice\(\);/g)).toHaveLength(3);
  });

  it('above the fields, where the user looks on arrival', () => {
    const form = read('LoginForm.svelte');
    const notice = form.indexOf('{#if notice}');
    const firstField = form.indexOf('<Label for="username">');
    expect(notice).toBeGreaterThan(-1);
    expect(firstField).toBeGreaterThan(notice);
  });
});
