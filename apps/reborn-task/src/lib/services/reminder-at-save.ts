/**
 * A reminder whose time has already passed when the task is saved comes right
 * away instead of never (decision 2026-12-01). Example: a task due in
 * 15 minutes with reminders 2 hours before - both planners skip a reminder
 * time in the past, so the user got nothing and did not know it.
 *
 * Called by `task-operations.service.ts` after a save that creates a task or
 * changes its due date or time (`reminderTimeChanged`). One channel per
 * device, the one that plans its reminders:
 * - native shells: a device-local notification (`showNativeReminderNow`),
 * - web: a notification shown by the page through the service worker
 *   (`pushNotificationService.showReminderNow`), with the `task-<id>` tag of
 *   both scheduled web paths, so one notification per task.
 * Neither planner schedules a past reminder, so no second one follows. The
 * server learns nothing: no push, no schedule row.
 *
 * Only the device that saved shows it. Others learn the task by sync, when
 * its reminder time is already past, and skip it as before.
 */

import { createLogger } from '@reborn/utils';
import {
	DEFAULT_NOTIFICATION_ALL_DAY_TIME,
	DEFAULT_NOTIFICATION_LEAD_MINUTES,
	formatReminderBody,
	isReminderPassedAtSave,
	type SavedReminderTask,
	type TranslateFn
} from '$lib/services/reminder-schedule';

const logger = createLogger('ReminderAtSave');

/** The saved task, decrypted. */
export type SavedTask = SavedReminderTask & { id: string; title: string };

/**
 * Show the task's reminder now when its time passed before this save. Reads
 * the user's settings (reminders on, lead time); the platform checks the
 * notification permission. Never throws: a failed reminder must not fail the
 * save.
 */
export async function notifyReminderPassedAtSave(task: SavedTask): Promise<void> {
	try {
		const { getSetting } = await import('$lib/utils/app-settings');
		if (!(await getSetting('notifications_enabled'))) return;
		const options = {
			leadMinutes:
				(await getSetting('notification_lead_minutes')) ?? DEFAULT_NOTIFICATION_LEAD_MINUTES,
			allDayTime:
				(await getSetting('notification_all_day_time')) ?? DEFAULT_NOTIFICATION_ALL_DAY_TIME
		};
		const now = Date.now();
		if (!isReminderPassedAtSave(task, options, now)) return;

		const [{ get }, { t }, { currentLanguage, timeFormat }] = await Promise.all([
			import('svelte/store'),
			import('$lib/stores/i18n.store'),
			import('$lib/stores/app-settings.store')
		]);
		const translate = get(t) as TranslateFn;
		const reminder = {
			taskId: task.id,
			title: task.title,
			body: formatReminderBody(task, translate, get(currentLanguage), get(timeFormat), new Date(now))
		};

		if (__REBORN_NATIVE__) {
			const { showNativeReminderNow } = await import('$lib/services/native-reminders');
			await showNativeReminderNow({
				...reminder,
				channelName: translate('notifications.channel_reminders')
			});
		} else {
			const { pushNotificationService } = await import('$lib/services/push-notification.service');
			await pushNotificationService.showReminderNow(reminder);
		}
	} catch (err: unknown) {
		logger.warn('Immediate reminder at save failed:', err);
	}
}
