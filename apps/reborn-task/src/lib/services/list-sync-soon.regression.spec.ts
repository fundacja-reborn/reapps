import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * A new list and a deleted list are pushed right away.
 *
 * Every change in re/task queues an offline operation and schedules a sync
 * 1.5 s later (`scheduleSyncSoon`). Creating a list and deleting one queued
 * the operation and stopped there, so they waited for the periodic sync, up
 * to 5 minutes, with "Pending sync" in the footer. A deleted list stayed on
 * the account's other devices that long (seen on 2026-12-26: two deletions
 * reached the server 75 s later, when the tab became visible again).
 *
 * Source-level: the service and the layout pull in IndexedDB, crypto and
 * SvelteKit modules that are impractical to mount here.
 */

const SRC = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(SRC, path), 'utf-8');

function between(src: string, from: string, to: string): string {
	const start = src.indexOf(from);
	expect(start, `not found: ${from}`).toBeGreaterThan(-1);
	const end = src.indexOf(to, start + from.length);
	expect(end, `not found after ${from}: ${to}`).toBeGreaterThan(start);
	return src.slice(start, end);
}

/** The sync is scheduled after the operation is queued, in the same function. */
function expectSyncAfterQueue(body: string): void {
	const queued = body.indexOf('await addOperation(');
	const scheduled = body.indexOf('syncService.scheduleSyncSoon()');
	expect(queued, 'the operation is not queued').toBeGreaterThan(-1);
	expect(scheduled, 'no sync is scheduled after the operation').toBeGreaterThan(queued);
}

describe('list changes are pushed right away', () => {
	const service = read('lib/services/list-operations.service.ts');

	it('a new list', () => {
		expectSyncAfterQueue(between(service, 'async createList(', "logger.error('Failed to create list'"));
	});

	it('a renamed list', () => {
		expectSyncAfterQueue(between(service, 'async updateList(', "logger.error('Failed to update list'"));
	});

	it('a deleted list', () => {
		const layout = read('routes/(app)/+layout.svelte');
		expectSyncAfterQueue(
			between(layout, 'async function handleListDeleteConfirm(', 'await taskListStore.loadLists();')
		);
	});
});
