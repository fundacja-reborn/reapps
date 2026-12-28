/**
 * A due date without a time is a calendar day, not a moment.
 *
 * It is stored as midnight UTC of the chosen day: the date picker writes it
 * that way, and reminders and shared snapshots read the day from the UTC
 * fields. Read with the local clock, that moment is the evening before for
 * everyone west of UTC, so a task due on the 30th was labelled the 29th, sat in
 * Today a day early and turned overdue on its own day (New York, Los Angeles,
 * São Paulo). East of UTC the local reading happens to land on the same day,
 * which is why it went unnoticed.
 *
 * Everything that needs the day, or a moment to compare with the local clock,
 * goes through these functions. A due date with a time is a moment and passes
 * through unchanged.
 */

/**
 * The due date on the local clock: the moment itself when it has a time, the
 * start of its calendar day when it has none.
 */
export function dueDateLocal(dueDate: string, hasTime: boolean | undefined): Date {
	const stored = new Date(dueDate);
	if (hasTime || Number.isNaN(stored.getTime())) return stored;
	return new Date(stored.getUTCFullYear(), stored.getUTCMonth(), stored.getUTCDate());
}

/** `dueDateLocal` as a timestamp, for filters and sorting over the whole index. */
export function dueTimeLocal(dueDate: string, hasTime: boolean | undefined): number {
	return dueDateLocal(dueDate, hasTime).getTime();
}

/**
 * The stored form of a due date without a time: midnight UTC of the calendar
 * day that `day` falls on by the local clock.
 */
export function dateOnlyDueDate(day: Date): string {
	return new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate())).toISOString();
}

/** The start of the local day `days` days after the day of `now`. */
export function startOfLocalDay(now: Date, days = 0): Date {
	return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
}

/** The dated views of the task list. */
export type DueSection = 'today' | 'overdue' | 'upcoming';

/** The moment and the local day boundaries the dated views compare against, taken once per pass. */
export interface DueDayBounds {
	now: number;
	todayStart: number;
	tomorrowStart: number;
}

export function dueDayBounds(now: Date = new Date()): DueDayBounds {
	return {
		now: now.getTime(),
		todayStart: startOfLocalDay(now).getTime(),
		tomorrowStart: startOfLocalDay(now, 1).getTime()
	};
}

/**
 * Whether a due date belongs to a dated view. Today is the whole local day and
 * Upcoming is today and everything after.
 *
 * Overdue is what the task row marks as overdue: a day that is over, or a time
 * that has passed, today included. A task due today at 9:00 is therefore in
 * Today and, from 9:00, in Overdue as well; a task due today without a time
 * is overdue only from tomorrow.
 */
export function dueInSection(
	section: DueSection,
	dueDate: string,
	hasTime: boolean | undefined,
	bounds: DueDayBounds
): boolean {
	const due = dueTimeLocal(dueDate, hasTime);
	switch (section) {
		case 'today':
			return due >= bounds.todayStart && due < bounds.tomorrowStart;
		case 'overdue':
			return hasTime ? due < bounds.now : due < bounds.todayStart;
		case 'upcoming':
			return due >= bounds.todayStart;
	}
}
