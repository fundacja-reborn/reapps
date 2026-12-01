import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readable } from 'svelte/store';
import {
	isReminderPassedAtSave,
	reminderTimeChanged,
	type SavedReminderTask
} from './reminder-schedule';

/**
 * A reminder whose time already passed when the task is saved comes right
 * away (decision 2026-12-01). Under vitest `__REBORN_NATIVE__` is false, so the
 * web channel is exercised; the native one is smoke-tested on the phones.
 */

const MINUTE = 60 * 1000;
const NOW = Date.parse('2026-12-01T10:00:00.000Z');
const opts = { leadMinutes: 120, allDayTime: '09:00' };

function task(over: Partial<SavedReminderTask> = {}): SavedReminderTask {
	return {
		due_date: new Date(NOW + 15 * MINUTE).toISOString(),
		has_time: true,
		is_completed: false,
		is_template: false,
		deleted_at: null,
		...over
	};
}

describe('isReminderPassedAtSave', () => {
	it('is true when the reminder time passed and the task is not due yet', () => {
		// due in 15 min, reminders 2 h before: the reminder time was 1 h 45 min ago
		expect(isReminderPassedAtSave(task(), opts, NOW)).toBe(true);
	});

	it('is true at the exact reminder time', () => {
		const due = new Date(NOW + 120 * MINUTE).toISOString();
		expect(isReminderPassedAtSave(task({ due_date: due }), opts, NOW)).toBe(true);
	});

	it('is false while the reminder time is still ahead (the planner schedules it)', () => {
		const due = new Date(NOW + 121 * MINUTE).toISOString();
		expect(isReminderPassedAtSave(task({ due_date: due }), opts, NOW)).toBe(false);
	});

	it('is false once the task itself is due or overdue', () => {
		expect(isReminderPassedAtSave(task({ due_date: new Date(NOW).toISOString() }), opts, NOW)).toBe(
			false
		);
		const past = new Date(NOW - 5 * MINUTE).toISOString();
		expect(isReminderPassedAtSave(task({ due_date: past }), opts, NOW)).toBe(false);
	});

	it('is false for a date-only task (quick add in Today dates every task today)', () => {
		const today = new Date(Date.UTC(2026, 11, 1)).toISOString();
		const at = new Date(2026, 11, 1, 15, 0).getTime();
		expect(isReminderPassedAtSave(task({ due_date: today, has_time: false }), opts, at)).toBe(false);
	});

	it('is false for completed, template, deleted and undated tasks', () => {
		expect(isReminderPassedAtSave(task({ is_completed: true }), opts, NOW)).toBe(false);
		expect(isReminderPassedAtSave(task({ is_template: true }), opts, NOW)).toBe(false);
		expect(isReminderPassedAtSave(task({ deleted_at: '2026-11-30T00:00:00.000Z' }), opts, NOW)).toBe(
			false
		);
		expect(isReminderPassedAtSave(task({ due_date: null }), opts, NOW)).toBe(false);
		expect(isReminderPassedAtSave(task({ due_date: 'not a date' }), opts, NOW)).toBe(false);
	});
});

describe('reminderTimeChanged', () => {
	const due = '2026-12-01T10:15:00.000Z';

	it('is true for a new task', () => {
		expect(reminderTimeChanged(null, { due_date: due, has_time: true })).toBe(true);
	});

	it('is true when the due date or the time flag changes', () => {
		expect(
			reminderTimeChanged(
				{ due_date: due, has_time: true },
				{ due_date: '2026-12-01T10:30:00.000Z', has_time: true }
			)
		).toBe(true);
		expect(
			reminderTimeChanged({ due_date: due, has_time: false }, { due_date: due, has_time: true })
		).toBe(true);
		expect(reminderTimeChanged({ due_date: null, has_time: false }, { due_date: due, has_time: true })).toBe(
			true
		);
	});

	it('is false for any other edit', () => {
		expect(
			reminderTimeChanged({ due_date: due, has_time: true }, { due_date: due, has_time: true })
		).toBe(false);
		expect(
			reminderTimeChanged({ due_date: null, has_time: false }, { due_date: null, has_time: false })
		).toBe(false);
	});
});

const settings = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
const showReminderNow = vi.hoisted(() => vi.fn(async () => true));

vi.mock('$lib/utils/app-settings', () => ({
	getSetting: vi.fn(async (key: string) => settings.values[key])
}));
vi.mock('$lib/stores/i18n.store', () => ({
	t: readable((key: string, o?: { values?: Record<string, string> }) =>
		o?.values ? `${key} ${JSON.stringify(o.values)}` : key
	)
}));
vi.mock('$lib/stores/app-settings.store', () => ({
	currentLanguage: readable('en'),
	timeFormat: readable('24h')
}));
vi.mock('$lib/services/push-notification.service', () => ({
	pushNotificationService: { showReminderNow }
}));

describe('notifyReminderPassedAtSave (web)', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW);
		showReminderNow.mockClear();
		settings.values = {
			notifications_enabled: true,
			notification_lead_minutes: 120,
			notification_all_day_time: '09:00'
		};
	});

	const saved = { ...task(), id: 'task-1', title: 'Call the plumber' };

	it('shows the reminder now through the page, with the task id', async () => {
		const { notifyReminderPassedAtSave } = await import('./reminder-at-save');
		await notifyReminderPassedAtSave(saved);
		expect(showReminderNow).toHaveBeenCalledTimes(1);
		expect(showReminderNow).toHaveBeenCalledWith({
			taskId: 'task-1',
			title: 'Call the plumber',
			body: expect.stringContaining('notifications.task_due.body_time')
		});
		vi.useRealTimers();
	});

	it('shows nothing when reminders are off', async () => {
		settings.values.notifications_enabled = false;
		const { notifyReminderPassedAtSave } = await import('./reminder-at-save');
		await notifyReminderPassedAtSave(saved);
		expect(showReminderNow).not.toHaveBeenCalled();
		vi.useRealTimers();
	});

	it('shows nothing when the reminder time is still ahead (default 60 min lead)', async () => {
		delete settings.values.notification_lead_minutes;
		const { notifyReminderPassedAtSave } = await import('./reminder-at-save');
		await notifyReminderPassedAtSave({
			...saved,
			due_date: new Date(NOW + 90 * MINUTE).toISOString()
		});
		expect(showReminderNow).not.toHaveBeenCalled();
		vi.useRealTimers();
	});

	it('never throws when the channel fails', async () => {
		showReminderNow.mockRejectedValueOnce(new Error('no service worker'));
		const { notifyReminderPassedAtSave } = await import('./reminder-at-save');
		await expect(notifyReminderPassedAtSave(saved)).resolves.toBeUndefined();
		vi.useRealTimers();
	});
});
