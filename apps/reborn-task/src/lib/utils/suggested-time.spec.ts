import { describe, expect, it } from 'vitest';
import { DEFAULT_TASK_TIME, suggestedTaskTime } from './suggested-time';

/** Local time on 2026-12-01 (the tests build local dates, so any timezone works). */
const at = (hour: number, minute: number) => new Date(2026, 11, 1, hour, minute);
const today = { year: 2026, month: 12, day: 1 };

describe('suggestedTaskTime', () => {
	it('proposes 9:30 for another day, whatever the time now', () => {
		expect(suggestedTaskTime({ year: 2026, month: 12, day: 2 }, at(13, 5))).toEqual(DEFAULT_TASK_TIME);
		expect(suggestedTaskTime({ year: 2026, month: 11, day: 30 }, at(13, 5))).toEqual(DEFAULT_TASK_TIME);
		expect(suggestedTaskTime({ year: 2027, month: 12, day: 1 }, at(13, 5))).toEqual(DEFAULT_TASK_TIME);
	});

	it('proposes 9:30 when no day is picked', () => {
		expect(suggestedTaskTime(undefined, at(13, 5))).toEqual(DEFAULT_TASK_TIME);
	});

	it('proposes 9:30 for today until 9:30 has passed', () => {
		expect(suggestedTaskTime(today, at(7, 0))).toEqual({ hour: 9, minute: 30 });
		expect(suggestedTaskTime(today, at(9, 29))).toEqual({ hour: 9, minute: 30 });
	});

	it('proposes the next full hour for today once 9:30 has passed', () => {
		expect(suggestedTaskTime(today, at(9, 30))).toEqual({ hour: 10, minute: 0 });
		expect(suggestedTaskTime(today, at(13, 5))).toEqual({ hour: 14, minute: 0 });
		expect(suggestedTaskTime(today, at(13, 0))).toEqual({ hour: 14, minute: 0 });
		expect(suggestedTaskTime(today, at(22, 59))).toEqual({ hour: 23, minute: 0 });
	});

	it('stays today after 23:00 (23:59)', () => {
		expect(suggestedTaskTime(today, at(23, 0))).toEqual({ hour: 23, minute: 59 });
		expect(suggestedTaskTime(today, at(23, 58))).toEqual({ hour: 23, minute: 59 });
	});
});
