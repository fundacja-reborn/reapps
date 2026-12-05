/**
 * Task reminders in the desktop (Tauri) shell on the Mac, behind the shell's
 * `task_reminders_*` commands (`src-tauri/src/task_reminders.rs`) and the
 * shared notification permission (`@reborn/platform/desktop`).
 *
 * `$lib/services/native-reminders.ts` plans the reminders as on the phones
 * (`planTaskReminders`, the nearest 60) and picks this module on desktop
 * builds. The system delivers them while the app is closed and after a
 * restart; the server learns nothing.
 *
 * Generic content (decision B of the re/task macOS plan, 2026-12-05): macOS
 * keeps scheduled and delivered notifications in the database of its
 * `usernoted` daemon, and Time Machine backs that database up. A reminder on
 * the Mac therefore carries no task title: one generic title ("Task
 * reminder") and the time text of the phones' body ("You have a task
 * scheduled for 14:30."). The title is seen only in the app, after a click.
 * {@link toDesktopReminders} is the one place that turns a plan into what the
 * shell receives, and it drops the title.
 *
 * Keys: each task gets a random key on this Mac (the shell's identifier is
 * `eu.reapps.task.reminder.<key>`). Stable per task, as the phones' ids, so a
 * re-plan replaces the task's own reminder and a click on an older delivered
 * one still finds its task; random, so the system's database does not link a
 * reminder time to a task id the server knows. The map key -> task lives in
 * `localStorage` (the webview's data, outside Time Machine) and is wiped with
 * every logout and data wipe ({@link forgetDesktopReminderKeys}).
 *
 * Desktop-only: every caller sits behind `__REBORN_DESKTOP__`.
 */

import {
	getDesktopNotificationPermission,
	invokeDesktop,
	onDesktopEvent,
	openDesktopNotificationSettings,
	requestDesktopNotificationPermission,
	type DesktopNotificationPermission
} from '@reborn/platform/desktop';
import { createLogger } from '@reborn/utils';

const logger = createLogger('DesktopReminders');

export {
	getDesktopNotificationPermission,
	openDesktopNotificationSettings,
	requestDesktopNotificationPermission,
	type DesktopNotificationPermission
};

/** Event the shell emits when the user clicks a reminder (`TAP_EVENT`). */
export const DESKTOP_REMINDER_TAP_EVENT = 'task-reminder:tap';

/** Where the key map lives in `localStorage`. */
export const REMINDER_KEYS_STORAGE = 'reborn-task.desktop-reminder-keys';

/** Key of the test notification from Settings: no task has it. */
export const TEST_REMINDER_KEY = 'test';

/** How far ahead the Mac plans (the shell refuses more than 400 days). */
export const DESKTOP_PLAN_HORIZON_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * How long the key of a reminder that left the plan (fired, done, moved)
 * stays known, so a click on its notification in Notification Center still
 * opens the task.
 */
const KEEP_PAST_KEYS_MS = 14 * 24 * 60 * 60 * 1000;

/** Most keys kept (the plan holds 60). */
const MAX_KEYS = 300;

/** One task's key and the time its reminder was last planned for. */
export interface ReminderKey {
	key: string;
	taskId: string;
	at: number;
}

/** A reminder as the shell receives it. No title: see the module doc. */
export interface DesktopReminder {
	key: string;
	at: number;
	body: string;
}

/** The fields of a planned reminder this module reads. */
export interface PlannedForDesktop {
	taskId: string;
	at: number;
	body: string;
}

const KEY_PATTERN = /^[a-z0-9]{1,32}$/;

/** A new random key: 16 hex digits (64 bits). */
export function newReminderKey(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(8));
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The key map after a plan: each planned task keeps its key (or gets a new
 * one) with the new time; keys of tasks no longer planned stay
 * {@link KEEP_PAST_KEYS_MS} after their time, then go. Pure.
 */
export function assignReminderKeys(
	current: readonly ReminderKey[],
	planned: readonly { taskId: string; at: number }[],
	now: number,
	newKey: () => string = newReminderKey
): ReminderKey[] {
	const byTask = new Map(current.map((entry) => [entry.taskId, entry]));
	const used = new Set(current.map((entry) => entry.key));
	const next: ReminderKey[] = [];
	const plannedTasks = new Set<string>();
	for (const { taskId, at } of planned) {
		if (plannedTasks.has(taskId)) continue;
		plannedTasks.add(taskId);
		let key = byTask.get(taskId)?.key;
		if (!key) {
			do key = newKey();
			while (used.has(key) || key === TEST_REMINDER_KEY);
			used.add(key);
		}
		next.push({ key, taskId, at });
	}
	const past = current
		.filter((entry) => !plannedTasks.has(entry.taskId) && entry.at >= now - KEEP_PAST_KEYS_MS)
		.sort((a, b) => b.at - a.at);
	return [...next, ...past].slice(0, Math.max(MAX_KEYS, next.length));
}

/**
 * What the shell receives for a plan: key, time and body (the time text) of
 * each reminder within {@link DESKTOP_PLAN_HORIZON_MS}. Never the task title.
 * Pure.
 */
export function toDesktopReminders(
	plan: readonly PlannedForDesktop[],
	keys: readonly ReminderKey[],
	now: number
): DesktopReminder[] {
	const keyOf = new Map(keys.map((entry) => [entry.taskId, entry.key]));
	const reminders: DesktopReminder[] = [];
	for (const reminder of plan) {
		const key = keyOf.get(reminder.taskId);
		if (!key || reminder.at > now + DESKTOP_PLAN_HORIZON_MS) continue;
		reminders.push({ key, at: reminder.at, body: reminder.body });
	}
	return reminders;
}

/** The task of a clicked reminder's key, or `null`. Pure. */
export function taskForReminderKey(keys: readonly ReminderKey[], key: string): string | null {
	return keys.find((entry) => entry.key === key)?.taskId ?? null;
}

function isReminderKey(value: unknown): value is ReminderKey {
	const entry = value as Partial<ReminderKey> | null;
	return (
		typeof entry === 'object' &&
		entry !== null &&
		typeof entry.key === 'string' &&
		KEY_PATTERN.test(entry.key) &&
		typeof entry.taskId === 'string' &&
		entry.taskId.length > 0 &&
		typeof entry.at === 'number' &&
		Number.isFinite(entry.at)
	);
}

/** The stored key map; empty when missing or unreadable. */
export function loadReminderKeys(): ReminderKey[] {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(REMINDER_KEYS_STORAGE) ?? '[]');
		return Array.isArray(parsed) ? parsed.filter(isReminderKey) : [];
	} catch {
		return [];
	}
}

function saveReminderKeys(keys: readonly ReminderKey[]): void {
	try {
		localStorage.setItem(REMINDER_KEYS_STORAGE, JSON.stringify(keys));
	} catch {
		// Without storage a click on a reminder only brings the app forward.
	}
}

/** Forget every key (logout, account deletion, data wipe). */
export function forgetDesktopReminderKeys(): void {
	try {
		localStorage.removeItem(REMINDER_KEYS_STORAGE);
	} catch {
		// Nothing stored.
	}
}

/**
 * The reminders for the shell from a plan, with the key map updated and
 * stored. Same plan and stored map, same result: an unchanged plan costs no
 * shell call (the caller compares).
 */
export function prepareDesktopReminders(
	plan: readonly PlannedForDesktop[],
	now: number
): DesktopReminder[] {
	const inHorizon = plan.filter((reminder) => reminder.at <= now + DESKTOP_PLAN_HORIZON_MS);
	const current = loadReminderKeys();
	const keys = assignReminderKeys(current, inHorizon, now);
	if (JSON.stringify(keys) !== JSON.stringify(current)) saveReminderKeys(keys);
	return toDesktopReminders(inHorizon, keys, now);
}

/**
 * Replace every pending reminder with these, under one generic `title`.
 * Rejects with the shell's `{ code }` on a bad request.
 */
export async function scheduleDesktopReminders(
	title: string,
	reminders: readonly DesktopReminder[]
): Promise<void> {
	await invokeDesktop<null>('task_reminders_schedule', { title, reminders });
}

/**
 * Show one task's reminder right away (its time passed while it was saved),
 * under the task's key. Rejects with the shell's `{ code }`.
 */
export async function showDesktopReminderNow(
	taskId: string,
	title: string,
	body: string,
	now: number
): Promise<void> {
	const current = loadReminderKeys();
	const keys = assignReminderKeys(current, [{ taskId, at: now }], now);
	saveReminderKeys(keys);
	const key = keys.find((entry) => entry.taskId === taskId)?.key ?? newReminderKey();
	await invokeDesktop<null>('task_reminders_show_now', { key, title, body });
}

/** The test notification of Settings (no task behind it). */
export async function showDesktopTestNotification(title: string, body: string): Promise<void> {
	await invokeDesktop<null>('task_reminders_show_now', { key: TEST_REMINDER_KEY, title, body });
}

/** Drop every pending reminder. Never rejects. */
export async function cancelDesktopReminders(): Promise<void> {
	try {
		await invokeDesktop<null>('task_reminders_cancel');
	} catch {
		// Nothing pending can outlive a shell that cannot answer.
	}
}

/** The task of the reminder the user clicked, once; `null` if none. Never rejects. */
async function takeTappedTask(): Promise<string | null> {
	try {
		const key = await invokeDesktop<string | null>('task_reminders_take_tap');
		if (typeof key !== 'string' || key === TEST_REMINDER_KEY) return null;
		const taskId = taskForReminderKey(loadReminderKeys(), key);
		// Neither the key nor the task: a click that opens nothing should say why.
		if (!taskId)
			logger.warn('Clicked reminder has no task on this Mac (keys forgotten or expired)');
		return taskId;
	} catch (err: unknown) {
		logger.warn('Could not take the clicked reminder:', err);
		return null;
	}
}

/**
 * Call `open(taskId)` when the user clicks a reminder: right away for a click
 * that started the app (the shell keeps it until taken), and on each later
 * click. Returns the unsubscribe function.
 */
export function onDesktopReminderTap(open: (taskId: string) => void): () => void {
	let stopped = false;
	const take = async () => {
		const taskId = await takeTappedTask();
		if (taskId && !stopped) open(taskId);
	};
	const off = onDesktopEvent(DESKTOP_REMINDER_TAP_EVENT, () => void take());
	void take();
	return () => {
		stopped = true;
		off();
	};
}
