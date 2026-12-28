/**
 * Overdue-backup reminder: a local notification nudging the user to open the
 * app when an automatic backup could not run for too long. Backups execute
 * only on app open / resume (true background execution is not viable in a
 * Capacitor WebView), so a user who stops opening the app silently stops
 * getting backups; this is the mitigation, same pattern Proton Drive uses on
 * iOS (a scheduled "open the app" notification, not background work).
 *
 * Mechanics: after every backup run (and every toggle change) the pending
 * reminders are re-planned - one nudge ~2h past the due point and a second
 * one ~a week later for long absences. A reminder is only planned while
 * there is actually something unbacked (`lastDataChangeAt` newer than
 * `lastBackupAt`): the skip-if-unchanged gate freezes `lastBackupAt` for a
 * user who merely READS their data, and nagging them to open an app that
 * would then do nothing is noise. Any future data change necessarily happens
 * with the app open, which reruns the backup and re-plans - so no reminder is
 * ever missed by cancelling here.
 *
 * Zero-Knowledge: the notification carries only static localized copy -
 * never user data, filenames or timestamps derived from content.
 *
 * Shells: the phones plan through `@capacitor/local-notifications`
 * ({@link capacitorReminderScheduler}), the desktop shell through its own
 * commands (macOS `UNUserNotificationCenter`, {@link desktopReminderScheduler}).
 * Both are delivered by the system while the app is closed. A desktop build
 * without a notification center reports `unsupported`, and settings then drop
 * the promise of a reminder; with notifications turned off in the system they
 * say so instead. This package stays platform-free: the app hands in the
 * loaded plugin module / shell functions.
 *
 * Best-effort by design: requires OS notification permission (requested from
 * the settings page when enabling); on Android 12+ exact alarms are NOT
 * requested for it - the plugin transparently falls back to inexact
 * scheduling, which is plenty for a "sometime after it became overdue" nudge.
 */

import type { AutoBackupState } from './auto-backup-runner';
import type { BackupLogger } from './phrase-sync';
import type { FolderAutoBackupConfig } from './prefs';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Fixed notification ids so re-planning replaces instead of accumulating. */
export const BACKUP_REMINDER_IDS = [841_001, 841_002] as const;

/** Whether a local-notification id is one of the backup reminders. */
export function isBackupReminderId(id: number): boolean {
  return (BACKUP_REMINDER_IDS as readonly number[]).includes(id);
}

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
 * Pure scheduling decision: [] = nothing to remind about, cancel any pending.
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

/** What a shell offers to plan the reminders. */
export interface ReminderScheduler {
  permission(): Promise<ReminderPermission>;
  requestPermission(): Promise<ReminderPermission>;
  cancel(): Promise<void>;
  schedule(plan: BackupReminderPlan[], title: string, body: string): Promise<void>;
}

/** The part of `@capacitor/local-notifications` the reminder uses. */
export interface LocalNotificationsLike {
  checkPermissions(): Promise<{ display: string }>;
  requestPermissions(): Promise<{ display: string }>;
  cancel(options: { notifications: Array<{ id: number }> }): Promise<void>;
  schedule(options: {
    notifications: Array<{
      id: number;
      title: string;
      body: string;
      schedule: { at: Date; allowWhileIdle: boolean };
    }>;
  }): Promise<unknown>;
}

/**
 * The phones' scheduler. Takes the loaded plugin MODULE, never the plugin
 * itself: a Capacitor plugin is a Proxy that answers `then` too, so a promise
 * must never resolve to it (the await would hang).
 */
export function capacitorReminderScheduler(module: {
  LocalNotifications: LocalNotificationsLike;
}): ReminderScheduler {
  const { LocalNotifications } = module;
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

/** The desktop shell's side of the reminder (`@reborn/platform/desktop`). */
export interface DesktopReminderShell {
  getDesktopNotificationPermission(): Promise<ReminderPermission>;
  requestDesktopNotificationPermission(): Promise<ReminderPermission>;
  cancelDesktopBackupReminders(): Promise<void>;
  scheduleDesktopBackupReminders(at: number[], title: string, body: string): Promise<void>;
}

/** The desktop scheduler: the shell owns the identifiers, the page the times. */
export function desktopReminderScheduler(shell: DesktopReminderShell): ReminderScheduler {
  return {
    permission: shell.getDesktopNotificationPermission,
    requestPermission: shell.requestDesktopNotificationPermission,
    cancel: shell.cancelDesktopBackupReminders,
    // The shell only needs the times, in plan order.
    schedule: (plan, title, body) =>
      shell.scheduleDesktopBackupReminders(
        plan.map((p) => p.at),
        title,
        body
      )
  };
}

export interface BackupReminders {
  /**
   * Re-plan the pending reminders from the current config / state.
   * Cancel-then-schedule with fixed ids keeps this idempotent - safe to fire
   * after every backup run. Never throws; missing permission just means no
   * reminders.
   */
  sync(): Promise<void>;
  /** Drop any pending reminders (backup disabled here / logout wipe). Never throws. */
  cancel(): Promise<void>;
  /**
   * Ensure the OS notification permission, prompting if still undecided.
   * Called from the settings page when the user enables auto-backup - the one
   * moment the prompt has obvious context. Returns whether reminders can
   * fire; a denial is fine (backups themselves are unaffected).
   */
  ensurePermission(): Promise<boolean>;
  /**
   * The notification permission as settings should describe it: `granted` -
   * a reminder will come; `prompt` - not asked yet (a new install or build
   * with backup already on), so settings offer to turn notifications on
   * instead of promising a reminder; `denied` - turned off in the system
   * settings; `unsupported` - a shell without a notification center. Never
   * throws.
   */
  getPermission(): Promise<ReminderPermission>;
}

export function createBackupReminders(options: {
  /** The scheduler of this build (loaded lazily by the app). */
  loadScheduler: () => Promise<ReminderScheduler>;
  loadConfig: () => FolderAutoBackupConfig;
  loadState: () => AutoBackupState;
  /** Newest `updated_at` across the local stores (ISO), or null when empty. */
  getLastDataChangeAt: () => Promise<string | null>;
  /**
   * Static localized copy, resolved at schedule time (post-unlock, locale
   * loaded).
   */
  texts: () => Promise<{ title: string; body: string }>;
  logger: BackupLogger;
}): BackupReminders {
  return {
    async sync() {
      try {
        const config = options.loadConfig();
        const state = options.loadState();
        const lastDataChangeAt = await options.getLastDataChangeAt();
        const plan = planBackupReminders({
          enabled: config.enabled,
          configured: Boolean(config.folderBookmark),
          // State / watermark keep ISO strings; the planner works in epoch ms.
          lastBackupAt: state.lastBackupAt ? Date.parse(state.lastBackupAt) : null,
          lastDataChangeAt: lastDataChangeAt ? Date.parse(lastDataChangeAt) : null,
          intervalHours: config.intervalHours,
          now: Date.now()
        });

        const scheduler = await options.loadScheduler();
        await scheduler.cancel();
        if (plan.length === 0) return;
        if ((await scheduler.permission()) !== 'granted') return;

        const { title, body } = await options.texts();
        await scheduler.schedule(plan, title, body);
      } catch (err) {
        options.logger.warn('Failed to (re)schedule backup reminders:', err);
      }
    },

    async cancel() {
      try {
        await (await options.loadScheduler()).cancel();
      } catch (err) {
        options.logger.warn('Failed to cancel backup reminders:', err);
      }
    },

    async ensurePermission() {
      try {
        const scheduler = await options.loadScheduler();
        const current = await scheduler.permission();
        if (current !== 'prompt') return current === 'granted';
        return (await scheduler.requestPermission()) === 'granted';
      } catch (err) {
        options.logger.warn('Notification permission check failed:', err);
        return false;
      }
    },

    async getPermission() {
      try {
        return await (await options.loadScheduler()).permission();
      } catch {
        return 'unsupported';
      }
    }
  };
}
