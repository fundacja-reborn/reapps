/**
 * Overdue-backup reminder of re/task: a local notification nudging the user
 * to open the app when an automatic backup could not run for too long. Why it
 * exists, when a reminder is planned and the Zero-Knowledge rule (static copy
 * only): `reminders.ts` in `@reborn/backup`. Here: the scheduler of this
 * build and the texts of re/task.
 *
 * It shares the notification center with the task reminders
 * (`native-reminders.ts`) and stays apart from them:
 * - phones: two fixed ids (`BACKUP_REMINDER_IDS`) that no task reminder gets
 *   and that a re-plan of the task reminders leaves alone; a tap carries no
 *   task, so it only opens the app (which then runs the backup);
 * - Mac: the shell's own identifiers (`eu.reapps.task.backup-reminder.*`),
 *   outside the prefix of the task reminders.
 * With the 60 planned task reminders it stays under the 64 pending
 * notifications iOS and macOS allow per app.
 *
 * The permission is the one of the task reminders: one system switch per app.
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

const logger = createLogger('Task-AutoBackup-Reminder');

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
			// loaded). Never task data.
			texts: async () => {
				const [{ t }, { get }] = await Promise.all([
					import('$lib/stores/i18n.store'),
					import('svelte/store')
				]);
				const tFn = get(t);
				return {
					title: tFn('backup.reminder_title'),
					body: tFn('backup.reminder_body')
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
 * The notification permission as settings should describe it: `granted` - a
 * reminder will come; `prompt` - not asked yet, so settings offer to turn
 * notifications on instead of promising a reminder; `denied` - turned off in
 * the system settings; `unsupported` - web, or a desktop shell without a
 * notification center (the bare dev binary; Windows until its phase). Never
 * throws.
 */
export async function getBackupReminderPermission(): Promise<ReminderPermission> {
	if (!reminders) return 'unsupported';
	return reminders.getPermission();
}
