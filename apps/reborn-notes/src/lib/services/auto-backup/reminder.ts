/**
 * Overdue-backup reminder of re/notes: a local notification nudging the user
 * to open the app when an automatic backup could not run for too long. Why it
 * exists, when a reminder is planned and the Zero-Knowledge rule (static copy
 * only): `reminders.ts` in `@reborn/backup`. Here: the scheduler of this
 * build and the texts of re/notes.
 *
 * Shells: the phones plan through `@capacitor/local-notifications`, the
 * desktop shell through its own commands (macOS `UNUserNotificationCenter`,
 * `@reborn/platform/desktop`). A desktop build without a notification center
 * reports `unsupported`, and settings then drop the promise of a reminder.
 */

import {
  capacitorReminderScheduler,
  createBackupReminders,
  desktopReminderScheduler,
  type ReminderPermission,
  type ReminderScheduler
} from '@reborn/backup';
import { createLogger } from '@reborn/utils';
import { loadAutoBackupConfig, loadAutoBackupState } from './prefs';

export type { ReminderPermission } from '@reborn/backup';

const logger = createLogger('Notes-AutoBackup-Reminder');

/** The scheduler of this build (a constant ternary, so each build keeps one). */
function loadScheduler(): Promise<ReminderScheduler> {
  return __REBORN_DESKTOP__ ? loadDesktopScheduler() : loadCapacitorScheduler();
}

async function loadCapacitorScheduler(): Promise<ReminderScheduler> {
  // The plugin is taken out of the module inside the scheduler: a Capacitor
  // plugin answers `then` too, so a promise must never resolve to it.
  return capacitorReminderScheduler(await import('@capacitor/local-notifications'));
}

async function loadDesktopScheduler(): Promise<ReminderScheduler> {
  // The permission is the shell's shared one (re/task uses it too).
  return desktopReminderScheduler(await import('@reborn/platform/desktop'));
}

// A constant ternary, so the web bundle keeps none of the planner.
const reminders = __REBORN_NATIVE__
  ? createBackupReminders({
      loadScheduler,
      loadConfig: () => loadAutoBackupConfig(),
      loadState: () => loadAutoBackupState(),
      getLastDataChangeAt: async () => (await import('./watermark')).getLastDataChangeAt(),
      // Static localized copy resolved at schedule time (post-unlock, locale
      // loaded) - the export-import.service pattern for i18n outside components.
      texts: async () => {
        const [{ t }, { get }] = await Promise.all([
          import('$lib/stores/i18n.store'),
          import('svelte/store')
        ]);
        const tFn = get(t);
        return {
          title: tFn('settings_page.backup.reminder_title'),
          body: tFn('settings_page.backup.reminder_body')
        };
      },
      logger
    })
  : null;

/**
 * Re-plan the pending reminders from the current config/state. Idempotent -
 * safe to fire after every backup run. Never throws; missing permission just
 * means no reminders.
 */
export async function syncBackupReminders(): Promise<void> {
  if (!reminders) return;
  await reminders.sync();
}

/** Drop any pending reminders (backup disabled here / logout wipe). */
export async function cancelBackupReminders(): Promise<void> {
  if (!reminders) return;
  await reminders.cancel();
}

/**
 * Ensure the OS notification permission, prompting if still undecided.
 * Called from the settings page when the user enables auto-backup - the one
 * moment the prompt has obvious context. Returns whether reminders can fire;
 * a denial is fine (backups themselves are unaffected).
 */
export async function ensureReminderPermission(): Promise<boolean> {
  if (!reminders) return false;
  return reminders.ensurePermission();
}

/**
 * Whether this build can take the user to the system page where notifications
 * for re/notes are turned back on: macOS (a shell command opens System
 * Settings > Notifications on the app's page) and iOS (the app's page in
 * Settings, `app-settings:`). Android has no such link without another
 * plugin, so there Settings only say where to look.
 */
export async function canOpenNotificationSettings(): Promise<boolean> {
  if (!__REBORN_NATIVE__) return false;
  // One branch per build (a constant ternary is what the bundler folds).
  return __REBORN_DESKTOP__ ? true : isCapacitorIos();
}

/** Open that system page (see {@link canOpenNotificationSettings}). Never throws. */
export async function openNotificationSettings(): Promise<boolean> {
  if (!__REBORN_NATIVE__) return false;
  return __REBORN_DESKTOP__ ? openDesktopSettings() : openIosSettings();
}

async function isCapacitorIos(): Promise<boolean> {
  try {
    const { Capacitor } = await import('@capacitor/core');
    return Capacitor.getPlatform() === 'ios';
  } catch {
    return false;
  }
}

async function openDesktopSettings(): Promise<boolean> {
  const { openDesktopNotificationSettings } = await import('@reborn/platform/desktop');
  return openDesktopNotificationSettings();
}

async function openIosSettings(): Promise<boolean> {
  if (!(await isCapacitorIos())) return false;
  // Capacitor hands a new-window URL to UIApplication.open, and `app-settings:`
  // (UIApplication.openSettingsURLString) opens the app's page in Settings,
  // with Notifications on it.
  window.open('app-settings:', '_blank');
  return true;
}

/**
 * The notification permission as settings should describe it: `granted` - a
 * reminder will come; `prompt` - not asked yet (a new install or build with
 * backup already on), so settings offer to turn notifications on instead of
 * promising a reminder; `denied` - turned off in the system settings, so
 * settings say so and, where possible, open that page
 * ({@link openNotificationSettings}); `unsupported` - web, or a desktop shell
 * without a notification center (the bare dev binary; Windows until its
 * phase). Never throws.
 */
export async function getBackupReminderPermission(): Promise<ReminderPermission> {
  if (!reminders) return 'unsupported';
  return reminders.getPermission();
}
