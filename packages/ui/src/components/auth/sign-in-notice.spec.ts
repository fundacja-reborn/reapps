import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { clearSignInNotice, leaveSignInNotice, readSignInNotice } from './sign-in-notice';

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
