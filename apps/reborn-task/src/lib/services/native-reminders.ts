/**
 * Task reminders in the native shells: device-local notifications planned by
 * the device itself from the decrypted tasks - on the phones (Android / iOS)
 * through `@capacitor/local-notifications`, on the Mac through the desktop
 * shell's notification center (`$lib/utils/desktop-reminders.ts`). The system
 * delivers them while the app is closed, after a reboot too (the plugin
 * restores its alarms on Android; iOS and macOS keep the requests).
 *
 * Zero-Knowledge: the server learns nothing - no `fire_at`, no subscription,
 * no request at all (less than Web Push on the web, where the server-assisted
 * path sees 5-minute buckets). Title and body are built here, after
 * decryption, and handed to the system notification center, as the service
 * worker does on the web. The plan sits in the plugin's storage on the device
 * (Android: app-private, outside OS backups - `allowBackup="false"`; iOS: the
 * system's pending-request store) until it fires or is cancelled. A reminder
 * that fired stays in the notification center, title included, until the user
 * dismisses it. When the account leaves the device (logout, logout
 * everywhere, account deletion, passcode reset, another account's login) both
 * go: {@link cancelNativeReminders}. Locking the app removes neither: the
 * reminders are what the user still needs (guideline 66), and the lock screen
 * follows the phone's own notification privacy setting.
 *
 * The Mac is the exception (decision B of the re/task macOS plan, 2026-12-05):
 * its notification database is in Time Machine backups, so a reminder there
 * says only "Task reminder" and the time; the task title shows in the app
 * after a click. The desktop path below never hands the title to the shell.
 *
 * Same timing and text as the web (`reminder-schedule.ts`): `leadMinutes`
 * before a task with a time, `allDayTime` on the day of a date-only task.
 *
 * Limits:
 * - A reminder added on another device is planned once the app opens here and
 *   syncs (there is no server push to wake it).
 * - iOS and macOS keep at most 64 pending local notifications per app, so the
 *   nearest {@link MAX_PLANNED_REMINDERS} are planned (the same cap on
 *   Android, for one behaviour); every open, resume and change re-plans the
 *   window.
 * - The overdue-backup reminder (`auto-backup/reminder.ts`) lives in the same
 *   notification center under its own two ids (`BACKUP_REMINDER_IDS`): no task
 *   reminder gets one of them and a re-plan here leaves them pending.
 * - Android 12+ may deliver up to an hour late unless the user allows exact
 *   alarms (`SCHEDULE_EXACT_ALARM`, off by default from Android 14); the
 *   plugin uses an exact alarm when allowed and falls back to an inexact one.
 *   Settings > Notifications offers the switch (decision 2026-11-28).
 */

import { isBackupReminderId } from '@reborn/backup';
import { createLogger } from '@reborn/utils';
import {
	computeReminderFireAt,
	formatReminderBody,
	type ReminderTimingOptions,
	type TranslateFn
} from '$lib/services/reminder-schedule';
import type { TaskListItem } from '$lib/services/task-title-index.svelte';

const logger = createLogger('NativeReminders');

// Every entry point below starts with `if (!__REBORN_NATIVE__) return ...` (a
// no-op on the web) and then picks the shell in a constant ternary,
// `__REBORN_DESKTOP__ ? <Mac> : <phones>`: the plugin exists in the phone
// shells only, and the desktop shell has no Capacitor bridge (its
// `@capacitor/core` is a throwing stub). The flags are inlined in each guard,
// not read from a module constant, so the bundler folds every one of them per
// build (a block `if (FLAG) { ...; return }` would keep the code after it).

/**
 * iOS and macOS allow 64 pending local notifications per app; keep a margin
 * (two of it go to the overdue-backup reminder).
 */
export const MAX_PLANNED_REMINDERS = 60;

/** Android channel of task reminders (name localized at plan time). */
export const REMINDER_CHANNEL_ID = 'task-reminders';

/** Id of the one-off test notification from Settings, outside the reminder range. */
const TEST_NOTIFICATION_ID = 1;

/** The generic title of every reminder on the Mac (no task title there). */
export const DESKTOP_REMINDER_TITLE_KEY = 'notifications.task_due.title_generic';

/** Fields of a task the planner reads. */
export type PlannableTask = Pick<
	TaskListItem,
	'id' | 'title' | 'due_date' | 'has_time' | 'is_completed' | 'is_template' | 'deleted_at'
>;

export interface PlannedReminder {
	/** Notification id (stable per task, see {@link reminderIdForTask}). */
	id: number;
	taskId: string;
	/** Epoch ms to fire at. */
	at: number;
	title: string;
	body: string;
}

/**
 * Stable 31-bit notification id for a task (FNV-1a of the UUID). The plugin
 * needs an int (a Java `int` on Android); a stable one means a re-plan
 * replaces the task's own notification instead of stacking a second one.
 * Never 0, {@link TEST_NOTIFICATION_ID} or an id of the backup reminder.
 */
export function reminderIdForTask(taskId: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < taskId.length; i++) {
		hash ^= taskId.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return unreservedId(hash & 0x7fffffff);
}

/**
 * Ids a task reminder must not take: 0, the test notification and the two
 * of the overdue-backup reminder (a task reminder under one of those would
 * replace it, and the backup's re-plan would cancel the task's).
 */
export function isReservedReminderId(id: number): boolean {
	return id <= TEST_NOTIFICATION_ID || isBackupReminderId(id);
}

/** `id`, or the next one up that is not reserved (the reserved ones come in pairs). */
function unreservedId(id: number): number {
	return isReservedReminderId(id) ? id + 2 : id;
}

/**
 * Pure planning decision (unit-tested; the plugin calls below are dead code
 * under vitest): the nearest `limit` future reminders of open, dated tasks,
 * soonest first. `describe` builds the body for a task at its fire time.
 */
export function planTaskReminders(
	tasks: readonly PlannableTask[],
	options: ReminderTimingOptions,
	now: number,
	describe: (task: PlannableTask, fireAt: number) => string,
	limit: number = MAX_PLANNED_REMINDERS
): PlannedReminder[] {
	const upcoming: { task: PlannableTask; at: number }[] = [];
	for (const task of tasks) {
		if (task.is_completed || task.is_template || task.deleted_at || !task.due_date) continue;
		const at = computeReminderFireAt(task, options);
		if (at === null || at <= now) continue;
		upcoming.push({ task, at });
	}
	upcoming.sort((a, b) => a.at - b.at || (a.task.id < b.task.id ? -1 : 1));

	const used = new Set<number>();
	return upcoming.slice(0, limit).map(({ task, at }) => {
		// Hash collisions are rare at this size; probe to the next free id.
		let id = reminderIdForTask(task.id);
		while (used.has(id) || isReservedReminderId(id)) id = id >= 0x7fffffff ? 2 : id + 1;
		used.add(id);
		return { id, taskId: task.id, at, title: task.title, body: describe(task, at) };
	});
}

export interface NativeReminderInput {
	/** The user's `notifications_enabled` setting (synced across devices). */
	enabled: boolean;
	tasks: readonly PlannableTask[];
	options: ReminderTimingOptions;
}

/**
 * OS notification permission, as Settings describe it. `unsupported`: a
 * desktop build without a notification center (the bare binary of
 * `cargo tauri dev`; Windows until its phase).
 */
export type NativeNotificationPermission = 'granted' | 'denied' | 'prompt' | 'unsupported';

/** Android exact-alarm state; `unsupported` = iOS and macOS (always on time there). */
export type ExactAlarmState = 'granted' | 'denied' | 'unsupported';

// What the system holds now, so an unchanged plan (the 15-minute tick, a
// resume without changes) costs nothing. In memory only: a restart re-plans
// once. 'off' = everything cancelled because reminders are turned off.
let appliedSignature: string | null = null;
// Runs one at a time: a cancel-all from one run must not land between the
// cancel and the schedule of another.
let queue: Promise<void> = Promise.resolve();

function serialize(run: () => Promise<void>): Promise<void> {
	queue = queue.then(run).catch((err: unknown) => {
		appliedSignature = null;
		logger.warn('Native reminder planning failed:', err);
	});
	return queue;
}

/**
 * The plugin module, never the plugin itself: a Capacitor plugin is a Proxy
 * that answers EVERY property with a native method wrapper, `then` included.
 * Resolving a promise with it (returning it from an async function, `.then`
 * on a promise of it) makes the promise machinery call `plugin.then(...)`,
 * a native call that never settles - the await hangs forever, silently. Take
 * `LocalNotifications` out of the awaited module where it is used.
 */
function loadPlugin() {
	return import('@capacitor/local-notifications');
}

/** The desktop shell's side (Mac). Reached only from `__REBORN_DESKTOP__` branches. */
function loadDesktopShell() {
	return import('$lib/utils/desktop-reminders');
}

/** Translations and the clock setting for the reminder texts. */
async function loadReminderTexts() {
	const [{ get }, { t }, { currentLanguage, timeFormat }] = await Promise.all([
		import('svelte/store'),
		import('$lib/stores/i18n.store'),
		import('$lib/stores/app-settings.store')
	]);
	return {
		translate: get(t) as TranslateFn,
		locale: get(currentLanguage),
		clock: get(timeFormat)
	};
}

async function isAndroid(): Promise<boolean> {
	const { Capacitor } = await import('@capacitor/core');
	return Capacitor.getPlatform() === 'android';
}

async function isIos(): Promise<boolean> {
	try {
		const { Capacitor } = await import('@capacitor/core');
		return Capacitor.getPlatform() === 'ios';
	} catch {
		return false;
	}
}

/**
 * The Android channel of reminders, high importance (sound + heads-up, the
 * user can lower it in the system settings). Creating an existing channel only
 * updates its name - the user's own choices stay - so this also follows the
 * app language.
 */
async function ensureReminderChannel(name: string): Promise<void> {
	await (
		await loadPlugin()
	).LocalNotifications.createChannel({ id: REMINDER_CHANNEL_ID, name, importance: 4 });
}

/**
 * The planned task reminders only: a re-plan leaves the shown ones alone, and
 * the pending overdue-backup reminder too (it is not ours to re-plan; with
 * `everything` the account is leaving the device and that one goes as well).
 * Exported for the spec (no build flag inside).
 */
export async function cancelPendingReminders(everything = false): Promise<void> {
	const { LocalNotifications } = await loadPlugin();
	const { notifications } = await LocalNotifications.getPending();
	const doomed = everything
		? notifications
		: notifications.filter((n) => !isBackupReminderId(n.id));
	if (doomed.length === 0) return;
	await LocalNotifications.cancel({ notifications: doomed.map((n) => ({ id: n.id })) });
}

/**
 * The phones' part of {@link cancelNativeReminders}: everything planned and
 * everything already shown in the notification center (audit 015 N3). The
 * app posts task reminders (they carry task titles) and the overdue-backup
 * reminder (static text, and no backup is set up for the next account), so
 * removing all of them is exact. Both steps run even when the other fails;
 * the first failure is rethrown for the caller's log. Exported for the spec
 * (no build flag inside).
 */
export async function clearPhoneReminders(): Promise<void> {
	const { LocalNotifications } = await loadPlugin();
	const [pending, delivered] = await Promise.allSettled([
		cancelPendingReminders(true),
		LocalNotifications.removeAllDeliveredNotifications()
	]);
	if (pending.status === 'rejected') throw pending.reason;
	if (delivered.status === 'rejected') throw delivered.reason;
}

/**
 * Bring the device's planned reminders in line with the tasks and settings.
 * Idempotent; never throws. Callers must pass the decrypted tasks of an
 * unlocked app - while the master key is missing the store is empty, and
 * planning from it would cancel every reminder (the caller skips then).
 */
export function syncNativeReminders(input: NativeReminderInput): Promise<void> {
	if (!__REBORN_NATIVE__) return Promise.resolve();
	return serialize(() => (__REBORN_DESKTOP__ ? planOnDesktop(input) : planOnPhone(input)));
}

async function planOnPhone(input: NativeReminderInput): Promise<void> {
	if (!input.enabled) {
		if (appliedSignature === 'off') return;
		await cancelPendingReminders();
		appliedSignature = 'off';
		return;
	}

	const { LocalNotifications } = await loadPlugin();
	if ((await LocalNotifications.checkPermissions()).display !== 'granted') {
		// Nothing would show. Leave what is there (granting the permission
		// later re-plans through the resume / settings triggers).
		appliedSignature = null;
		return;
	}
	const android = await isAndroid();
	const exact = android ? await readExactAlarmState() : 'unsupported';

	const { translate, locale, clock } = await loadReminderTexts();

	const plan = planTaskReminders(input.tasks, input.options, Date.now(), (task, fireAt) =>
		formatReminderBody(task, translate, locale, clock, new Date(fireAt))
	);
	const channelName = translate('notifications.channel_reminders');
	// The exact-alarm state is part of it: an alarm keeps the mode it was set
	// with, so allowing exact alarms must re-plan the same reminders.
	const signature = JSON.stringify([exact, channelName, plan]);
	if (signature === appliedSignature) return;

	if (android) await ensureReminderChannel(channelName);
	await cancelPendingReminders();
	if (plan.length > 0) {
		await LocalNotifications.schedule({
			notifications: plan.map((r) => ({
				id: r.id,
				title: r.title,
				body: r.body,
				channelId: REMINDER_CHANNEL_ID,
				extra: { taskId: r.taskId },
				schedule: { at: new Date(r.at), allowWhileIdle: true }
			}))
		});
	}
	appliedSignature = signature;
}

/**
 * The Mac: the same plan, handed to the shell under the generic title with
 * the time text only (`prepareDesktopReminders` drops the task title and
 * gives each task its key).
 */
async function planOnDesktop(input: NativeReminderInput): Promise<void> {
	const shell = await loadDesktopShell();
	if (!input.enabled) {
		if (appliedSignature === 'off') return;
		await shell.cancelDesktopReminders();
		appliedSignature = 'off';
		return;
	}
	if ((await shell.getDesktopNotificationPermission()) !== 'granted') {
		// Nothing would show (or this build has no notification center).
		// Granting the permission later re-plans through resume / settings.
		appliedSignature = null;
		return;
	}
	const { translate, locale, clock } = await loadReminderTexts();
	const now = Date.now();
	const plan = planTaskReminders(input.tasks, input.options, now, (task, fireAt) =>
		formatReminderBody(task, translate, locale, clock, new Date(fireAt))
	);
	const title = translate(DESKTOP_REMINDER_TITLE_KEY);
	const reminders = shell.prepareDesktopReminders(plan, now);
	const signature = JSON.stringify(['desktop', title, reminders]);
	if (signature === appliedSignature) return;
	await shell.scheduleDesktopReminders(title, reminders);
	appliedSignature = signature;
}

/** A reminder shown right away (see {@link showNativeReminderNow}). */
export interface ImmediateReminder {
	taskId: string;
	/** The task title: the phones show it, the Mac does not (decision B). */
	title: string;
	body: string;
	/** Localized name of the Android channel (created if missing). */
	channelName: string;
}

/**
 * Show a task's reminder now: its time had already passed when the task was
 * saved (`isReminderPassedAtSave`), so the planner skips it. Same id, channel
 * and tap target as a planned one; nothing is left pending, so the next
 * re-plan (which only cancels pending ones) leaves it in the notification
 * shade, until the account leaves the device ({@link cancelNativeReminders}).
 * Queued with the planning runs. Never throws.
 */
export function showNativeReminderNow(reminder: ImmediateReminder): Promise<void> {
	if (!__REBORN_NATIVE__) return Promise.resolve();
	return serialize(() =>
		__REBORN_DESKTOP__ ? showNowOnDesktop(reminder) : showNowOnPhone(reminder)
	);
}

async function showNowOnPhone(reminder: ImmediateReminder): Promise<void> {
	const { LocalNotifications } = await loadPlugin();
	if ((await LocalNotifications.checkPermissions()).display !== 'granted') return;
	if (await isAndroid()) await ensureReminderChannel(reminder.channelName);
	await LocalNotifications.schedule({
		notifications: [
			{
				id: reminderIdForTask(reminder.taskId),
				title: reminder.title,
				body: reminder.body,
				channelId: REMINDER_CHANNEL_ID,
				extra: { taskId: reminder.taskId }
			}
		]
	});
}

/** The Mac: the generic title and the time text under the task's key. */
async function showNowOnDesktop(reminder: ImmediateReminder): Promise<void> {
	const shell = await loadDesktopShell();
	if ((await shell.getDesktopNotificationPermission()) !== 'granted') return;
	const { translate } = await loadReminderTexts();
	await shell.showDesktopReminderNow(
		reminder.taskId,
		translate(DESKTOP_REMINDER_TITLE_KEY),
		reminder.body,
		Date.now()
	);
}

/**
 * End the account's reminders on this device when the account leaves it:
 * logout, logout everywhere, account deletion, passcode reset, another
 * account's login (through `clearNativeAccountTraces`). Runs before the hard
 * redirect, so the next account never inherits the previous one's reminders.
 *
 * - Phones: the planned reminders and the ones already shown in the
 *   notification center - both carry task titles ({@link clearPhoneReminders}).
 * - Mac: the planned reminders and the map of which reminder is which task.
 *   Shown ones stay: they say only "Task reminder" and the time (decision B).
 *
 * Never throws.
 */
export function cancelNativeReminders(): Promise<void> {
	if (!__REBORN_NATIVE__) return Promise.resolve();
	return serialize(async () => {
		await (__REBORN_DESKTOP__ ? cancelOnDesktop() : clearPhoneReminders());
		appliedSignature = 'off';
	});
}

async function cancelOnDesktop(): Promise<void> {
	const shell = await loadDesktopShell();
	shell.forgetDesktopReminderKeys();
	await shell.cancelDesktopReminders();
}

/** The OS notification permission. Never throws. */
export async function getNativeNotificationPermission(): Promise<NativeNotificationPermission> {
	if (!__REBORN_NATIVE__) return 'denied';
	return __REBORN_DESKTOP__ ? desktopPermission(false) : phonePermission();
}

/** Ask for the notification permission (Android 13+, iOS, macOS). Never throws. */
export async function requestNativeNotificationPermission(): Promise<NativeNotificationPermission> {
	if (!__REBORN_NATIVE__) return 'denied';
	return __REBORN_DESKTOP__ ? desktopPermission(true) : requestPhonePermission();
}

async function phonePermission(): Promise<NativeNotificationPermission> {
	try {
		return toPermission((await (await loadPlugin()).LocalNotifications.checkPermissions()).display);
	} catch {
		return 'denied';
	}
}

async function requestPhonePermission(): Promise<NativeNotificationPermission> {
	try {
		const { LocalNotifications } = await loadPlugin();
		const current = toPermission((await LocalNotifications.checkPermissions()).display);
		if (current !== 'prompt') return current;
		return toPermission((await LocalNotifications.requestPermissions()).display);
	} catch (err) {
		logger.warn('Notification permission request failed:', err);
		return 'denied';
	}
}

/**
 * The Mac: the shell's permission, after the system prompt when `ask` and the
 * user was never asked. Never throws (the shell answers `unsupported`).
 */
async function desktopPermission(ask: boolean): Promise<NativeNotificationPermission> {
	try {
		const shell = await loadDesktopShell();
		return await (ask
			? shell.requestDesktopNotificationPermission()
			: shell.getDesktopNotificationPermission());
	} catch {
		return 'unsupported';
	}
}

// `prompt-with-rationale` (Android) is still "not decided yet".
function toPermission(display: string): NativeNotificationPermission {
	return display === 'granted' || display === 'denied' ? display : 'prompt';
}

async function readExactAlarmState(): Promise<ExactAlarmState> {
	const { exact_alarm } = await (
		await loadPlugin()
	).LocalNotifications.checkExactNotificationSetting();
	return exact_alarm === 'granted' ? 'granted' : 'denied';
}

/** Whether Android lets the app set exact alarms. Never throws. */
export async function getExactAlarmState(): Promise<ExactAlarmState> {
	if (!__REBORN_NATIVE__ || __REBORN_DESKTOP__) return 'unsupported';
	try {
		if (!(await isAndroid())) return 'unsupported';
		return await readExactAlarmState();
	} catch {
		return 'unsupported';
	}
}

/**
 * Open the system page where the user allows exact alarms for re/task
 * ("Alarms & reminders"); resolves with the state after they come back.
 * Android 11 and older have no such page and report `granted`.
 */
export async function openExactAlarmSettings(): Promise<ExactAlarmState> {
	if (!__REBORN_NATIVE__ || __REBORN_DESKTOP__) return 'unsupported';
	try {
		if (!(await isAndroid())) return 'unsupported';
		const { exact_alarm } = await (
			await loadPlugin()
		).LocalNotifications.changeExactNotificationSetting();
		return exact_alarm === 'granted' ? 'granted' : 'denied';
	} catch (err) {
		logger.warn('Opening the exact alarm settings failed:', err);
		return 'denied';
	}
}

/**
 * Whether this build can open the app's page in the system settings, where
 * notifications are turned back on: macOS (a shell command opens System
 * Settings > Notifications on the app's page) and iOS (`app-settings:`).
 * Android has no such link without another plugin, so Settings say where to
 * look instead.
 */
export async function canOpenNotificationSettings(): Promise<boolean> {
	if (!__REBORN_NATIVE__) return false;
	return __REBORN_DESKTOP__ ? true : isIos();
}

/** Open the app's page in the system settings (see {@link canOpenNotificationSettings}). */
export async function openNotificationSettings(): Promise<boolean> {
	if (!__REBORN_NATIVE__) return false;
	return __REBORN_DESKTOP__ ? openDesktopSettings() : openIosSettings();
}

async function openDesktopSettings(): Promise<boolean> {
	try {
		return await (await loadDesktopShell()).openDesktopNotificationSettings();
	} catch {
		return false;
	}
}

async function openIosSettings(): Promise<boolean> {
	if (!(await isIos())) return false;
	// Capacitor hands a new-window URL to UIApplication.open; `app-settings:`
	// (UIApplication.openSettingsURLString) opens the app's page in Settings.
	window.open('app-settings:', '_blank');
	return true;
}

/** Show a notification right away (Settings > Send test notification). */
export async function sendNativeTestNotification(title: string, body: string): Promise<boolean> {
	if (!__REBORN_NATIVE__) return false;
	return __REBORN_DESKTOP__ ? sendDesktopTest(title, body) : sendPhoneTest(title, body);
}

async function sendPhoneTest(title: string, body: string): Promise<boolean> {
	try {
		const { LocalNotifications } = await loadPlugin();
		if ((await LocalNotifications.checkPermissions()).display !== 'granted') return false;
		const channelId = (await isAndroid()) ? REMINDER_CHANNEL_ID : undefined;
		if (channelId) {
			const [{ get }, { t }] = await Promise.all([
				import('svelte/store'),
				import('$lib/stores/i18n.store')
			]);
			await ensureReminderChannel((get(t) as TranslateFn)('notifications.channel_reminders'));
		}
		await LocalNotifications.schedule({
			notifications: [{ id: TEST_NOTIFICATION_ID, title, body, channelId }]
		});
		return true;
	} catch (err) {
		logger.warn('Test notification failed:', err);
		return false;
	}
}

async function sendDesktopTest(title: string, body: string): Promise<boolean> {
	try {
		const shell = await loadDesktopShell();
		if ((await shell.getDesktopNotificationPermission()) !== 'granted') return false;
		await shell.showDesktopTestNotification(title, body);
		return true;
	} catch (err) {
		logger.warn('Test notification failed:', err);
		return false;
	}
}

/**
 * Call `open(taskId)` when the user taps a reminder. The plugin (phones) and
 * the shell (Mac) keep a tap that started the app until the app asks, so
 * registering at boot also catches the cold start. Returns the unsubscribe
 * function.
 */
export function onReminderTap(open: (taskId: string) => void): () => void {
	if (!__REBORN_NATIVE__) return () => {};
	return __REBORN_DESKTOP__ ? onDesktopTap(open) : onPhoneTap(open);
}

function onPhoneTap(open: (taskId: string) => void): () => void {
	let removed = false;
	let handle: { remove: () => Promise<void> } | null = null;
	void loadPlugin()
		.then(({ LocalNotifications }) =>
			LocalNotifications.addListener('localNotificationActionPerformed', (action) => {
				const taskId = (action.notification.extra as { taskId?: unknown } | undefined)?.taskId;
				if (typeof taskId === 'string' && taskId) open(taskId);
			})
		)
		.then((h) => {
			handle = h;
			if (removed) void h.remove();
		})
		.catch((err: unknown) => logger.warn('Reminder tap listener failed:', err));
	return () => {
		removed = true;
		void handle?.remove();
	};
}

function onDesktopTap(open: (taskId: string) => void): () => void {
	let removed = false;
	let off: (() => void) | null = null;
	void loadDesktopShell()
		.then((shell) => {
			if (!removed) off = shell.onDesktopReminderTap(open);
		})
		.catch((err: unknown) => logger.warn('Reminder tap listener failed:', err));
	return () => {
		removed = true;
		off?.();
	};
}
