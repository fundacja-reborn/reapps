/**
 * Locks the desktop reminder facade to the shell's command contract
 * (`src-tauri/src/backup_reminder.rs`): command names and argument keys are
 * plain strings on both sides, so a rename on one side only would surface as
 * reminders that silently never come. The permission is shared with re/task
 * and tested in `@reborn/platform/desktop` (`notifications.spec.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cancelDesktopReminders, scheduleDesktopReminders } from './desktop-backup-reminder';

describe('desktop-backup-reminder', () => {
  const globals = globalThis as { __TAURI__?: unknown };
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    invoke = vi.fn(async () => null);
    globals.__TAURI__ = { core: { invoke } };
  });

  afterEach(() => {
    delete globals.__TAURI__;
  });

  it('sends the times and the copy under the argument names the command takes', async () => {
    await scheduleDesktopReminders([1, 2], 'Title', 'Body');
    expect(invoke).toHaveBeenCalledWith('backup_reminder_schedule', {
      at: [1, 2],
      title: 'Title',
      body: 'Body'
    });
  });

  it('passes a scheduling rejection on to the caller', async () => {
    invoke.mockRejectedValueOnce({ code: 'invalidRequest' });
    await expect(scheduleDesktopReminders([1], 'T', 'B')).rejects.toEqual({
      code: 'invalidRequest'
    });
  });

  it('cancels without ever rejecting', async () => {
    await cancelDesktopReminders();
    expect(invoke).toHaveBeenCalledWith('backup_reminder_cancel', undefined);

    invoke.mockRejectedValueOnce(new Error('ipc down'));
    await expect(cancelDesktopReminders()).resolves.toBeUndefined();
  });
});
