import { describe, it, expect } from 'vitest';
import {
	arrangeQuickAddRows,
	NO_QUICK_ADD_PINS,
	pinQuickAddTask,
	pinsInScope,
	quickAddPinScope,
	type QuickAddPins
} from './quick-add-pins';

/**
 * A task added from the quick-add field stays next to the field until the
 * person leaves the view, changes its sort or searches (guideline 51).
 */

const byDueDate = { option: 'due_date', direction: 'asc' };
const rows = (ids: string[]) => ids.map((id) => ({ id }));
const ids = (items: { id: string }[]) => items.map((item) => item.id);

describe('quickAddPinScope', () => {
	it('differs between views', () => {
		expect(quickAddPinScope({ view: 'all', sort: byDueDate })).not.toBe(
			quickAddPinScope({ view: 'today', sort: byDueDate })
		);
	});

	it('differs between sort options and directions', () => {
		const base = quickAddPinScope({ view: 'all', sort: byDueDate });
		expect(
			quickAddPinScope({ view: 'all', sort: { option: 'created_date', direction: 'asc' } })
		).not.toBe(base);
		expect(
			quickAddPinScope({ view: 'all', sort: { option: 'due_date', direction: 'desc' } })
		).not.toBe(base);
	});

	it('turns pinning off during a search', () => {
		expect(quickAddPinScope({ view: 'all', sort: byDueDate, searching: true })).toBeNull();
	});

	it('cannot be faked by a view id holding a separator', () => {
		expect(quickAddPinScope({ view: 'a,b', sort: { option: 'c', direction: 'd' } })).not.toBe(
			quickAddPinScope({ view: 'a', sort: { option: 'b,c', direction: 'd' } })
		);
	});
});

describe('pinQuickAddTask / pinsInScope', () => {
	const all = quickAddPinScope({ view: 'all', sort: byDueDate });
	const today = quickAddPinScope({ view: 'today', sort: byDueDate });
	const allNewest = quickAddPinScope({
		view: 'all',
		sort: { option: 'created_date', direction: 'desc' }
	});

	it('collects tasks added in the same scope, oldest first', () => {
		let pins: QuickAddPins = NO_QUICK_ADD_PINS;
		pins = pinQuickAddTask(pins, all, 't1');
		pins = pinQuickAddTask(pins, all, 't2');
		expect(pins).toEqual({ scope: all, ids: ['t1', 't2'] });
	});

	it('does not pin the same task twice', () => {
		const pins = pinQuickAddTask(pinQuickAddTask(NO_QUICK_ADD_PINS, all, 't1'), all, 't1');
		expect(pins.ids).toEqual(['t1']);
	});

	it('ends when the view changes', () => {
		const pins = pinQuickAddTask(NO_QUICK_ADD_PINS, all, 't1');
		expect(pinsInScope(pins, today).ids).toEqual([]);
		expect(pinQuickAddTask(pins, today, 't2')).toEqual({ scope: today, ids: ['t2'] });
	});

	it('ends when the sort changes and does not come back with the old sort', () => {
		const pins = pinQuickAddTask(NO_QUICK_ADD_PINS, all, 't1');
		const afterSortChange = pinsInScope(pins, allNewest);
		expect(afterSortChange.ids).toEqual([]);
		expect(pinsInScope(afterSortChange, all).ids).toEqual([]);
	});

	it('ends during a search and stays ended after it', () => {
		const pins = pinQuickAddTask(NO_QUICK_ADD_PINS, all, 't1');
		const searching = pinsInScope(pins, null);
		expect(searching.ids).toEqual([]);
		expect(pinsInScope(searching, all).ids).toEqual([]);
	});

	it('pins nothing while pinning is off', () => {
		expect(pinQuickAddTask(NO_QUICK_ADD_PINS, null, 't1').ids).toEqual([]);
	});

	it('keeps the same object while the scope holds', () => {
		const pins = pinQuickAddTask(NO_QUICK_ADD_PINS, all, 't1');
		expect(pinsInScope(pins, all)).toBe(pins);
	});
});

describe('arrangeQuickAddRows', () => {
	// Sorted view: tasks with a date first, the new ones (no date) at the end.
	const sorted = rows(['a', 'b', 'c', 'new1', 'new2']);

	it('keeps sort order without pins', () => {
		const result = arrangeQuickAddRows(sorted, [], 'above', 50);
		expect(ids(result.rows)).toEqual(['a', 'b', 'c', 'new1', 'new2']);
		expect(result.pinned.size).toBe(0);
		expect(result.hasMore).toBe(false);
	});

	it('field above: pinned rows first, newest on top', () => {
		const result = arrangeQuickAddRows(sorted, ['new1', 'new2'], 'above', 50);
		expect(ids(result.rows)).toEqual(['new2', 'new1', 'a', 'b', 'c']);
		expect([...result.pinned].sort()).toEqual(['new1', 'new2']);
	});

	it('field below: pinned rows last, in the order they were added', () => {
		// "Newest first" sort puts new tasks on top, far from a field at the bottom.
		const newestFirst = rows(['new2', 'new1', 'a', 'b', 'c']);
		const result = arrangeQuickAddRows(newestFirst, ['new1', 'new2'], 'below', 50);
		expect(ids(result.rows)).toEqual(['a', 'b', 'c', 'new1', 'new2']);
	});

	it('only reorders: a pinned task the filter hides stays hidden', () => {
		// new1 got a date and left "No date"; new2 was completed.
		const visible = rows(['a', 'b']);
		const result = arrangeQuickAddRows(visible, ['new1', 'new2'], 'above', 50);
		expect(ids(result.rows)).toEqual(['a', 'b']);
		expect(result.pinned.size).toBe(0);
	});

	it('holds pinned rows in place when a sync re-sorts the rest', () => {
		const before = arrangeQuickAddRows(rows(['a', 'b', 'new1']), ['new1'], 'above', 50);
		const afterSync = arrangeQuickAddRows(rows(['b', 'new1', 'x', 'a']), ['new1'], 'above', 50);
		expect(ids(before.rows)[0]).toBe('new1');
		expect(ids(afterSync.rows)).toEqual(['new1', 'b', 'x', 'a']);
	});

	it('renders pinned rows at once in a long, paged list', () => {
		const long = rows([...Array.from({ length: 120 }, (_, i) => `t${i}`), 'new1']);
		const below = arrangeQuickAddRows(long, ['new1'], 'below', 50);
		expect(below.rows).toHaveLength(51);
		expect(ids(below.rows).at(-1)).toBe('new1');
		expect(ids(below.rows).at(-2)).toBe('t49');
		expect(below.hasMore).toBe(true);

		const above = arrangeQuickAddRows(long, ['new1'], 'above', 50);
		expect(ids(above.rows).slice(0, 2)).toEqual(['new1', 't0']);
		expect(above.rows).toHaveLength(51);
	});

	it('pages only the unpinned rows', () => {
		const result = arrangeQuickAddRows(rows(['a', 'b', 'new1']), ['new1'], 'below', 2);
		expect(ids(result.rows)).toEqual(['a', 'b', 'new1']);
		expect(result.hasMore).toBe(false);
	});
});
