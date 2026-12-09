/**
 * The desktop shell's dialog plugin turns `window.confirm` into an `async`
 * function, whose Promise is truthy even when the page may not show the
 * dialog. The guard makes a call throw instead, so `if (!confirm(...)) return;`
 * stops the action rather than going ahead.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { installDesktopConfirmGuard } from './confirm-guard';

const original = globalThis.confirm;

afterEach(() => {
  globalThis.confirm = original;
});

describe('installDesktopConfirmGuard', () => {
  it('replaces the plugin confirm, whose Promise would read as "yes"', () => {
    // What tauri-plugin-dialog installs (src/init-iife.js), with the IPC call
    // refused as it is for a page without dialog permissions.
    const pluginConfirm = async () => {
      throw new Error('dialog.message not allowed');
    };
    globalThis.confirm = pluginConfirm as unknown as typeof confirm;
    // eslint-disable-next-line no-alert -- the call this guard is about
    const pending = confirm('Delete?') as unknown as Promise<boolean>;
    pending.catch(() => undefined);
    expect(Boolean(pending)).toBe(true);

    installDesktopConfirmGuard();

    let deleted = false;
    const deleteAfterAsking = () => {
      // eslint-disable-next-line no-alert -- the call this guard is about
      if (!confirm('Delete?')) return;
      deleted = true;
    };
    expect(deleteAfterAsking).toThrow(/not available in the desktop app/);
    expect(deleted).toBe(false);
  });
});
