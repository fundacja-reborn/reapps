import { describe, expect, it } from 'vitest';
import { earliestDueDate } from './earliest-due-date';

/** The tests build local dates, so they hold in any timezone. */
describe('earliestDueDate', () => {
	it('is the local day, late in the evening too', () => {
		expect(earliestDueDate(new Date(2026, 11, 8, 23, 30))).toBe('2026-12-08');
	});

	it('is the local day just after midnight', () => {
		expect(earliestDueDate(new Date(2026, 11, 9, 0, 15))).toBe('2026-12-09');
	});

	it('pads month and day (the YYYY-MM-DD that parseDate reads)', () => {
		expect(earliestDueDate(new Date(2027, 0, 5, 12, 0))).toBe('2027-01-05');
	});
});
