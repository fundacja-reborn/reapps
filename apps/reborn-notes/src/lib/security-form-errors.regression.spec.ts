import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The security settings forms show each error next to what the user acted on
// (guideline 02, "Komunikaty błędów w formularzach"): a field's error under the
// field, an action's error right above its buttons, and at the top of the page
// only an error nobody clicked for (a failed load). Before, every error went to
// one banner at the top - out of view on a phone, so "Turn off 2FA" with an
// empty password looked like a button that did nothing - and some of them were
// the server's English text or English hardcoded in the page.

// Same check as re/task's copy of this spec (that app's DOM test environment
// needs __dirname rather than import.meta.url, kept the same here).
const read = (page: string) =>
  readFileSync(resolve(__dirname, `../routes/settings/security/${page}/+page.svelte`), 'utf-8');

const PAGES = ['two-factor', 'password', 'delete-account', 'passcode', 'recovery-codes'];

/** The markup from `start` to the end of the form it is in. */
function formFrom(source: string, start: string): string {
  const from = source.indexOf(start);
  expect(from, start).toBeGreaterThan(-1);
  return source.slice(from, source.indexOf('</form>', from));
}

/** Each of `marks` must be in `text`, after the one before. */
function expectInOrder(text: string, marks: string[]): void {
  let last = -1;
  for (const mark of marks) {
    const at = text.indexOf(mark, last + 1);
    expect(at, mark).toBeGreaterThan(last);
    last = at;
  }
}

/** Error blocks rendered between the page title and the first card. */
function topErrors(source: string): string[] {
  const top = source.slice(source.indexOf('<SettingsLayout'), source.indexOf('<Card'));
  return [...top.matchAll(/\{#if (\w*[eE]rror)\}/g)].map((m) => m[1]);
}

describe('security form errors', () => {
  it.each(PAGES)("%s never shows the server's own error text", (page) => {
    expect(read(page)).not.toMatch(/data\.error\s*(\|\||\?\?)/);
  });

  it.each(PAGES)('%s has no error text hardcoded in the page', (page) => {
    expect(read(page)).not.toMatch(/\b\w*[eE]rror\s*=\s*['"`]/);
  });

  it('2FA: only the status load error at the top', () => {
    expect(topErrors(read('two-factor'))).toEqual(['statusError']);
  });

  it('2FA: setup error above the enable button', () => {
    const page = read('two-factor');
    const card = page.slice(
      page.indexOf("{:else if step === 'status'}"),
      page.indexOf("{:else if step === 'setup'}")
    );
    expectInOrder(card, ['{#if setupError}', 'onclick={startSetup}']);
  });

  it('2FA: code error under the code, action error above the buttons', () => {
    expectInOrder(formFrom(read('two-factor'), 'verifyAndEnable();'), [
      'id="verification-code"',
      '{#if codeError}',
      '{#if verifyError}',
      'type="submit"'
    ]);
  });

  it('2FA: password and code errors under their fields, action error above the buttons', () => {
    expectInOrder(formFrom(read('two-factor'), 'disable2FA();'), [
      'id="disable-password"',
      '{#if disablePasswordError}',
      'id="disable-code"',
      'error={disableCodeError}',
      '{#if disableError}',
      'type="submit"'
    ]);
  });

  it('2FA: an empty password is "Required", like the other forms', () => {
    expect(read('two-factor')).toMatch(
      /if \(!disablePassword\) return \$t\('auth\.validation\.required'\)/
    );
  });

  it('change password: wrong current password under its field, other errors above the button', () => {
    const page = read('password');
    expect(topErrors(page)).toEqual([]);
    expectInOrder(formFrom(page, '<form'), [
      'id="current-password"',
      '{#if currentPasswordError}',
      '{#if submitError}',
      'type="submit"'
    ]);
  });

  it('delete account: wrong password and code under their fields, other errors above the button', () => {
    const page = read('delete-account');
    expect(topErrors(page)).toEqual([]);
    expectInOrder(formFrom(page, '<form'), [
      'id="confirm-password"',
      '{#if passwordError}',
      '{#if needsCode}',
      'id="confirm-code"',
      'error={codeError}',
      '{#if submitError}',
      'type="submit"'
    ]);
  });

  it('passcode: wrong current passcode under its field, a failed save above the button', () => {
    const page = read('passcode');
    expect(topErrors(page)).toEqual([]);
    expectInOrder(formFrom(page, '<form'), [
      'id="current-passcode"',
      '{#if currentError}',
      '{#if saveError}',
      'type="submit"'
    ]);
  });

  it('recovery codes: a failed load at the top, a failed generate above its button', () => {
    const page = read('recovery-codes');
    expect(topErrors(page)).toEqual(['loadError']);
    // The first set: one button, its error right above it.
    expectInOrder(page, ['{@render generateFailure()}', 'onclick={generateCodes}']);
    // Replacing a set: the code's error under the code, the rest above the buttons.
    expectInOrder(formFrom(page, 'generateCodes();'), [
      '{#if needsCode}',
      'id="regenerate-code"',
      'error={codeError}',
      '{@render generateFailure()}',
      'type="submit"'
    ]);
  });

  // The second factor (2FA off, delete account, new recovery codes): the page
  // goes by the answer's `code`, never by its English text, and a text that
  // cannot be a code is stopped before it uses up an attempt.
  it.each(['two-factor', 'delete-account', 'recovery-codes'])(
    '%s reads the second factor answers by their code',
    (name) => {
      const page = read(name);
      expect(page).toMatch(/data\.code === TWO_FACTOR_INVALID/);
      expect(page).toMatch(/data\.code === TWO_FACTOR_REQUIRED/);
      expect(page).toMatch(/secondFactorFieldErrorKey\(\w+, \{ attempted: true, rejected: false \}\)/);
    }
  );

  it.each(['delete-account', 'recovery-codes'])(
    '%s shows the code field when the server asks for it, without an error',
    (name) => {
      const page = read(name);
      const asked = page.slice(page.indexOf('data.code === TWO_FACTOR_REQUIRED'));
      expect(asked.slice(0, asked.indexOf('} else if'))).toMatch(/codeAttempted = false;/);
    }
  );
});
