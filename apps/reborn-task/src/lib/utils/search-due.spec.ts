import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptySearchContext, evaluate, parseQuery, type SearchEntity } from '@reborn/utils';
import { searchDueAt } from './search-due';

/** "10 June 2026, no time", as the date picker stores it: midnight UTC of that day. */
const STORED_DAY = '2026-06-10T00:00:00.000Z';

/** A moment on the due day (or `dayOffset` days from it) by the local clock. */
function onDueDay(hour: number, dayOffset = 0): Date {
	return new Date(2026, 5, 10 + dayOffset, hour);
}

const SYSTEM_TZ = process.env.TZ;

afterEach(() => {
	if (SYSTEM_TZ === undefined) delete process.env.TZ;
	else process.env.TZ = SYSTEM_TZ;
});

function taskDue(dueAt: Date | null, completed = false): SearchEntity {
	return {
		id: 't1',
		title: 'Task',
		tagIds: [],
		folderId: null,
		listId: null,
		createdAt: new Date(2026, 0, 1),
		updatedAt: new Date(2026, 0, 1),
		dueAt,
		flags: { completed }
	};
}

function matches(query: string, dueAt: Date | null, now: Date): boolean {
	return evaluate(parseQuery(query), taskDue(dueAt), emptySearchContext(now));
}

describe('searchDueAt', () => {
	it('has no moment without a due date or with an unreadable one', () => {
		expect(searchDueAt(null, false)).toBeNull();
		expect(searchDueAt(undefined, true)).toBeNull();
		expect(searchDueAt('not a date', false)).toBeNull();
	});

	it('keeps a due date with a time as it is', () => {
		const iso = new Date(2026, 5, 10, 9, 30).toISOString();
		expect(searchDueAt(iso, true)?.toISOString()).toBe(iso);
	});

	it('reads a due date without a time as the end of its day', () => {
		const due = searchDueAt(STORED_DAY, false);
		expect(due).toEqual(new Date(onDueDay(0, 1).getTime() - 1));
		expect(searchDueAt(STORED_DAY, undefined)).toEqual(due);
	});
});

describe.each([
	'America/Los_Angeles',
	'America/New_York',
	'UTC',
	'Europe/Warsaw',
	'Pacific/Kiritimati'
])('search over a due date without a time in %s', (zone) => {
	// Evaluated lazily: the zone has to be set before any date is built.
	let due: Date | null = null;
	beforeEach(() => {
		process.env.TZ = zone;
		due = searchDueAt(STORED_DAY, false);
	});

	it('is not overdue on its day, at any hour', () => {
		expect(matches('is:overdue', due, onDueDay(0))).toBe(false);
		expect(matches('is:overdue', due, onDueDay(14))).toBe(false);
		expect(matches('is:overdue', due, onDueDay(23))).toBe(false);
	});

	it('is overdue from the next day', () => {
		expect(matches('is:overdue', due, onDueDay(0, 1))).toBe(true);
		expect(matches('is:overdue', due, onDueDay(9, 3))).toBe(true);
	});

	it('is due today on its day and on no other', () => {
		expect(matches('due:today', due, onDueDay(14))).toBe(true);
		expect(matches('due:today', due, onDueDay(14, -1))).toBe(false);
		expect(matches('due:today', due, onDueDay(14, 1))).toBe(false);
	});

	it('falls on the right side of the relative ranges', () => {
		expect(matches('due:<3d', due, onDueDay(14, -3))).toBe(true);
		expect(matches('due:<3d', due, onDueDay(14, -4))).toBe(false);
		expect(matches('due:>3d', due, onDueDay(14, -4))).toBe(true);
		expect(matches('due:<3d', due, onDueDay(14, 1))).toBe(false);
	});
});

describe('search over a due date with a time', () => {
	it('is overdue once the time has passed, also on the same day', () => {
		const due = searchDueAt(new Date(2026, 5, 10, 9, 0).toISOString(), true);
		expect(matches('is:overdue', due, new Date(2026, 5, 10, 8, 59))).toBe(false);
		expect(matches('is:overdue', due, new Date(2026, 5, 10, 14, 0))).toBe(true);
	});
});
