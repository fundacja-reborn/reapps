/**
 * Overdue-backup reminder: a local notification nudging the user to open the
 * app when an automatic backup could not run for too long. Backups execute
 * only on app open/resume (guideline 71 - true background execution is not
 * viable in a Capacitor WebView), so a user who stops opening the app silently
 * stops getting backups; this is the mitigation, same pattern Proton Drive
 * uses on iOS (a scheduled "open the app" notification, not background work).
 *
 * Mechanics: after every backup run (and every toggle change) the pending
 * reminders are re-planned - one nudge ~2h past the due point and a second
 * one ~a week later for long absences. A reminder is only planned while
 * there is actually something unbacked (`lastDataChangeAt` newer than
 * `lastBackupAt`): the skip-if-unchanged gate freezes `lastBackupAt` for a
 * user who merely READS notes, and nagging them to open an app that would
 * then do nothing is noise. Any future data change necessarily happens with
 * the app open, which reruns the backup and re-plans - so no reminder is
 * ever missed by cancelling here.
 *
 * Zero-Knowledge: the notification carries only static localized copy -
 * never note data, filenames or timestamps derived from content.
 *
 * Shells: the phones plan through `@capacitor/local-notifications`, the
 * desktop shell through its own commands (macOS `UNUserNotificationCenter`,
 * `$lib/utils/desktop-backup-reminder.ts`, the permission from
 * `@reborn/platform/desktop`). Both are delivered by the system
 * while the app is closed. A desktop build without a notification center
 * reports `unsupported`, and settings then drop the promise of a reminder;
 * with notifications turned off in the system they say so instead.
 *
 * Best-effort by design: requires OS notification permission (requested from
 * the settings page when enabling); on Android 12+ exact alarms are NOT
 * requested - the plugin transparently falls back to inexact scheduling,
 * which is plenty for a "sometime after it became overdue" nudge.
 */

import { createLogger } from '@reborn/utils';
import { loadAutoBackupConfig, loadAutoBackupState } from './prefs';

const logger = createLogger('Notes-AutoBackup-Reminder');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Fixed notification ids so re-planning replaces instead of accumulating. */
export const BACKUP_REMINDER_IDS = [841_001, 841_002] as const;

/** How long past the cadence point a backup counts as overdue. */
const OVERDUE_GRACE_MS = 2 * HOUR_MS;
/** Minimum lead so a reminder never fires right under the user's fingers. */
const MIN_LEAD_MS = 1 * HOUR_MS;
/** Gap between the first nudge and the long-absence follow-up. */
const FOLLOW_UP_GAP_MS = 6 * DAY_MS;

export interface BackupReminderPlan {
  id: number;
  /** Epoch ms to fire at. */
  at: number;
}

/**
 * Pure scheduling decision (testable under vitest, where the native executor
 * below is dead code): [] = nothing to remind about, cancel any pending.
 */
export function planBackupReminders(args: {
  enabled: boolean;
  /** A write destination exists (folder picked). */
  configured: boolean;
  lastBackupAt: number | null;
  /** Newest data change (the backup watermark); null = no data at all. */
  lastDataChangeAt: number | null;
  intervalHours: number;
  now: number;
}): BackupReminderPlan[] {
  if (!args.enabled || !args.configured) return [];
  // Remind only while something is actually unbacked. With no data there is
  // nothing to back up; with lastBackupAt covering the newest change, the
  // next change happens in-app and re-plans - see the module doc.
  const unbacked =
    args.lastDataChangeAt !== null &&
    (args.lastBackupAt === null || args.lastDataChangeAt > args.lastBackupAt);
  if (!unbacked) return [];
  // No backup yet: measure from now - the first run happens on this very
  // open, and if it fails the next successful run resets the clock anyway.
  const base = args.lastBackupAt ?? args.now;
  const overdueAt = base + args.intervalHours * HOUR_MS + OVERDUE_GRACE_MS;
  const first = Math.max(overdueAt, args.now + MIN_LEAD_MS);
  return [
    { id: BACKUP_REMINDER_IDS[0], at: first },
    { id: BACKUP_REMINDER_IDS[1], at: first + FOLLOW_UP_GAP_MS }
  ];
}

/** The OS notification permission, `unsupported` where no scheduler exists. */
export type ReminderPermission = 'granted' | 'denied' | 'prompt' | 'unsupported';

/**
 * What a shell offers to plan the reminders: the Capacitor plugin on the
 * phones, the shell's own commands on desktop
 * (`$lib/utils/desktop-backup-reminder.ts`).
 */
interface ReminderScheduler {
  permission(): Promise<ReminderPermission>;
  requestPermission(): Promise<ReminderPermission>;
  cancel(): Promise<void>;
  schedule(plan: BackupReminderPlan[], title: string, body: string): Promise<void>;
}

/** The scheduler of this build (a constant ternary, so each build keeps one). */
function loadScheduler(): Promise<ReminderScheduler> {
  return __REBORN_DESKTOP__ ? loadDesktopScheduler() : loadCapacitorScheduler();
}

async function loadCapacitorScheduler(): Promise<ReminderScheduler> {
  const { LocalNotifications } = await import('@capacitor/local-notifications');
  // `prompt-with-rationale` (Android) is still "not decided yet".
  const toPermission = (display: string): ReminderPermission =>
    display === 'granted' || display === 'denied' ? display : 'prompt';
  return {
    permission: async () => toPermission((await LocalNotifications.checkPermissions()).display),
    requestPermission: async () =>
      toPermission((await LocalNotifications.requestPermissions()).display),
    cancel: async () => {
      await LocalNotifications.cancel({
        notifications: BACKUP_REMINDER_IDS.map((id) => ({ id }))
      });
    },
    schedule: async (plan, title, body) => {
      await LocalNotifications.schedule({
        notifications: plan.map((p) => ({
          id: p.id,
          title,
          body,
          schedule: { at: new Date(p.at), allowWhileIdle: true }
        }))
      });
    }
  };
}

async function loadDesktopScheduler(): Promise<ReminderScheduler> {
  const [shell, desktop] = await Promise.all([
    import('$lib/utils/desktop-backup-reminder'),
    import('@reborn/platform/desktop')
  ]);
  return {
    // The permission is the shell's shared one (re/task uses it too).
    permission: desktop.getDesktopNotificationPermission,
    requestPermission: desktop.requestDesktopNotificationPermission,
    cancel: shell.cancelDesktopReminders,
    // The shell owns the identifiers; it only needs the times, in plan order.
    schedule: (plan, title, body) =>
      shell.scheduleDesktopReminders(
        plan.map((p) => p.at),
        title,
        body
      )
  };
}

/**
 * Re-plan the pending reminders from the current config/state. Cancel-then-
 * schedule with fixed ids keeps this idempotent - safe to fire after every
 * backup run. Never throws; missing permission just means no reminders.
 */
export async function syncBackupReminders(): Promise<void> {
  if (!__REBORN_NATIVE__) return;
  try {
    const config = loadAutoBackupConfig();
    const state = loadAutoBackupState();
    const { getLastDataChangeAt } = await import('./watermark');
    const lastDataChangeAt = await getLastDataChangeAt();
    const plan = planBackupReminders({
      enabled: config.enabled,
      configured: Boolean(config.folderBookmark),
      // State/watermark keep ISO strings; the planner works in epoch ms.
      lastBackupAt: state.lastBackupAt ? Date.parse(state.lastBackupAt) : null,
      lastDataChangeAt: lastDataChangeAt ? Date.parse(lastDataChangeAt) : null,
      intervalHours: config.intervalHours,
      now: Date.now()
    });

    const scheduler = await loadScheduler();
    await scheduler.cancel();
    if (plan.length === 0) return;
    if ((await scheduler.permission()) !== 'granted') return;

    // Static localized copy resolved at schedule time (post-unlock, locale
    // loaded) - the export-import.service pattern for i18n outside components.
    const [{ t }, { get }] = await Promise.all([
      import('$lib/stores/i18n.store'),
      import('svelte/store')
    ]);
    const tFn = get(t);
    await scheduler.schedule(
      plan,
      tFn('settings_page.backup.reminder_title'),
      tFn('settings_page.backup.reminder_body')
    );
  } catch (err) {
    logger.warn('Failed to (re)schedule backup reminders:', err);
  }
}

/** Drop any pending reminders (backup disabled here / logout wipe). */
export async function cancelBackupReminders(): Promise<void> {
  if (!__REBORN_NATIVE__) return;
  try {
    await (await loadScheduler()).cancel();
  } catch (err) {
    logger.warn('Failed to cancel backup reminders:', err);
  }
}

/**
 * Ensure the OS notification permission, prompting if still undecided.
 * Called from the settings page when the user enables auto-backup - the one
 * moment the prompt has obvious context. Returns whether reminders can fire;
 * a denial is fine (backups themselves are unaffected).
 */
export async function ensureReminderPermission(): Promise<boolean> {
  if (!__REBORN_NATIVE__) return false;
  try {
    const scheduler = await loadScheduler();
    const current = await scheduler.permission();
    if (current !== 'prompt') return current === 'granted';
    return (await scheduler.requestPermission()) === 'granted';
  } catch (err) {
    logger.warn('Notification permission check failed:', err);
    return false;
  }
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
  if (!__REBORN_NATIVE__) return 'unsupported';
  try {
    return await (await loadScheduler()).permission();
  } catch {
    return 'unsupported';
  }
}
