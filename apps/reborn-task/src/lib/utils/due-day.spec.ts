import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	dateOnlyDueDate,
	dueDateLocal,
	dueDayBounds,
	dueInSection,
	dueTimeLocal,
	startOfLocalDay
} from './due-day';
import { formatDueDate } from '$lib/services/task-formatting.service';
import { matchesFilters } from '$lib/services/task-filtering.service';
import type { TaskListItem } from '$lib/services/task-title-index.svelte';

/**
 * A due date without a time is a calendar day. These tests run the same day in
 * time zones on both sides of UTC, because the bug they pin only shows west of
 * it: read with the local clock, the stored midnight UTC is the evening
 * before, so the task was labelled a day early and overdue on its own day.
 */

const ZONES = [
	'America/Los_Angeles', // UTC-8
	'America/New_York', // UTC-5
	'UTC',
	'Europe/Warsaw', // UTC+1
	'Asia/Kolkata', // UTC+5:30
	'Pacific/Kiritimati' // UTC+14
];

const SYSTEM_TZ = process.env.TZ;

function useTimeZone(zone: string, now: Date | (() => Date)) {
	process.env.TZ = zone;
	vi.useFakeTimers();
	vi.setSystemTime(typeof now === 'function' ? now() : now);
}

afterEach(() => {
	vi.useRealTimers();
	if (SYSTEM_TZ === undefined) delete process.env.TZ;
	else process.env.TZ = SYSTEM_TZ;
});

/** The stored form of "30 December 2026, no time", the same in every zone. */
const DEC_29 = '2026-12-29T00:00:00.000Z';
const DEC_30 = '2026-12-30T00:00:00.000Z';
const DEC_31 = '2026-12-31T00:00:00.000Z';

const t = (key: string) => key;

function listItem(overrides: Partial<TaskListItem>): TaskListItem {
	return {
		id: 't1',
		title: 'Task',
		due_date: null,
		has_time: false,
		is_completed: false,
		is_starred: false,
		...overrides
	} as TaskListItem;
}

describe.each(ZONES)('a due date without a time in %s', (zone) => {
	it('is stored as midnight UTC of the day on the local clock', () => {
		useTimeZone(zone, () => new Date(2026, 11, 30, 10, 0));
		expect(dateOnlyDueDate(new Date(2026, 11, 30, 0, 5))).toBe(DEC_30);
		expect(dateOnlyDueDate(new Date(2026, 11, 30, 12, 0))).toBe(DEC_30);
		expect(dateOnlyDueDate(new Date(2026, 11, 30, 23, 55))).toBe(DEC_30);
	});

	it('reads back as the same day', () => {
		useTimeZone(zone, () => new Date(2026, 11, 30, 10, 0));
		const day = dueDateLocal(DEC_30, false);
		expect([day.getFullYear(), day.getMonth(), day.getDate()]).toEqual([2026, 11, 30]);
		expect(dueTimeLocal(DEC_30, undefined)).toBe(new Date(2026, 11, 30).getTime());
		// What the date picker shows is what it stores again: no drift on re-save.
		expect(dateOnlyDueDate(dueDateLocal(DEC_30, false))).toBe(DEC_30);
	});

	it.each([
		['just after midnight', 0, 5],
		['in the morning', 10, 0],
		['late in the evening', 23, 55]
	])('is due today %s, not yesterday and not overdue', (_label, hour, minute) => {
		useTimeZone(zone, () => new Date(2026, 11, 30, hour, minute));
		const bounds = dueDayBounds();

		expect(dueInSection('today', DEC_30, false, bounds)).toBe(true);
		expect(dueInSection('overdue', DEC_30, false, bounds)).toBe(false);
		expect(dueInSection('upcoming', DEC_30, false, bounds)).toBe(true);

		expect(dueInSection('overdue', DEC_29, false, bounds)).toBe(true);
		expect(dueInSection('today', DEC_29, false, bounds)).toBe(false);
		expect(dueInSection('today', DEC_31, false, bounds)).toBe(false);
		expect(dueInSection('upcoming', DEC_31, false, bounds)).toBe(true);
	});

	it('is labelled with its own day', () => {
		useTimeZone(zone, () => new Date(2026, 11, 30, 10, 0));

		expect(formatDueDate(DEC_30, false, 'en', t)).toMatchObject({
			status: 'today',
			relativeText: 'tasks.date.today'
		});
		expect(formatDueDate(DEC_31, false, 'en', t)).toMatchObject({
			status: 'tomorrow',
			relativeText: 'tasks.date.tomorrow'
		});
		expect(formatDueDate(DEC_29, false, 'en', t)).toMatchObject({
			status: 'overdue',
			relativeText: 'tasks.date.yesterday'
		});
		expect(formatDueDate('2026-12-20T00:00:00.000Z', false, 'en', t)?.text).toBe('2026-12-20');
		expect(formatDueDate('2027-01-15T00:00:00.000Z', false, 'en', t)?.text).toBe('2027-01-15');
	});

	it('passes the filter bar the same way', () => {
		useTimeZone(zone, () => new Date(2026, 11, 30, 10, 0));
		const today = listItem({ due_date: DEC_30 });
		const yesterday = listItem({ due_date: DEC_29 });

		expect(matchesFilters(today, { option: 'today' })).toBe(true);
		expect(matchesFilters(today, { option: 'overdue' })).toBe(false);
		expect(matchesFilters(yesterday, { option: 'overdue' })).toBe(true);
		expect(matchesFilters(yesterday, { option: 'upcoming' })).toBe(false);
	});

	it('sorts between the times of the day before and of its own day', () => {
		useTimeZone(zone, () => new Date(2026, 11, 30, 10, 0));
		const eveningBefore = new Date(2026, 11, 29, 22, 0).toISOString();
		const sameMorning = new Date(2026, 11, 30, 8, 0).toISOString();

		expect(dueTimeLocal(eveningBefore, true)).toBeLessThan(dueTimeLocal(DEC_30, false));
		expect(dueTimeLocal(DEC_30, false)).toBeLessThan(dueTimeLocal(sameMorning, true));
	});

	it('gives quick-add the day on the local clock for "today" and "tomorrow"', () => {
		// 21:00 west of UTC is already the next UTC day, 00:30 east of UTC is still the previous one.
		for (const [hour, minute] of [
			[0, 30],
			[21, 0]
		]) {
			useTimeZone(zone, () => new Date(2026, 11, 30, hour, minute));
			expect(dateOnlyDueDate(startOfLocalDay(new Date()))).toBe(DEC_30);
			expect(dateOnlyDueDate(startOfLocalDay(new Date(), 1))).toBe(DEC_31);
		}
	});
});

describe('a due date with a time', () => {
	it('is the moment itself in every zone', () => {
		for (const zone of ZONES) {
			useTimeZone(zone, () => new Date(2026, 11, 30, 10, 0));
			const iso = new Date(2026, 11, 30, 18, 45).toISOString();
			expect(dueDateLocal(iso, true).toISOString()).toBe(iso);
			expect(dueInSection('today', iso, true, dueDayBounds())).toBe(true);
			expect(formatDueDate(iso, true, 'en', t)?.status).toBe('today');
		}
	});

	it('is overdue once the time has passed, as the row marks it', () => {
		useTimeZone('Europe/Warsaw', () => new Date(2026, 11, 30, 14, 0));
		const morning = new Date(2026, 11, 30, 9, 0).toISOString();
		const evening = new Date(2026, 11, 30, 18, 0).toISOString();
		const bounds = dueDayBounds();

		// The row: red, with the "time overdue" mark.
		expect(formatDueDate(morning, true, 'en', t)).toMatchObject({
			status: 'today',
			isTimeOverdue: true
		});
		// The view and the filter bar agree with the row, and the task stays in Today.
		expect(dueInSection('overdue', morning, true, bounds)).toBe(true);
		expect(dueInSection('today', morning, true, bounds)).toBe(true);
		expect(
			matchesFilters(listItem({ due_date: morning, has_time: true }), { option: 'overdue' })
		).toBe(true);

		expect(formatDueDate(evening, true, 'en', t)?.isTimeOverdue).toBe(false);
		expect(dueInSection('overdue', evening, true, bounds)).toBe(false);
	});

	it('does not make a day without a time overdue before the day is over', () => {
		useTimeZone('Europe/Warsaw', () => new Date(2026, 11, 30, 23, 59));
		expect(dueInSection('overdue', DEC_30, false, dueDayBounds())).toBe(false);
		useTimeZone('Europe/Warsaw', () => new Date(2026, 11, 31, 0, 0));
		expect(dueInSection('overdue', DEC_30, false, dueDayBounds())).toBe(true);
	});

	it('leaves an unreadable value unreadable', () => {
		expect(Number.isNaN(dueTimeLocal('not a date', false))).toBe(true);
		expect(Number.isNaN(dueTimeLocal('not a date', true))).toBe(true);
	});
});

describe('startOfLocalDay', () => {
	it('crosses month and year ends', () => {
		useTimeZone('America/New_York', () => new Date(2026, 11, 31, 22, 0));
		const next = startOfLocalDay(new Date(), 1);
		expect([next.getFullYear(), next.getMonth(), next.getDate(), next.getHours()]).toEqual([
			2027, 0, 1, 0
		]);
	});
});
