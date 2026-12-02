/**
 * Locks the desktop notification permission to the shell's command contract
 * (`packages/desktop-shell/src/notifications.rs`): command names and the
 * permission words are plain strings on both sides, so a rename on one side
 * only would surface as reminders that silently never come.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isShellDialogOpen } from './bridge';
import {
  getDesktopNotificationPermission,
  openDesktopNotificationSettings,
  requestDesktopNotificationPermission
} from './notifications';

describe('desktop notifications', () => {
  const globals = globalThis as { __TAURI__?: unknown };
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    invoke = vi.fn(async () => null);
    globals.__TAURI__ = { core: { invoke } };
  });

  afterEach(() => {
    delete globals.__TAURI__;
  });

  it('reads the permission words the shell sends', async () => {
    for (const word of ['granted', 'denied', 'prompt', 'unsupported']) {
      invoke.mockResolvedValueOnce(word);
      await expect(getDesktopNotificationPermission()).resolves.toBe(word);
    }
    expect(invoke).toHaveBeenCalledWith('notifications_status', undefined);
  });

  it('treats an unknown answer, a failure or a missing bridge as unsupported', async () => {
    invoke.mockResolvedValueOnce('maybe');
    await expect(getDesktopNotificationPermission()).resolves.toBe('unsupported');

    invoke.mockRejectedValueOnce(new Error('ipc down'));
    await expect(getDesktopNotificationPermission()).resolves.toBe('unsupported');

    delete globals.__TAURI__;
    await expect(getDesktopNotificationPermission()).resolves.toBe('unsupported');
    await expect(requestDesktopNotificationPermission()).resolves.toBe('unsupported');
  });

  it('asks for the permission as a shell dialog', async () => {
    let openDuringCall = false;
    invoke.mockImplementationOnce(async () => {
      openDuringCall = isShellDialogOpen();
      return 'granted';
    });

    await expect(requestDesktopNotificationPermission()).resolves.toBe('granted');
    expect(invoke).toHaveBeenCalledWith('notifications_request_permission', undefined);
    expect(openDuringCall).toBe(true);
    expect(isShellDialogOpen()).toBe(false);
  });

  it('opens the notification settings and reports whether it did', async () => {
    invoke.mockResolvedValueOnce(true);
    await expect(openDesktopNotificationSettings()).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith('notifications_open_settings', undefined);

    invoke.mockResolvedValueOnce(false);
    await expect(openDesktopNotificationSettings()).resolves.toBe(false);
    invoke.mockRejectedValueOnce(new Error('ipc down'));
    await expect(openDesktopNotificationSettings()).resolves.toBe(false);
  });
});
