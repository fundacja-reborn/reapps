import { describe, it, expect } from 'vitest';
import { CalendarDate } from '@internationalized/date';
import { resolveDayTap } from './day-tap';

const d = (day: number) => new CalendarDate(2026, 12, day);

describe('resolveDayTap (phone date drawer)', () => {
	it('selects a new day', () => {
		expect(resolveDayTap(d(8), d(10))).toEqual({ kind: 'select', date: d(10) });
	});

	it('selects the first day of a task that had no date', () => {
		expect(resolveDayTap(undefined, d(10))).toEqual({ kind: 'select', date: d(10) });
	});

	it('closes without a change on the day already set (the calendar reports it as no day)', () => {
		expect(resolveDayTap(d(8), undefined)).toEqual({ kind: 'close' });
		expect(resolveDayTap(d(8), d(8))).toEqual({ kind: 'close' });
	});

	it('stays open on "no day" when no day was set (bits-ui writes value = undefined on mount)', () => {
		// Regression: a task with no date closed the drawer as it opened.
		expect(resolveDayTap(undefined, undefined)).toEqual({ kind: 'ignore' });
	});

	it('ignores a day before minValue or after maxValue', () => {
		const bounds = { minValue: d(8), maxValue: d(20) };
		expect(resolveDayTap(undefined, d(7), bounds)).toEqual({ kind: 'ignore' });
		expect(resolveDayTap(undefined, d(21), bounds)).toEqual({ kind: 'ignore' });
		expect(resolveDayTap(undefined, d(8), bounds)).toEqual({ kind: 'select', date: d(8) });
		expect(resolveDayTap(undefined, d(20), bounds)).toEqual({ kind: 'select', date: d(20) });
	});

	it('compares by day across months and years', () => {
		expect(resolveDayTap(new CalendarDate(2026, 11, 8), d(8))).toEqual({
			kind: 'select',
			date: d(8)
		});
		expect(resolveDayTap(undefined, new CalendarDate(2025, 12, 31), { minValue: d(1) })).toEqual({
			kind: 'ignore'
		});
	});
});
