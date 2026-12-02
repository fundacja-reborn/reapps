/**
 * Overdue-backup reminder for the desktop (Tauri) shell, behind the shell's
 * `backup_reminder_*` commands (`src-tauri/src/backup_reminder.rs`).
 *
 * The phones plan the same reminder through `@capacitor/local-notifications`;
 * `$lib/services/auto-backup/reminder.ts` picks this module on desktop builds.
 * The system delivers the reminder even when the app is closed (macOS:
 * `UNUserNotificationCenter`). The shell owns the identifiers, so the page can
 * only replace or cancel these reminders, never any other notification. The
 * permission and the way to System Settings are shared with re/task
 * (`@reborn/platform/desktop`, `notifications_*` commands).
 *
 * Desktop-only: every caller sits behind `__REBORN_DESKTOP__`.
 */

import { invokeDesktop } from '@reborn/platform/desktop';

/**
 * Replace the pending reminders: `at` in epoch ms (at most two), the same
 * static copy for each. Rejects with the shell's `{ code }` on a bad request.
 */
export async function scheduleDesktopReminders(
  at: number[],
  title: string,
  body: string
): Promise<void> {
  await invokeDesktop<null>('backup_reminder_schedule', { at, title, body });
}

/** Drop the pending reminders. Never rejects. */
export async function cancelDesktopReminders(): Promise<void> {
  try {
    await invokeDesktop<null>('backup_reminder_cancel');
  } catch {
    // Nothing pending can outlive a shell that cannot answer.
  }
}
