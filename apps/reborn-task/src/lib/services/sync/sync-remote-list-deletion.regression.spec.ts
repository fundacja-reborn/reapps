import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression (2026-12-26, native release smoke): a list deleted in the browser
 * stayed on the phone. The list pull saved what the server sent and never
 * dropped a list the server no longer had, so every other device kept it (and
 * the tasks deleted with it) until the next sign-in. The decision rules are
 * unit-tested in remote-list-deletion.spec.ts; these source assertions pin the
 * wiring around them, where a mistake deletes local data. Source-level for the
 * same reason as sync-lists.empty-pull.regression.spec.ts: the sync engine
 * needs IndexedDB, cryptoManager and $app modules.
 */
const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf-8');

function slice(source: string, from: string, to: string): string {
	const start = source.indexOf(from);
	const end = source.indexOf(to, start + from.length);
	expect(start).toBeGreaterThan(-1);
	expect(end).toBeGreaterThan(start);
	return source.slice(start, end);
}

describe('task sync - a list deleted on another device is dropped here', () => {
	it('takes the list snapshot before the request, not after', () => {
		const body = slice(
			read('./sync-lists.service.ts'),
			'async syncLists()',
			'private async createDefaultList'
		);
		const snapshot = body.indexOf('const syncedBeforePull');
		const request = body.indexOf("this.apiClient.get<ListEncrypted[]>('tasklists')");
		expect(snapshot).toBeGreaterThan(-1);
		expect(request).toBeGreaterThan(snapshot);
	});

	it('names missing lists only after a non-empty server answer', () => {
		const body = slice(
			read('./sync-lists.service.ts'),
			'async syncLists()',
			'private async createDefaultList'
		);
		// Reset at the start, so a failed pull names nothing.
		expect(body.indexOf('this.missingOnServer = [];')).toBeLessThan(
			body.indexOf("this.apiClient.get<ListEncrypted[]>('tasklists')")
		);
		// The empty-answer branch returns before the comparison.
		const emptyBranch = body.indexOf('if (lists.length === 0)');
		const compare = body.indexOf('listsMissingOnServer({');
		expect(emptyBranch).toBeGreaterThan(-1);
		expect(compare).toBeGreaterThan(emptyBranch);
		const between = body.slice(emptyBranch, compare);
		expect(between.match(/return 0;/g)?.length).toBe(2);
	});

	it('takes the task snapshot before the request and keeps the answer only when complete', () => {
		const body = slice(
			read('./sync-tasks.service.ts'),
			'async syncTasks()',
			'private async hasPendingSoftDelete'
		);
		const snapshot = body.indexOf('const syncedBeforePull');
		const request = body.indexOf("this.apiClient.get<TaskEncrypted[]>('tasks')");
		expect(snapshot).toBeGreaterThan(-1);
		expect(request).toBeGreaterThan(snapshot);
		expect(body.indexOf('this.pulled = null;')).toBeLessThan(snapshot);
		expect(body).toContain('if (Array.isArray(response.data) && deletedTasks) {');
	});

	it('runs after the pulls of both sync paths', () => {
		const source = read('./sync.service.ts');
		for (const [from, to] of [
			['private async _doInitialSync', 'private async dropListsDeletedElsewhere'],
			['async periodicSync()', 'async syncToServer()']
		]) {
			const body = slice(source, from, to);
			const subtasks = body.indexOf('this.subtasksService.syncSubtasks()');
			const drop = body.indexOf('await this.dropListsDeletedElsewhere();');
			expect(subtasks).toBeGreaterThan(-1);
			expect(drop).toBeGreaterThan(subtasks);
			expect(drop).toBeLessThan(body.indexOf('taskCounts.refresh()'));
		}
	});

	it('drops nothing without a complete pull and keeps a list that still holds tasks', () => {
		const body = slice(
			read('./sync.service.ts'),
			'private async dropListsDeletedElsewhere',
			'scheduleSyncSoon(): void'
		);
		const guard = body.indexOf('if (!pulled || this.anyPullFailed()) {');
		expect(guard).toBeGreaterThan(-1);
		expect(guard).toBeLessThan(body.indexOf('planRemoteListDeletion({'));

		// The list goes only after its tasks were read again and none is left.
		const reread = body.indexOf("await taskStore.query('task_list_id', listId)");
		const keep = body.indexOf('if (stillThere.length > 0) {');
		const remove = body.indexOf('await listStore.delete(listId)');
		expect(reread).toBeGreaterThan(-1);
		expect(keep).toBeGreaterThan(reread);
		expect(remove).toBeGreaterThan(keep);
		expect(body.match(/listStore\.delete\(/g)?.length).toBe(1);
	});
});

describe('task sync - work added to a list that was deleted elsewhere can still be saved', () => {
	it('creates a task in the list it is in now, not the one it was queued with', () => {
		const body = slice(
			read('./sync-tasks.service.ts'),
			'async syncTaskOperation',
			"case 'update': {"
		);
		const local = body.indexOf('const localTask = await taskStore.get(taskData.id);');
		const post = body.search(/this\.apiClient\.post<TaskEncrypted>\(\s*'tasks',\s*createBody,/);
		expect(local).toBeGreaterThan(-1);
		expect(post).toBeGreaterThan(local);
		expect(body).toContain('{ ...taskData, task_list_id: localTask.task_list_id }');
		// The stale queued copy must not be what is sent.
		expect(body).not.toMatch(/post<TaskEncrypted>\(\s*'tasks',\s*taskData\b/);
	});

	it('takes a list that is already gone on the server as deleted', () => {
		const body = slice(read('./sync-lists.service.ts'), "case 'delete': {", 'ensureOperationOk(');
		// The list itself, not the list its tasks were to move to (same status):
		// see sync-queue-retry.regression.spec.ts.
		expect(body).toMatch(
			/!deleteResponse\.success &&\s+deleteResponse\.status === 404 &&\s+deleteResponse\.error === LIST_NOT_FOUND/
		);
	});
});
