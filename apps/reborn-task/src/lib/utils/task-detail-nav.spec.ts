import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { layoutStore } from '$lib/stores/layout.store';
import { taskDetailReturnRoute } from './task-detail-nav';

/**
 * Closing a task returns to the view it was opened from (decision of
 * 2026-06-15): the task's own list is often another view, so from "All" a
 * delete jumped to a list the user was not looking at. The task's removals
 * (delete from the header menu or the page, skip of a recurring instance)
 * all go through `goBackFromTaskDetail`.
 */

describe('taskDetailReturnRoute', () => {
	beforeEach(() => layoutStore.reset());

	it('returns to the filter view the task was opened from', () => {
		layoutStore.setSection('all');
		expect(taskDetailReturnRoute('list-1')).toBe('/all');
		layoutStore.setSection('today');
		expect(taskDetailReturnRoute('list-1')).toBe('/today');
	});

	it('returns to the task list in the lists section', () => {
		layoutStore.setSection('lists');
		expect(taskDetailReturnRoute('list-1')).toBe('/lists/list-1');
		expect(taskDetailReturnRoute(null)).toBeNull();
	});
});

describe('removing the open task', () => {
	// Paths from `__dirname`: this app's tests run in a DOM environment.
	const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
	const body = (source: string, start: RegExp) => {
		const from = source.search(start);
		expect(from).toBeGreaterThan(-1);
		const next = source.slice(from + 1).search(/\n\t(async )?(function|[a-zA-Z]+\()/);
		return source.slice(from, next === -1 ? undefined : from + 1 + next);
	};

	it('goes back to the view the task was opened from, never to its list', () => {
		const service = read('../services/task-detail.service.ts');
		const layout = read('../../routes/(app)/+layout.svelte');
		const removals = [
			body(service, /\n\tasync deleteTask\(/),
			body(service, /\n\tasync skipInstance\(/),
			body(layout, /\n\tasync function handleTaskDelete\(/)
		];
		for (const removal of removals) {
			expect(removal).toContain('goBackFromTaskDetail(');
			expect(removal).not.toMatch(/goto\(`\/lists\//);
		}
	});
});
