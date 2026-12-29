/**
 * The toast after a task is ticked off in a list. Completing a recurring task
 * creates the next instance at once; in a list grouped by due date it often
 * lands in the folded "later" group, so the toast says when it is due.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@reborn/ui', () => ({
	toastStore: { success: vi.fn() }
}));

vi.mock('$lib/stores/i18n.store', async () => {
	const { readable } = await import('svelte/store');
	const translate = (key: string, options?: { values?: Record<string, unknown> }) =>
		options?.values ? `${key} ${JSON.stringify(options.values)}` : key;
	return { t: readable(translate), locale: readable('en') };
});

vi.mock('$lib/stores/app-settings.store', async () => {
	const { readable } = await import('svelte/store');
	return { dateFormat: readable('YYYY-MM-DD'), timeFormat: readable('24h') };
});

import { toastStore } from '@reborn/ui';
import { isolateInDirection } from '@reborn/i18n';
import { announceCompletion } from './completion-toast';

const success = vi.mocked(toastStore.success);
const lastToast = () => success.mock.calls.at(-1)?.[0];
/** A date as the toast carries it: isolated, so its digits keep their order in any direction. */
const inSentence = (text: string) => JSON.stringify({ date: isolateInDirection(text, 'ltr') });
/** Lets the promise of the next occurrence settle. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(2026, 11, 29, 10, 0));
});

afterEach(() => {
	vi.useRealTimers();
	success.mockClear();
});

describe('announceCompletion', () => {
	it('says a task was reopened', () => {
		announceCompletion({ completed: false, nextOccurrence: null });
		expect(lastToast()).toBe('task.success.uncompleted');
	});

	it('says a one-off task was completed, at once', () => {
		announceCompletion({ completed: true, nextOccurrence: null });
		expect(lastToast()).toBe('task.success.completed');
	});

	it('waits for the next instance of a recurring task and names its date', async () => {
		announceCompletion({
			completed: true,
			nextOccurrence: Promise.resolve({ due_date: '2027-12-27T00:00:00.000Z', has_time: false })
		});
		expect(success).not.toHaveBeenCalled();

		await settled();
		expect(success).toHaveBeenCalledTimes(1);
		expect(lastToast()).toBe(`task.success.completed_next ${inSentence('2027-12-27')}`);
	});

	it('words a near date the way a task row does', async () => {
		announceCompletion({
			completed: true,
			nextOccurrence: Promise.resolve({ due_date: '2026-12-30T00:00:00.000Z', has_time: false })
		});
		await settled();
		expect(lastToast()).toBe(`task.success.completed_next ${inSentence('tasks.date.tomorrow')}`);
	});

	it('adds the time of a task that has one', async () => {
		announceCompletion({
			completed: true,
			nextOccurrence: Promise.resolve({
				due_date: new Date(2026, 11, 30, 9, 30).toISOString(),
				has_time: true
			})
		});
		await settled();
		expect(lastToast()).toBe(
			`task.success.completed_next ${inSentence('tasks.date.tomorrow, 09:30')}`
		);
	});

	it('falls back to the plain message when the rule has ended', async () => {
		announceCompletion({ completed: true, nextOccurrence: Promise.resolve(null) });
		await settled();
		expect(lastToast()).toBe('task.success.completed');
	});

	it('still says the task was completed when the next instance failed', async () => {
		announceCompletion({ completed: true, nextOccurrence: Promise.reject(new Error('boom')) });
		await settled();
		expect(success).toHaveBeenCalledTimes(1);
		expect(lastToast()).toBe('task.success.completed');
	});
});
