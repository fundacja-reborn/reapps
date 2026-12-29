/**
 * The toast after a task was ticked off or reopened in a list.
 *
 * Completing a recurring task creates its next instance at once, and in a list
 * sorted by due date that instance often lands in the folded "later" group
 * (due-horizon.ts). The toast says when it is due, so the task does not look
 * like it simply went away. Worded like the due date on a task row: "tomorrow",
 * "in 3 days", or the date in the format from the settings.
 */

import { get } from 'svelte/store';
import { toastStore } from '@reborn/ui';
import { isolateInDirection, textDirection } from '@reborn/i18n';
import { t, locale } from '$lib/stores/i18n.store';
import { dateFormat, timeFormat } from '$lib/stores/app-settings.store';
import { formatDueDate } from './task-formatting.service';
import type { NextOccurrence } from './recurrence.service';
import type { CompletionToggle } from './task-operations.service';

/** The due date as a task row words it, kept in one piece inside the sentence. */
function dueLabel(next: NextOccurrence): string {
	const due = formatDueDate(
		next.due_date,
		next.has_time,
		get(locale) || 'en',
		get(t),
		get(dateFormat),
		get(timeFormat)
	);
	if (!due) return '';
	const label =
		due.relativeText && due.text
			? `${due.relativeText}, ${due.text}`
			: due.relativeText || due.text;
	return label ? isolateInDirection(label, get(textDirection)) : '';
}

/**
 * Raises the toast for a finished `toggleCompleted`. For an instance of a
 * recurring task it waits for the next instance, a moment after the save.
 */
export function announceCompletion(toggle: CompletionToggle): void {
	if (!toggle.completed) {
		toastStore.success(get(t)('task.success.uncompleted'));
		return;
	}
	if (!toggle.nextOccurrence) {
		toastStore.success(get(t)('task.success.completed'));
		return;
	}

	const announce = (next: NextOccurrence | null) => {
		const date = next ? dueLabel(next) : '';
		toastStore.success(
			date
				? get(t)('task.success.completed_next', { values: { date } })
				: get(t)('task.success.completed')
		);
	};
	// The promise does not reject; if it ever does, the task is still completed.
	toggle.nextOccurrence.then(announce, () => announce(null));
}
