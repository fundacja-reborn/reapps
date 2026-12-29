import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The recovery codes of both apps are shown by two shared components. What
// they must keep: errors next to what the user acted on (guideline 02), the
// codes readable in a right-to-left UI, and no way of saving or copying of
// their own (the apps own both: an anchor click on a blob URL does nothing in
// the native shells, and the Android WebView's clipboard API writes nothing).

const read = (name: string) => readFileSync(resolve(__dirname, name), 'utf-8');

/** Each of `marks` must be in `text`, after the one before. */
function expectInOrder(text: string, marks: string[]): void {
  let last = -1;
  for (const mark of marks) {
    const at = text.indexOf(mark, last + 1);
    expect(at, mark).toBeGreaterThan(last);
    last = at;
  }
}

describe('RecoveryCodesCard', () => {
  const card = read('RecoveryCodesCard.svelte');
  const form = card.slice(card.indexOf('<form'), card.indexOf('</form>'));

  it("shows the code's error under the code and a failed request above the buttons", () => {
    expectInOrder(form, [
      'id="recovery-codes-confirm"',
      'error={codeError}',
      '{#if actionError}',
      'type="submit"'
    ]);
  });

  it('does not send a text that cannot be a code', () => {
    expectInOrder(card, [
      'if (codeErrorFor(code, { attempted: true, rejected: false })) {',
      'return;',
      'await generate(code.trim())'
    ]);
  });

  it('warns that the current codes stop working only when there are some', () => {
    expectInOrder(form, [
      '{#if status.available > 0}',
      "$t('auth.recovery_codes.regenerate_warning')"
    ]);
  });

  it('shows dates through the formatter of the app, isolated after their label', () => {
    expect(card).not.toMatch(/toLocale\w*String|new Date\(/);
    expect(card.match(/<bdi dir=\{\$textDirection\}>\{formatDate\(/g)).toHaveLength(2);
  });
});

describe('RecoveryCodesList', () => {
  const list = read('RecoveryCodesList.svelte');

  it('keeps a code in its own order in a right-to-left UI', () => {
    expect(list).toContain('<span class="tracking-widest" dir="ltr">{code}</span>');
  });

  it('leaves saving and copying to the app', () => {
    expect(list).not.toMatch(/navigator\.clipboard|createObjectURL|\.download\s*=/);
    expect(list).toContain('onclick={() => onSave(codes)}');
  });
});

describe('recovery code components', () => {
  const texts = JSON.parse(
    readFileSync(resolve(__dirname, '../../../../i18n/src/translations/common/en.json'), 'utf-8')
  ) as Record<string, unknown>;

  /** The text at a dotted key of the common translations, if there is one. */
  function textAt(key: string): unknown {
    let node: unknown = texts;
    for (const part of key.split('.')) {
      node = node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined;
    }
    return node;
  }

  it.each([
    'RecoveryCodesCard.svelte',
    'RecoveryCodesList.svelte',
    'recovery-code-sign-in-notice.ts'
  ])('%s uses only texts that exist in the common translations', (name) => {
    const keys = [...read(name).matchAll(/(?:\$t|translate)\('([a-z0-9_.]+)'/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(typeof textAt(key), key).toBe('string');
  });
});
