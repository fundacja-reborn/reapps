/**
 * The task-specific half of a backup import's decisions: does a list, task or
 * subtask on this device read the same as its version in the backup.
 *
 * The rules themselves (what happens to an entity once this is known) are
 * shared with re/notes and live in `@reborn/utils` (`decideBackupEntity`).
 * Pure: decrypted values in, verdict out. Mirrors `reborn-notes`
 * `backup-content-compare.ts`.
 *
 * What is compared is what the user made: names, text, dates, order. Left out
 * on purpose:
 *  - the list a task is on - the shared rules read it themselves, because a
 *    list that returns with the import is handled by putting the task back;
 *  - which list is the default one - the import never changes that;
 *  - `notification_sent` - bookkeeping of the reminder, flipped by the app when
 *    a reminder fires. A task whose only change is a fired reminder was not
 *    "changed in the app after the backup".
 */

export interface ComparableList {
	name: string;
	color?: string | null;
	icon?: string | null;
	order_index?: number | null;
}

export interface ComparableTask {
	title: string;
	description?: string | null;
	recurrence_rule?: string | null;
	parent_task_id?: string | null;
	is_template?: boolean | number | null;
	position?: number | null;
	is_completed?: boolean | null;
	is_starred?: boolean | null;
	is_recurring?: boolean | null;
	due_date?: string | null;
	has_time?: boolean | null;
	completed_at?: string | null;
	reminder_date?: string | null;
	next_occurrence_date?: string | null;
	recurrence_base_date?: string | null;
	completed_occurrences_count?: number | null;
}

export interface ComparableSubtask {
	title: string;
	is_completed?: boolean | null;
	position?: number | null;
}

const text = (value: string | null | undefined) => value ?? '';
const flag = (value: boolean | number | null | undefined) => value === true || value === 1;
const number = (value: number | null | undefined) => value ?? 0;

/** True when two lists are the same: name, looks and place in the order. */
export function sameListContent(a: ComparableList, b: ComparableList): boolean {
	return (
		a.name === b.name &&
		text(a.color) === text(b.color) &&
		text(a.icon) === text(b.icon) &&
		number(a.order_index) === number(b.order_index)
	);
}

/** True when two tasks read the same: text, dates, state, recurrence and place in the order. */
export function sameTaskContent(a: ComparableTask, b: ComparableTask): boolean {
	return (
		a.title === b.title &&
		text(a.description) === text(b.description) &&
		text(a.recurrence_rule) === text(b.recurrence_rule) &&
		text(a.parent_task_id) === text(b.parent_task_id) &&
		flag(a.is_template) === flag(b.is_template) &&
		number(a.position) === number(b.position) &&
		flag(a.is_completed) === flag(b.is_completed) &&
		flag(a.is_starred) === flag(b.is_starred) &&
		flag(a.is_recurring) === flag(b.is_recurring) &&
		text(a.due_date) === text(b.due_date) &&
		flag(a.has_time) === flag(b.has_time) &&
		text(a.completed_at) === text(b.completed_at) &&
		text(a.reminder_date) === text(b.reminder_date) &&
		text(a.next_occurrence_date) === text(b.next_occurrence_date) &&
		text(a.recurrence_base_date) === text(b.recurrence_base_date) &&
		number(a.completed_occurrences_count) === number(b.completed_occurrences_count)
	);
}

export function sameSubtaskContent(a: ComparableSubtask, b: ComparableSubtask): boolean {
	return (
		a.title === b.title &&
		flag(a.is_completed) === flag(b.is_completed) &&
		number(a.position) === number(b.position)
	);
}
