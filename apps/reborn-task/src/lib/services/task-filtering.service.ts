import type { TaskListItem } from '$lib/services/task-title-index.svelte';
import { dueDayBounds, dueInSection } from '$lib/utils/due-day';

export type FilterOption = 'all' | 'starred' | 'overdue' | 'today' | 'upcoming' | 'no_date';

export interface TaskFilters {
	option: FilterOption;
}

/**
 * Checks whether a task matches the given filter criteria.
 */
export function matchesFilters(task: TaskListItem, filters?: TaskFilters): boolean {
	if (!filters || filters.option === 'all') return true;

	switch (filters.option) {
		case 'starred':
			return task.is_starred;
		case 'no_date':
			return !task.due_date;
		case 'overdue':
			if (!task.due_date || task.is_completed) return false;
			return dueInSection('overdue', task.due_date, task.has_time, dueDayBounds());
		case 'today':
		case 'upcoming':
			if (!task.due_date) return false;
			return dueInSection(filters.option, task.due_date, task.has_time, dueDayBounds());
		default:
			return true;
	}
}

/**
 * Partitions tasks into active and completed, optionally applying filters.
 */
export function partitionTasks(
	tasks: TaskListItem[],
	filters?: TaskFilters
): { activeTasks: TaskListItem[]; completedTasks: TaskListItem[] } {
	const activeTasks: TaskListItem[] = [];
	const completedTasks: TaskListItem[] = [];

	for (const task of tasks) {
		if (!matchesFilters(task, filters)) continue;

		if (task.is_completed) {
			completedTasks.push(task);
		} else {
			activeTasks.push(task);
		}
	}

	return { activeTasks, completedTasks };
}
