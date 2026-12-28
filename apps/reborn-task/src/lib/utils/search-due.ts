/**
 * The moment a task's due date stands for in search (`due:`, `is:overdue`).
 *
 * A due date with a time is that moment. A due date without one is stored as
 * midnight UTC of the chosen day and the app treats it as the whole day: the
 * task is "today" until the day ends and only then moves to Overdue. Search
 * read the stored midnight as a moment, so `is:overdue` listed a task that is
 * due today from the first hours of the morning. The day is therefore
 * represented by its last millisecond: every `due:` operator still sees the
 * same day, and `is:overdue` turns true when the Overdue view does.
 *
 * The day is the local day of the stored moment, the reading the Today,
 * Overdue and Upcoming views use, so search and the views agree.
 */
export function searchDueAt(
	dueDate: string | null | undefined,
	hasTime: boolean | undefined
): Date | null {
	if (!dueDate) return null;
	const due = new Date(dueDate);
	if (Number.isNaN(due.getTime())) return null;
	if (hasTime) return due;
	return new Date(due.getFullYear(), due.getMonth(), due.getDate(), 23, 59, 59, 999);
}
