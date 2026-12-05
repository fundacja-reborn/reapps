import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	assignReminderKeys,
	DESKTOP_PLAN_HORIZON_MS,
	DESKTOP_REMINDER_TAP_EVENT,
	forgetDesktopReminderKeys,
	loadReminderKeys,
	newReminderKey,
	onDesktopReminderTap,
	prepareDesktopReminders,
	REMINDER_KEYS_STORAGE,
	scheduleDesktopReminders,
	showDesktopReminderNow,
	taskForReminderKey,
	TEST_REMINDER_KEY,
	toDesktopReminders,
	type ReminderKey
} from './desktop-reminders';
import {
	DESKTOP_REMINDER_TITLE_KEY,
	MAX_PLANNED_REMINDERS,
	planTaskReminders,
	type PlannableTask
} from '$lib/services/native-reminders';
import { formatReminderBody, type TranslateFn } from '$lib/services/reminder-schedule';

/**
 * Task reminders on the Mac (`desktop-reminders.ts`): what the desktop shell
 * receives must never hold a task title (decision B of the re/task macOS plan:
 * macOS keeps notifications in a database that Time Machine backs up), and
 * each task keeps a random key of this Mac, so a click finds its task while
 * nothing in the system's database links a reminder to a task id.
 */

const NOW = Date.parse('2026-12-05T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const opts = { leadMinutes: 60, allDayTime: '09:00' };

function task(id: string, title: string, dueInHours: number): PlannableTask {
	return {
		id,
		title,
		due_date: new Date(NOW + dueInHours * HOUR).toISOString(),
		has_time: true,
		is_completed: false,
		is_template: false,
		deleted_at: null
	};
}

/** Keys handed out in order, for predictable tests. */
function counter(): () => string {
	let n = 0;
	return () => `k${++n}`;
}

describe('toDesktopReminders', () => {
	const translate: TranslateFn = (key, options) =>
		options?.values ? `${key}:${Object.values(options.values).join(',')}` : key;

	it('never hands a task title to the shell', () => {
		const titles = ['Call the notary about the will', 'Pick up HIV test results'];
		const tasks = [task('t1', titles[0], 3), task('t2', titles[1], 5)];
		const plan = planTaskReminders(tasks, opts, NOW, (t, fireAt) =>
			formatReminderBody(t, translate, 'en', '24h', new Date(fireAt))
		);
		expect(plan.map((r) => r.title)).toEqual(titles);

		const keys = assignReminderKeys([], plan, NOW, counter());
		const reminders = toDesktopReminders(plan, keys, NOW);
		expect(reminders).toHaveLength(2);
		for (const reminder of reminders) {
			expect(Object.keys(reminder).sort()).toEqual(['at', 'body', 'key']);
		}
		const sent = JSON.stringify(reminders);
		for (const title of titles) expect(sent).not.toContain(title);
		// The body is the time text of the phones.
		expect(reminders[0].body).toMatch(/^notifications\.task_due\.body_time:/);
	});

	it('keeps the plan order and leaves out what is beyond the horizon', () => {
		const plan = [
			{ taskId: 'a', at: NOW + HOUR, body: 'b1' },
			{ taskId: 'far', at: NOW + DESKTOP_PLAN_HORIZON_MS + HOUR, body: 'b2' }
		];
		const keys = assignReminderKeys([], plan, NOW, counter());
		expect(toDesktopReminders(plan, keys, NOW)).toEqual([
			{ key: 'k1', at: NOW + HOUR, body: 'b1' }
		]);
	});

	it('uses the generic title key, present in the translations', () => {
		// Paths from `__dirname`: this app's tests run in a DOM environment.
		const en = JSON.parse(
			readFileSync(
				resolve(
					__dirname,
					'../../../../../packages/i18n/src/translations/tasks/en/notifications.json'
				),
				'utf8'
			)
		) as { task_due: { title_generic: string } };
		expect(DESKTOP_REMINDER_TITLE_KEY).toBe('notifications.task_due.title_generic');
		expect(en.task_due.title_generic).toBe('Task reminder');
	});
});

describe('assignReminderKeys', () => {
	it('keeps a task its key across plans and gives new tasks new keys', () => {
		const first = assignReminderKeys([], [{ taskId: 'a', at: NOW + HOUR }], NOW, counter());
		expect(first).toEqual([{ key: 'k1', taskId: 'a', at: NOW + HOUR }]);
		const next = counter();
		next(); // k1 is taken
		const second = assignReminderKeys(
			first,
			[
				{ taskId: 'b', at: NOW + HOUR },
				{ taskId: 'a', at: NOW + 2 * HOUR }
			],
			NOW,
			next
		);
		expect(second).toEqual([
			{ key: 'k2', taskId: 'b', at: NOW + HOUR },
			{ key: 'k1', taskId: 'a', at: NOW + 2 * HOUR }
		]);
	});

	it('keeps the key of a reminder that left the plan for two weeks', () => {
		const current: ReminderKey[] = [
			{ key: 'old', taskId: 'gone', at: NOW - 13 * DAY },
			{ key: 'older', taskId: 'long-gone', at: NOW - 15 * DAY }
		];
		const keys = assignReminderKeys(current, [], NOW, counter());
		expect(keys.map((k) => k.key)).toEqual(['old']);
		// A click on its notification in Notification Center still opens it.
		expect(taskForReminderKey(keys, 'old')).toBe('gone');
		expect(taskForReminderKey(keys, 'older')).toBeNull();
	});

	it('never hands out a key in use or the test key', () => {
		const taken: ReminderKey[] = [{ key: 'k1', taskId: 'x', at: NOW }];
		const keys = ['k1', TEST_REMINDER_KEY, 'k2'];
		const keysOut = assignReminderKeys(
			taken,
			[{ taskId: 'y', at: NOW + HOUR }],
			NOW,
			() => keys.shift()!
		);
		expect(keysOut[0]).toEqual({ key: 'k2', taskId: 'y', at: NOW + HOUR });
	});

	it('plans a task once even if it appears twice', () => {
		const keys = assignReminderKeys(
			[],
			[
				{ taskId: 'a', at: NOW + HOUR },
				{ taskId: 'a', at: NOW + 2 * HOUR }
			],
			NOW,
			counter()
		);
		expect(keys).toHaveLength(1);
	});

	it('fits the whole planned window', () => {
		const planned = Array.from({ length: MAX_PLANNED_REMINDERS }, (_, i) => ({
			taskId: `t${i}`,
			at: NOW + (i + 1) * HOUR
		}));
		const keys = assignReminderKeys([], planned, NOW);
		expect(new Set(keys.map((k) => k.key)).size).toBe(MAX_PLANNED_REMINDERS);
	});
});

describe('newReminderKey', () => {
	it('is 16 lowercase hex digits, the format the shell accepts', () => {
		const key = newReminderKey();
		expect(key).toMatch(/^[0-9a-f]{16}$/);
		expect(newReminderKey()).not.toBe(key);
	});
});

describe('the key map in local storage', () => {
	beforeEach(() => localStorage.clear());

	it('is stored by a plan and forgotten on logout', () => {
		const reminders = prepareDesktopReminders(
			[{ taskId: 'task-1', at: NOW + HOUR, body: 'You have a task scheduled for 12:00.' }],
			NOW
		);
		expect(reminders).toHaveLength(1);
		expect(loadReminderKeys()).toEqual([
			{ key: reminders[0].key, taskId: 'task-1', at: NOW + HOUR }
		]);
		// The same plan again: the same key.
		expect(
			prepareDesktopReminders(
				[{ taskId: 'task-1', at: NOW + HOUR, body: 'You have a task scheduled for 12:00.' }],
				NOW
			)
		).toEqual(reminders);

		forgetDesktopReminderKeys();
		expect(localStorage.getItem(REMINDER_KEYS_STORAGE)).toBeNull();
		expect(loadReminderKeys()).toEqual([]);
	});

	it('ignores damaged entries', () => {
		localStorage.setItem(
			REMINDER_KEYS_STORAGE,
			JSON.stringify([
				{ key: 'ok1', taskId: 't', at: NOW },
				{ key: 'Bad.Key', taskId: 't2', at: NOW },
				{ key: 'ok2', taskId: '', at: NOW },
				{ key: 'ok3', taskId: 't3', at: 'soon' },
				null
			])
		);
		expect(loadReminderKeys()).toEqual([{ key: 'ok1', taskId: 't', at: NOW }]);
		localStorage.setItem(REMINDER_KEYS_STORAGE, '{not json');
		expect(loadReminderKeys()).toEqual([]);
	});
});

describe('the shell commands', () => {
	const globals = globalThis as { __TAURI__?: unknown };
	let invoke: ReturnType<typeof vi.fn>;
	let listen: ReturnType<typeof vi.fn>;
	let fire: (() => void) | null;

	beforeEach(() => {
		localStorage.clear();
		fire = null;
		invoke = vi.fn(async () => null);
		listen = vi.fn(async (_event: string, handler: () => void) => {
			fire = handler;
			return () => {
				fire = null;
			};
		});
		globals.__TAURI__ = { core: { invoke }, event: { listen } };
	});

	afterEach(() => {
		delete globals.__TAURI__;
	});

	it('schedules under one title, with key, time and body per reminder', async () => {
		const reminders = [{ key: 'a1', at: NOW + HOUR, body: 'b' }];
		await scheduleDesktopReminders('Task reminder', reminders);
		expect(invoke).toHaveBeenCalledWith('task_reminders_schedule', {
			title: 'Task reminder',
			reminders
		});
	});

	it('shows a reminder now under the key of its task', async () => {
		await showDesktopReminderNow('task-9', 'Task reminder', 'body', NOW);
		const [command, args] = invoke.mock.calls[0] as [string, Record<string, string>];
		expect(command).toBe('task_reminders_show_now');
		expect(args).toEqual({
			key: expect.stringMatching(/^[0-9a-f]{16}$/),
			title: 'Task reminder',
			body: 'body'
		});
		expect(taskForReminderKey(loadReminderKeys(), args.key)).toBe('task-9');
	});

	it('opens the task of a clicked reminder, at start and on each click', async () => {
		localStorage.setItem(
			REMINDER_KEYS_STORAGE,
			JSON.stringify([{ key: 'k1', taskId: 'task-1', at: NOW }])
		);
		// The click that started the app is waiting in the shell.
		invoke.mockImplementation(async (command: string) =>
			command === 'task_reminders_take_tap' ? 'k1' : null
		);
		const open = vi.fn();
		const off = onDesktopReminderTap(open);
		await vi.waitFor(() => expect(open).toHaveBeenCalledWith('task-1'));
		expect(listen).toHaveBeenCalledWith(DESKTOP_REMINDER_TAP_EVENT, expect.any(Function));

		// A later click: the shell emits the event, the page takes the key.
		open.mockClear();
		await vi.waitFor(() => expect(fire).not.toBeNull());
		fire?.();
		await vi.waitFor(() => expect(open).toHaveBeenCalledWith('task-1'));

		// The test notification (and any unknown key) opens nothing.
		open.mockClear();
		invoke.mockImplementation(async () => TEST_REMINDER_KEY);
		fire?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(open).not.toHaveBeenCalled();
		off();
	});
});
