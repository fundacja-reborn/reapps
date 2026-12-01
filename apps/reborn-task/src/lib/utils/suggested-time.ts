/**
 * The time the date pickers propose for a task that has no time yet.
 *
 * 9:30 by default. For today, once 9:30 has passed, the next full hour
 * instead (13:05 -> 14:00): a proposal in the past is one the user always has
 * to change (decision 2026-12-01). After 23:00 the next full hour would be
 * tomorrow, so it is 23:59.
 */

export interface TimeOfDay {
	hour: number;
	minute: number;
}

/** Proposed for any day other than today, and today until it has passed. */
export const DEFAULT_TASK_TIME: TimeOfDay = { hour: 9, minute: 30 };

/** A calendar day (`month` 1-12), as `@internationalized/date` has it. */
export interface CalendarDay {
	year: number;
	month: number;
	day: number;
}

export function suggestedTaskTime(day: CalendarDay | undefined, now: Date = new Date()): TimeOfDay {
	const isToday =
		!!day &&
		day.year === now.getFullYear() &&
		day.month === now.getMonth() + 1 &&
		day.day === now.getDate();
	if (!isToday) return DEFAULT_TASK_TIME;
	const minutesNow = now.getHours() * 60 + now.getMinutes();
	if (minutesNow < DEFAULT_TASK_TIME.hour * 60 + DEFAULT_TASK_TIME.minute) return DEFAULT_TASK_TIME;
	const nextHour = now.getHours() + 1;
	return nextHour <= 23 ? { hour: nextHour, minute: 0 } : { hour: 23, minute: 59 };
}
