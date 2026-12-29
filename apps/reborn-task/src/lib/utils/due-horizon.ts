/**
 * Groups of a task list sorted by due date: how far away each task is.
 *
 * A flat list by date reads every row as equally near. A yearly task that just
 * moved to next year sits right under the ones due this week, and a task
 * without a date comes after it. The groups say how far each row is, put the
 * tasks without a date (they can be done at any time) before the ones that are
 * far away, and fold the far ones away ("later") while anything nearer is on
 * the list.
 *
 * A group is a set of calendar days on the local clock, read the way
 * `due-day.ts` reads a due date. The hour does not move a task between groups:
 * one due today at 9:00 stays in Today after 9:00, where its row turns red.
 * The windows roll with today instead of following the calendar week or month:
 * "this month" would hold two days on the 29th.
 */

import { dueTimeLocal, startOfLocalDay } from './due-day';
import { arrangeQuickAddRows } from './quick-add-pins';

export type DueHorizon = 'overdue' | 'today' | 'next_7_days' | 'next_30_days' | 'no_date' | 'later';

/** The groups in display order. */
export const DUE_HORIZONS: readonly DueHorizon[] = [
	'overdue',
	'today',
	'next_7_days',
	'next_30_days',
	'no_date',
	'later'
];

/** The last day of "next 7 days" and of "next 30 days", counted from today. */
export const NEAR_HORIZON_DAYS = 7;
export const FAR_HORIZON_DAYS = 30;

/** The local day boundaries the groups compare against, taken once per pass. */
export interface DueHorizonBounds {
	todayStart: number;
	tomorrowStart: number;
	/** Start of the first day past "next 7 days". */
	nearEnd: number;
	/** Start of the first day past "next 30 days". */
	farEnd: number;
}

export function dueHorizonBounds(now: Date = new Date()): DueHorizonBounds {
	return {
		todayStart: startOfLocalDay(now).getTime(),
		tomorrowStart: startOfLocalDay(now, 1).getTime(),
		nearEnd: startOfLocalDay(now, NEAR_HORIZON_DAYS + 1).getTime(),
		farEnd: startOfLocalDay(now, FAR_HORIZON_DAYS + 1).getTime()
	};
}

/** The group a due date belongs to. A date that cannot be read counts as none. */
export function dueHorizon(
	dueDate: string | null | undefined,
	hasTime: boolean | undefined,
	bounds: DueHorizonBounds
): DueHorizon {
	if (!dueDate) return 'no_date';
	const due = dueTimeLocal(dueDate, hasTime);
	if (Number.isNaN(due)) return 'no_date';
	if (due < bounds.todayStart) return 'overdue';
	if (due < bounds.tomorrowStart) return 'today';
	if (due < bounds.nearEnd) return 'next_7_days';
	if (due < bounds.farEnd) return 'next_30_days';
	return 'later';
}

/**
 * The filter views whose tasks spread over several groups. Today, Overdue and
 * No date hold a single one, and the trash is not a list to plan from.
 */
const GROUPED_SECTIONS: ReadonlySet<string> = new Set(['all', 'starred', 'upcoming']);

export interface DueGroupsInput {
	/** The view's sort, as the sort button sets it. */
	sort: { option: string; direction: string };
	/** The filter view; leave out for an open list. */
	section?: string;
	/** A search is active: every match has to be on screen, so nothing is folded. */
	searching?: boolean;
}

/** Whether a view shows its tasks in due groups: only when sorted by due date, earliest first. */
export function dueGroupsApply({ sort, section, searching = false }: DueGroupsInput): boolean {
	if (searching) return false;
	if (sort.option !== 'due_date' || sort.direction !== 'asc') return false;
	return section === undefined || GROUPED_SECTIONS.has(section);
}

export interface DueGroupTask {
	id: string;
	due_date: string | null;
	has_time?: boolean;
}

export type TaskListRow<T> =
	| { kind: 'header'; key: string; horizon: DueHorizon; count: number }
	| { kind: 'task'; key: string; task: T };

/** The folded group of far-away tasks, rendered apart from the rows above it. */
export interface LaterGroup<T> {
	/** Every task of the group, shown or not. */
	count: number;
	open: boolean;
	/** The tasks on screen: none while the group is closed. */
	tasks: T[];
}

export interface ArrangedTaskRows<T> {
	/** Rows to render in order: tasks, and in a grouped view the header above each group. */
	rows: TaskListRow<T>[];
	/** The folded "later" group; `null` when the view is flat, holds no such task or nothing nearer. */
	later: LaterGroup<T> | null;
	/** Ids of the rows pinned by the quick-add field among the tasks on screen. */
	pinned: ReadonlySet<string>;
	/** Rows past `limit` are waiting for the next page. */
	hasMore: boolean;
}

export interface ArrangeTaskRowsOptions {
	/** Ids of the tasks added from the view's quick-add field, oldest first. */
	pinnedIds: readonly string[];
	/** The infinite-scroll page size reached so far. */
	limit: number;
	/** Group by due horizon; `null` keeps the flat list. */
	groups: { bounds: DueHorizonBounds; laterOpen: boolean } | null;
}

const taskRow = <T extends DueGroupTask>(task: T): TaskListRow<T> => ({
	kind: 'task',
	key: task.id,
	task
});

/**
 * Display rows of a view. `tasks` is the view in sort order (filter applied).
 *
 * Flat: the rows of `arrangeQuickAddRows`. Grouped: one header per group that
 * has a row on screen, the groups in the order of `DUE_HORIZONS`, each keeping
 * the sort order inside. Paging follows the display order and skips a closed
 * "later" group, so its tasks never use up a page nobody sees.
 *
 * A view whose tasks all fall in one group gets no header: there is nothing to
 * tell apart, and a list of tasks without dates stays the plain list it was.
 *
 * "Later" folds only while a nearer task is on the list. A view holding
 * nothing else shows its tasks in the open: a list with tasks never looks
 * empty.
 *
 * Tasks pinned by the quick-add field (guideline 51) come first, newest on
 * top, before any header: they sit right under the field, in no group, and
 * paging never holds them back.
 */
export function arrangeTaskRows<T extends DueGroupTask>(
	tasks: readonly T[],
	{ pinnedIds, limit, groups }: ArrangeTaskRowsOptions
): ArrangedTaskRows<T> {
	if (!groups) {
		const flat = arrangeQuickAddRows(tasks, pinnedIds, limit);
		return {
			rows: flat.rows.map(taskRow),
			later: null,
			pinned: flat.pinned,
			hasMore: flat.hasMore
		};
	}

	const byId = new Map(tasks.map((task) => [task.id, task]));
	const lead: T[] = [];
	for (const id of [...pinnedIds].reverse()) {
		const task = byId.get(id);
		if (task) lead.push(task);
	}
	const pinned = new Set(lead.map((task) => task.id));

	// Every other task in its group, in sort order.
	const grouped = new Map<DueHorizon, T[]>(DUE_HORIZONS.map((horizon) => [horizon, []]));
	for (const task of tasks) {
		if (pinned.has(task.id)) continue;
		grouped.get(dueHorizon(task.due_date, task.has_time, groups.bounds))!.push(task);
	}
	const group = (horizon: DueHorizon) => grouped.get(horizon)!;

	const laterCount = group('later').length;
	const foldLater = laterCount > 0 && tasks.length > laterCount;
	// A single group has nothing to be told apart from: no header for it.
	const named = DUE_HORIZONS.filter((horizon) => group(horizon).length > 0).length > 1;

	const rows: TaskListRow<T>[] = lead.map(taskRow);
	let room = limit;
	let waiting = 0;
	/** The tasks of a group that fit on the pages reached so far. */
	const page = (horizon: DueHorizon): T[] => {
		const shown = group(horizon).slice(0, room);
		room -= shown.length;
		waiting += group(horizon).length - shown.length;
		return shown;
	};

	for (const horizon of DUE_HORIZONS) {
		if (horizon === 'later' && foldLater) continue;
		const shown = page(horizon);
		if (shown.length === 0) continue;
		if (named) {
			rows.push({
				kind: 'header',
				key: `header:${horizon}`,
				horizon,
				count: group(horizon).length
			});
		}
		for (const task of shown) rows.push(taskRow(task));
	}

	let later: LaterGroup<T> | null = null;
	if (foldLater) {
		later = {
			count: laterCount,
			open: groups.laterOpen,
			tasks: groups.laterOpen ? page('later') : []
		};
	}

	return { rows, later, pinned, hasMore: waiting > 0 };
}
