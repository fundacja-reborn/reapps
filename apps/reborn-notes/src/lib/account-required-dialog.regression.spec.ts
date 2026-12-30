import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// In local-only mode an account-only action opens AccountRequiredDialog. The
// dialog had one title, "Sharing needs an account", and the locked "Two-factor
// authentication" and "App Lock" rows in Settings opened it too. The dialog now
// takes a `reason`: share actions ask for the title about sharing, everything
// else gets one that names no feature.

// Same check as re/task's copy of this spec (that app's DOM test environment
// needs __dirname rather than import.meta.url, kept the same here).
const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf-8');

const dialog = read('components/shared/AccountRequiredDialog.svelte');
const settings = read('../routes/settings/+page.svelte');
const texts = (
  JSON.parse(read('../../../../packages/i18n/src/translations/notes/en.json')) as {
    local_mode: Record<string, unknown>;
  }
).local_mode;

/** The object literal of the locked row whose title uses `titleKey`. */
function lockedRow(titleKey: string): string {
  const list = settings.slice(settings.indexOf('const lockedAccountSecurityItems'));
  const at = list.indexOf(titleKey);
  expect(at, titleKey).toBeGreaterThan(-1);
  return list.slice(at, list.indexOf('}', list.indexOf('reason:', at)));
}

describe('account-required dialog in local-only mode', () => {
  it('names no feature unless the caller asks for the sharing title', () => {
    expect(dialog).toContain("reason = 'feature'");
    expect(dialog).toMatch(
      /reason === 'sharing'\s*\?\s*'local_mode\.share_title'\s*:\s*'local_mode\.feature_title'/
    );
  });

  it('the title without a feature name does not mention sharing', () => {
    expect(texts.feature_title).toBe('This feature needs an account');
    expect(texts.share_title).toBe('Sharing needs an account');
  });

  it.each([
    'components/NoteList.svelte',
    'components/layout/IconNav.svelte',
    '../routes/+page.svelte'
  ])('%s: a share action asks for the sharing title', (path) => {
    expect(read(path)).toContain(
      '<AccountRequiredDialog bind:open={accountRequiredOpen} reason="sharing" />'
    );
  });

  it.each(['app_lock.settings_item_title', 'settings_page.security.two_factor'])(
    'Settings: the %s row gets the title without a feature name',
    (titleKey) => {
      expect(lockedRow(titleKey)).toContain("reason: 'feature'");
    }
  );

  it('Settings: the shares row keeps the sharing title', () => {
    expect(lockedRow('share.list.settings_title')).toContain("reason: 'sharing'");
  });

  it('Settings: a locked row opens the dialog with its own reason', () => {
    expect(settings).toContain('onclick={() => openAccountRequired(item.reason)}');
    expect(settings).toContain(
      '<AccountRequiredDialog bind:open={accountRequiredOpen} reason={accountRequiredReason} />'
    );
  });
});
