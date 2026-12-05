/**
 * Tasks added from a view's quick-add field stay next to the field ("pinned")
 * instead of moving to the place the view's sort gives them, so whoever pressed
 * Enter sees the task they just added (guideline 51, "Nowe zadanie przy polu").
 *
 * Pins belong to a scope: the view, its sort and whether a search is active.
 * A change of scope ends them and the tasks go back to sort order. Pins only
 * reorder: a pinned task the view's filter no longer shows stays hidden, and a
 * sync that re-sorts the view leaves pinned rows where they are.
 */

/** Where the view's quick-add field sits relative to its task rows. */
export type QuickAddFieldSide = 'above' | 'below';

export interface QuickAddPins {
	/** Scope the pins were made in, `null` when pinning is off. */
	readonly scope: string | null;
	/** Ids of tasks added from the field in this scope, oldest first. */
	readonly ids: readonly string[];
}

export const NO_QUICK_ADD_PINS: QuickAddPins = Object.freeze({ scope: null, ids: [] });

export interface QuickAddPinScopeInput {
	/** View id: a filter section or a list id. */
	view: string;
	/** The view's sort, as the sort button sets it. */
	sort: { option: string; direction: string };
	/** A search is active: rows follow the search, nothing is pinned. */
	searching?: boolean;
}

/** Scope key of a view; `null` turns pinning off. */
export function quickAddPinScope({
	view,
	sort,
	searching = false
}: QuickAddPinScopeInput): string | null {
	if (searching) return null;
	return JSON.stringify([view, sort.option, sort.direction]);
}

/** The pins valid in `scope`: the same object when the scope holds, none when it moved on. */
export function pinsInScope(pins: QuickAddPins, scope: string | null): QuickAddPins {
	return pins.scope === scope ? pins : { scope, ids: [] };
}

/** Pins a task just added from the field. Pinning is a no-op while it is off. */
export function pinQuickAddTask(
	pins: QuickAddPins,
	scope: string | null,
	taskId: string
): QuickAddPins {
	const current = pinsInScope(pins, scope);
	if (scope === null || current.ids.includes(taskId)) return current;
	return { scope, ids: [...current.ids, taskId] };
}

export interface QuickAddRows<T> {
	/** Rows to render, in display order. */
	rows: T[];
	/** Ids of the pinned rows among them. */
	pinned: ReadonlySet<string>;
	/** Unpinned rows past `limit` are waiting for the next page. */
	hasMore: boolean;
}

/**
 * Display order of a view's rows. `tasks` is the view in sort order (filter
 * applied), `limit` the infinite-scroll page size reached so far.
 *
 * Field above the rows: pinned first, newest on top. Field below: pinned last,
 * in the order they were added, so the newest sits right above the field.
 * Pinned rows are never held back by paging, so the row just added renders at
 * once even in a long list.
 */
export function arrangeQuickAddRows<T extends { id: string }>(
	tasks: readonly T[],
	pinnedIds: readonly string[],
	fieldSide: QuickAddFieldSide,
	limit: number
): QuickAddRows<T> {
	if (pinnedIds.length === 0) {
		return { rows: tasks.slice(0, limit), pinned: new Set(), hasMore: tasks.length > limit };
	}

	const byId = new Map(tasks.map((task) => [task.id, task]));
	const order = fieldSide === 'above' ? [...pinnedIds].reverse() : pinnedIds;
	const pinnedRows: T[] = [];
	for (const id of order) {
		const task = byId.get(id);
		if (task) pinnedRows.push(task);
	}
	const pinned = new Set(pinnedRows.map((task) => task.id));
	const rest = tasks.filter((task) => !pinned.has(task.id));
	const page = rest.slice(0, limit);

	return {
		rows: fieldSide === 'above' ? [...pinnedRows, ...page] : [...page, ...pinnedRows],
		pinned,
		hasMore: rest.length > limit
	};
}
