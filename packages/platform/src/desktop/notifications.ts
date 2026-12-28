/**
 * The notification permission of the desktop (Tauri) shell, behind the shared
 * `notifications_*` commands (`packages/desktop-shell/src/notifications.rs`).
 *
 * The system delivers the app's reminders even when the app is closed (macOS:
 * `UNUserNotificationCenter`); each app plans its own through commands of its
 * shell (both apps: the overdue-backup reminder, `./backup-reminder.ts`;
 * re/task: task reminders). This module covers what they share: the
 * permission, the system prompt, and the way to the app's page in System
 * Settings when the user turned notifications off.
 *
 * `unsupported`: no notification center for this build - the bare binary of
 * `cargo tauri dev` (not an app bundle), and Windows until its phase.
 *
 * Desktop-only: every caller sits behind `__REBORN_DESKTOP__`.
 */

import { invokeDesktop, invokeDesktopDialog } from './bridge';

/** The notification permission as the shell reports it. */
export type DesktopNotificationPermission = 'granted' | 'denied' | 'prompt' | 'unsupported';

const PERMISSIONS: readonly DesktopNotificationPermission[] = [
  'granted',
  'denied',
  'prompt',
  'unsupported'
];

function toPermission(value: unknown): DesktopNotificationPermission {
  return PERMISSIONS.includes(value as DesktopNotificationPermission)
    ? (value as DesktopNotificationPermission)
    : 'unsupported';
}

/** The current permission. Never rejects. */
export async function getDesktopNotificationPermission(): Promise<DesktopNotificationPermission> {
  try {
    return toPermission(await invokeDesktop<unknown>('notifications_status'));
  } catch {
    return 'unsupported';
  }
}

/**
 * Ask for the permission if it was never asked, then report it. Never rejects.
 *
 * Counted as a shell dialog: the system prompt may take the focus, which must
 * not read as "left the app" to App Lock (see `invokeDesktopDialog`).
 */
export async function requestDesktopNotificationPermission(): Promise<DesktopNotificationPermission> {
  try {
    return toPermission(await invokeDesktopDialog<unknown>('notifications_request_permission'));
  } catch {
    return 'unsupported';
  }
}

/**
 * Open this app's page in System Settings > Notifications (where notifications
 * turned off for the app are turned back on). Resolves whether it opened.
 * Never rejects.
 */
export async function openDesktopNotificationSettings(): Promise<boolean> {
  try {
    return (await invokeDesktop<unknown>('notifications_open_settings')) === true;
  } catch {
    return false;
  }
}
