import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	arrangeTaskRows,
	dueGroupsApply,
	dueHorizon,
	dueHorizonBounds,
	type ArrangedTaskRows,
	type DueGroupTask
} from './due-horizon';
import { arrangeQuickAddRows } from './quick-add-pins';

/**
 * A list sorted by due date shows how far each task is: groups by horizon, the
 * tasks without a date before the far ones, and the far ones folded away.
 * The day boundaries are local, so the same cases run on both sides of UTC.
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

function useTimeZone(zone: string, now: () => Date) {
	process.env.TZ = zone;
	vi.useFakeTimers();
	vi.setSystemTime(now());
}

afterEach(() => {
	vi.useRealTimers();
	if (SYSTEM_TZ === undefined) delete process.env.TZ;
	else process.env.TZ = SYSTEM_TZ;
});

/** The stored form of a due date without a time: midnight UTC of the day. */
const day = (iso: string) => `${iso}T00:00:00.000Z`;
/** A due date with a time, given on the local clock of the zone under test. */
const at = (year: number, month: number, date: number, hour: number, minute = 0) =>
	new Date(year, month - 1, date, hour, minute).toISOString();

describe('dueHorizon', () => {
	describe.each(ZONES)('in %s', (zone) => {
		// Tuesday 29 December 2026, 10:00 on the local clock.
		const morning = () => new Date(2026, 11, 29, 10, 0);

		it('reads a date without a time as a calendar day', () => {
			useTimeZone(zone, morning);
			const bounds = dueHorizonBounds();

			expect(dueHorizon(day('2026-12-28'), false, bounds)).toBe('overdue');
			expect(dueHorizon(day('2026-12-29'), false, bounds)).toBe('today');
			expect(dueHorizon(day('2026-12-30'), false, bounds)).toBe('next_7_days');
			expect(dueHorizon(day('2027-01-05'), false, bounds)).toBe('next_7_days');
			expect(dueHorizon(day('2027-01-06'), false, bounds)).toBe('next_30_days');
			expect(dueHorizon(day('2027-01-28'), false, bounds)).toBe('next_30_days');
			expect(dueHorizon(day('2027-01-29'), false, bounds)).toBe('later');
			expect(dueHorizon(day('2027-12-27'), false, bounds)).toBe('later');
		});

		it('keeps the day the same from the first minute to the last', () => {
			for (const now of [
				() => new Date(2026, 11, 29, 0, 1),
				() => new Date(2026, 11, 29, 23, 59)
			]) {
				useTimeZone(zone, now);
				const bounds = dueHorizonBounds();
				expect(dueHorizon(day('2026-12-28'), false, bounds)).toBe('overdue');
				expect(dueHorizon(day('2026-12-29'), false, bounds)).toBe('today');
				expect(dueHorizon(day('2026-12-30'), false, bounds)).toBe('next_7_days');
				vi.useRealTimers();
			}
		});

		it('groups a date with a time by its local day, not by the hour', () => {
			useTimeZone(zone, morning);
			const bounds = dueHorizonBounds();

			// 9:00 has passed: the row turns red, the task stays in Today.
			expect(dueHorizon(at(2026, 12, 29, 9), true, bounds)).toBe('today');
			expect(dueHorizon(at(2026, 12, 29, 23, 59), true, bounds)).toBe('today');
			expect(dueHorizon(at(2026, 12, 28, 23, 59), true, bounds)).toBe('overdue');
			expect(dueHorizon(at(2026, 12, 30, 0, 0), true, bounds)).toBe('next_7_days');
			expect(dueHorizon(at(2027, 1, 5, 23, 59), true, bounds)).toBe('next_7_days');
			expect(dueHorizon(at(2027, 1, 6, 0, 0), true, bounds)).toBe('next_30_days');
			expect(dueHorizon(at(2027, 1, 28, 23, 59), true, bounds)).toBe('next_30_days');
			expect(dueHorizon(at(2027, 1, 29, 0, 0), true, bounds)).toBe('later');
		});
	});

	it('counts whole days across a clock change', () => {
		// Europe/Warsaw moves to summer time on 28 March 2027: that day has 23 hours.
		useTimeZone('Europe/Warsaw', () => new Date(2027, 2, 25, 12, 0));
		const bounds = dueHorizonBounds();

		expect(dueHorizon(day('2027-04-01'), false, bounds)).toBe('next_7_days');
		expect(dueHorizon(at(2027, 4, 1, 23, 30), true, bounds)).toBe('next_7_days');
		expect(dueHorizon(day('2027-04-02'), false, bounds)).toBe('next_30_days');
		expect(dueHorizon(at(2027, 4, 2, 0, 30), true, bounds)).toBe('next_30_days');
		expect(dueHorizon(day('2027-04-24'), false, bounds)).toBe('next_30_days');
		expect(dueHorizon(day('2027-04-25'), false, bounds)).toBe('later');
	});

	it('puts a task without a date, or with one that cannot be read, in "no date"', () => {
		const bounds = dueHorizonBounds(new Date(2026, 11, 29, 10, 0));
		expect(dueHorizon(null, false, bounds)).toBe('no_date');
		expect(dueHorizon(undefined, undefined, bounds)).toBe('no_date');
		expect(dueHorizon('', false, bounds)).toBe('no_date');
		expect(dueHorizon('not a date', false, bounds)).toBe('no_date');
	});
});

describe('dueGroupsApply', () => {
	const byDueDate = { option: 'due_date', direction: 'asc' };

	it('groups an open list and the views that span several horizons', () => {
		expect(dueGroupsApply({ sort: byDueDate })).toBe(true);
		for (const section of ['all', 'starred', 'upcoming']) {
			expect(dueGroupsApply({ sort: byDueDate, section })).toBe(true);
		}
	});

	it('leaves the single-horizon views and the trash flat', () => {
		for (const section of ['today', 'overdue', 'no_date', 'trash']) {
			expect(dueGroupsApply({ sort: byDueDate, section })).toBe(false);
		}
	});

	it('leaves every other sort flat', () => {
		for (const option of ['alphabetical', 'created_date', 'starred']) {
			expect(dueGroupsApply({ sort: { option, direction: 'asc' } })).toBe(false);
		}
		expect(dueGroupsApply({ sort: { option: 'due_date', direction: 'desc' } })).toBe(false);
	});

	it('leaves search results flat, so no match hides in a folded group', () => {
		expect(dueGroupsApply({ sort: byDueDate, section: 'all', searching: true })).toBe(false);
	});
});

describe('arrangeTaskRows', () => {
	const NOW = new Date(2026, 11, 29, 10, 0);
	const bounds = dueHorizonBounds(NOW);
	const task = (id: string, due: string | null = null): DueGroupTask => ({
		id,
		due_date: due,
		has_time: false
	});
	const grouped = (laterOpen = false) => ({ bounds, laterOpen });

	/** The rows as text: `# group (count)` for a header, the id for a task. */
	const layout = (arranged: ArrangedTaskRows<DueGroupTask>) =>
		arranged.rows.map((row) =>
			row.kind === 'header' ? `# ${row.horizon} (${row.count})` : row.task.id
		);
	const laterIds = (arranged: ArrangedTaskRows<DueGroupTask>) =>
		arranged.later?.tasks.map((item) => item.id);

	// The view as its sort returns it: by due date, tasks without one last.
	const VIEW = [
		task('gas-meter', day('2026-12-28')),
		task('receipts', day('2026-12-29')),
		task('nuts', day('2027-01-08')),
		task('transfers', day('2027-01-10')),
		task('treadmill', day('2027-01-25')),
		task('subscription', day('2027-12-27')),
		task('one-off')
	];

	it('names each group, puts "no date" before the far tasks and folds those away', () => {
		const arranged = arrangeTaskRows(VIEW, {
			pinnedIds: [],
			limit: 50,
			groups: grouped()
		});

		expect(layout(arranged)).toEqual([
			'# overdue (1)',
			'gas-meter',
			'# today (1)',
			'receipts',
			'# next_30_days (3)',
			'nuts',
			'transfers',
			'treadmill',
			'# no_date (1)',
			'one-off'
		]);
		expect(arranged.later).toEqual({ count: 1, open: false, tasks: [] });
		expect(arranged.hasMore).toBe(false);
	});

	it('shows the far tasks once their group is opened', () => {
		const arranged = arrangeTaskRows(VIEW, {
			pinnedIds: [],
			limit: 50,
			groups: grouped(true)
		});

		expect(layout(arranged)).not.toContain('subscription');
		expect(arranged.later?.open).toBe(true);
		expect(laterIds(arranged)).toEqual(['subscription']);
	});

	it('gives every row and header a key of its own', () => {
		const arranged = arrangeTaskRows(VIEW, {
			pinnedIds: [],
			limit: 50,
			groups: grouped()
		});
		const keys = arranged.rows.map((row) => row.key);
		expect(new Set(keys).size).toBe(keys.length);
	});

	it('shows the far tasks in the open when the view holds nothing nearer', () => {
		const farOnly = [task('subscription', day('2027-12-27')), task('domain', day('2028-03-01'))];
		for (const laterOpen of [false, true]) {
			const arranged = arrangeTaskRows(farOnly, {
				pinnedIds: [],
				limit: 50,
				groups: grouped(laterOpen)
			});
			expect(layout(arranged)).toEqual(['subscription', 'domain']);
			expect(arranged.later).toBeNull();
		}
	});

	it('leaves out the header when every task is in the same group', () => {
		const undated = [task('a'), task('b'), task('c')];
		const today = [task('x', day('2026-12-29')), task('y', day('2026-12-29'))];
		for (const view of [undated, today]) {
			const arranged = arrangeTaskRows(view, {
				pinnedIds: [],
				limit: 50,
				groups: grouped()
			});
			expect(layout(arranged)).toEqual(view.map((item) => item.id));
			expect(arranged.later).toBeNull();
		}
	});

	it('names the groups from the second one on', () => {
		const arranged = arrangeTaskRows([task('x', day('2026-12-29')), task('a')], {
			pinnedIds: [],
			limit: 50,
			groups: grouped()
		});
		expect(layout(arranged)).toEqual(['# today (1)', 'x', '# no_date (1)', 'a']);
	});

	it('folds "later" again as soon as a nearer task joins the view', () => {
		const arranged = arrangeTaskRows([task('subscription', day('2027-12-27')), task('one-off')], {
			pinnedIds: [],
			limit: 50,
			groups: grouped()
		});
		expect(layout(arranged)).toEqual(['# no_date (1)', 'one-off']);
		expect(arranged.later).toEqual({ count: 1, open: false, tasks: [] });
	});

	it('keeps the sort order inside a group', () => {
		const arranged = arrangeTaskRows(
			[task('b', day('2027-01-02')), task('a', day('2027-01-03')), task('second'), task('first')],
			{ pinnedIds: [], limit: 50, groups: grouped() }
		);
		expect(layout(arranged)).toEqual([
			'# next_7_days (2)',
			'b',
			'a',
			'# no_date (2)',
			'second',
			'first'
		]);
	});

	describe('paging', () => {
		const far = Array.from({ length: 60 }, (_, i) => task(`far-${i}`, day('2027-12-27')));
		const undated = Array.from({ length: 5 }, (_, i) => task(`undated-${i}`));
		const view = [task('today', day('2026-12-29')), ...far, ...undated];

		it('does not spend a page on a closed "later" group', () => {
			const arranged = arrangeTaskRows(view, {
				pinnedIds: [],
				limit: 50,
				groups: grouped()
			});
			expect(layout(arranged)).toEqual([
				'# today (1)',
				'today',
				'# no_date (5)',
				...undated.map((item) => item.id)
			]);
			expect(arranged.later).toEqual({ count: 60, open: false, tasks: [] });
			expect(arranged.hasMore).toBe(false);
		});

		it('pages an open "later" group after the groups above it', () => {
			const arranged = arrangeTaskRows(view, {
				pinnedIds: [],
				limit: 50,
				groups: grouped(true)
			});
			expect(layout(arranged)).toHaveLength(2 + 1 + 5);
			expect(arranged.later?.count).toBe(60);
			// 50 rows a page: 1 + 5 above, 44 of the far ones.
			expect(laterIds(arranged)).toEqual(far.slice(0, 44).map((item) => item.id));
			expect(arranged.hasMore).toBe(true);

			const next = arrangeTaskRows(view, {
				pinnedIds: [],
				limit: 100,
				groups: grouped(true)
			});
			expect(laterIds(next)).toHaveLength(60);
			expect(next.hasMore).toBe(false);
		});

		it('names a group only once one of its rows is on screen, with its full count', () => {
			const soon = Array.from({ length: 4 }, (_, i) => task(`soon-${i}`, day('2027-01-02')));
			const arranged = arrangeTaskRows([...soon, ...undated], {
				pinnedIds: [],
				limit: 3,
				groups: grouped()
			});
			expect(layout(arranged)).toEqual(['# next_7_days (4)', 'soon-0', 'soon-1', 'soon-2']);
			expect(arranged.hasMore).toBe(true);

			const next = arrangeTaskRows([...soon, ...undated], {
				pinnedIds: [],
				limit: 6,
				groups: grouped()
			});
			expect(layout(next)).toEqual([
				'# next_7_days (4)',
				'soon-0',
				'soon-1',
				'soon-2',
				'soon-3',
				'# no_date (5)',
				'undated-0',
				'undated-1'
			]);
			expect(next.hasMore).toBe(true);
		});
	});

	describe('tasks pinned by the quick-add field', () => {
		const view = [
			task('today', day('2026-12-29')),
			task('subscription', day('2027-12-27')),
			task('old'),
			task('new-1'),
			task('new-2')
		];

		it('lead the list under the field, newest on top, outside any group', () => {
			const arranged = arrangeTaskRows(view, {
				pinnedIds: ['new-1', 'new-2'],
				limit: 50,
				groups: grouped()
			});
			expect(layout(arranged)).toEqual([
				'new-2',
				'new-1',
				'# today (1)',
				'today',
				'# no_date (1)',
				'old'
			]);
			expect([...arranged.pinned]).toEqual(['new-2', 'new-1']);
			expect(arranged.later?.count).toBe(1);
		});

		it('are never held back by paging', () => {
			const arranged = arrangeTaskRows(view, {
				pinnedIds: ['new-2'],
				limit: 1,
				groups: grouped()
			});
			expect(layout(arranged)).toEqual(['new-2', '# today (1)', 'today']);
			expect(arranged.hasMore).toBe(true);
		});

		it('lead even with a date that belongs to the folded group', () => {
			const arranged = arrangeTaskRows(
				[task('today', day('2026-12-29')), task('new-far', day('2027-12-27'))],
				{ pinnedIds: ['new-far'], limit: 50, groups: grouped() }
			);
			expect(layout(arranged)).toEqual(['new-far', 'today']);
			expect(arranged.later).toBeNull();
		});

		it('keep "later" folded when they are the only nearer tasks', () => {
			const arranged = arrangeTaskRows([task('subscription', day('2027-12-27')), task('new-1')], {
				pinnedIds: ['new-1'],
				limit: 50,
				groups: grouped()
			});
			expect(layout(arranged)).toEqual(['new-1']);
			expect(arranged.later).toEqual({ count: 1, open: false, tasks: [] });
		});

		it('skip an id the view no longer shows', () => {
			const arranged = arrangeTaskRows(view, {
				pinnedIds: ['gone', 'new-1'],
				limit: 50,
				groups: grouped()
			});
			expect([...arranged.pinned]).toEqual(['new-1']);
		});
	});

	describe('a flat view', () => {
		it('is the list of arrangeQuickAddRows without any header', () => {
			const arranged = arrangeTaskRows(VIEW, { pinnedIds: ['one-off'], limit: 4, groups: null });
			const flat = arrangeQuickAddRows(VIEW, ['one-off'], 4);

			expect(arranged.rows.every((row) => row.kind === 'task')).toBe(true);
			expect(layout(arranged)).toEqual(flat.rows.map((item) => item.id));
			expect(arranged.pinned).toEqual(flat.pinned);
			expect(arranged.hasMore).toBe(flat.hasMore);
			expect(arranged.later).toBeNull();
		});
	});
});
