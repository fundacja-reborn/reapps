import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression (2026-12-26, native release smoke): the offline queue sent an
 * operation once. A failed request (a weak connection, a server restart, a
 * parent that had not arrived yet) left it `failed`, a closed app left it
 * `in_progress`, and no later sync picked either up: the change stayed on
 * that device. A tap on "Sync error" then removed the failed operations.
 *
 * The rules are unit-tested in operation-queue.spec.ts; these source
 * assertions pin the wiring around them. Source-level for the same reason as
 * sync.push-rejection.spec.ts: the sync engine needs IndexedDB, cryptoManager
 * and $app modules.
 */
const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf-8');

function slice(source: string, from: string, to: string): string {
	const start = source.indexOf(from);
	const end = source.indexOf(to, start + from.length);
	expect(start, from).toBeGreaterThan(-1);
	expect(end, to).toBeGreaterThan(start);
	return source.slice(start, end);
}

describe('task sync - the queue sends a failed operation again', () => {
	it('reads every queued operation, not only the pending ones', () => {
		const store = read('../../stores/offline-operations.store.ts');
		const body = slice(store, 'async getQueuedOperations()', 'async loadOperations()');
		expect(body).toMatch(/all\.filter\(isQueued\)/);
		expect(store).not.toMatch(/getPendingOperations/);

		const run = slice(
			read('./sync.service.ts'),
			'private async sendQueuedOperations',
			'private async processOperation'
		);
		expect(run).toMatch(/this\.offlineService\.getQueuedOperations\(\)/);
		expect(run).toMatch(/prepareQueueRun\(queuedOperations\)/);
	});

	it('runs one queue run at a time, in this tab and across tabs', () => {
		const service = read('./sync.service.ts');
		const entry = slice(
			service,
			'syncOfflineOperations(options: SyncRunOptions = {})',
			'private async runOfflineOperations'
		);
		// Chained, not started side by side.
		expect(entry).toMatch(/this\.queueRuns\.then\(\(\) => this\.runOfflineOperations\(options\)\)/);

		const run = slice(
			service,
			'private async runOfflineOperations',
			'private async sendQueuedOperations'
		);
		// The lock itself is tested in operation-queue-lock.spec.ts.
		expect(run).toMatch(/withQueueLock\(/);
	});

	it('reads the queue into the reactive list after a run (another tab may have sent it)', () => {
		const run = slice(
			read('./sync.service.ts'),
			'private async sendQueuedOperations',
			'private async processOperation'
		);
		expect(run).toMatch(/await this\.offlineService\.refreshOperations\(\);/);
		expect(read('./sync-offline.service.ts')).toMatch(
			/async refreshOperations\(\): Promise<void> \{\s+await offlineOperationsStore\.loadOperations\(\);/
		);
	});

	it('keeps a failed operation queued, and gives up a refusal only when asked to', () => {
		const run = slice(
			read('./sync.service.ts'),
			'private async sendQueuedOperations',
			'private async processOperation'
		);
		expect(run).toMatch(/options\.giveUpRefused === true/);
		// A refusal that depends on something still waiting is not a verdict.
		expect(run).toMatch(/!dependencyIds\(operation\)\.some\(\(id\) => stillWaiting\.has\(id\)\)/);
		expect(run).toMatch(/stillWaiting\.add\(operation\.entityId\)/);
		expect(run).toMatch(/if \(verdict\.stopRun\)/);
	});

	it('only the sync indicators ask to give up, and neither removes operations itself', () => {
		for (const file of [
			'../../components/sync/SyncStatusFooter.svelte',
			'../../components/sync/SyncStatusIndicator.svelte'
		]) {
			const source = read(file);
			expect(source, file).toMatch(
				/giveUpRefused: \$syncStatus\.status === 'error' && \$syncStatus\.failedCount > 0/
			);
			expect(source, file).not.toMatch(/removeOperation/);
			expect(source, file).not.toMatch(/cleanup_result/);
		}

		const service = read('./sync.service.ts');
		// periodicSync() and syncToServer() never pass the option.
		expect(service.match(/this\.syncOfflineOperations\(\)/g)?.length).toBe(2);
		expect(service.match(/this\.syncOfflineOperations\(options\)/g)?.length).toBe(1);
	});

	it('sends each operation under its own id as the Idempotency-Key, without in-request retries', () => {
		const base = slice(
			read('./sync-base.service.ts'),
			'protected operationRequest(',
			'protected async retryWithBackoff'
		);
		expect(base).toMatch(/retries: 0/);
		expect(base).toMatch(/'Idempotency-Key': operation\.id/);

		const pushes: [string, string, string, number][] = [
			['./sync-lists.service.ts', 'async syncListOperation(', '\n}\n', 3],
			['./sync-tasks.service.ts', 'async syncTaskOperation(', '\n}\n', 4],
			['./sync-subtasks.service.ts', 'async syncSubtaskOperation(', '\n}\n', 3]
		];
		for (const [file, from, to, requests] of pushes) {
			const body = slice(read(file), from, to);
			expect(body, file).toMatch(/const request = this\.operationRequest\(operation\);/);
			const calls = body.match(/this\.apiClient\.(post|put|delete)[^;]*;/g) ?? [];
			expect(calls.length, file).toBe(requests);
			for (const call of calls) expect(call, file).toMatch(/\brequest\s*\)/);
		}
	});

	it('counts a delete of something the server no longer has as done', () => {
		const lists = slice(read('./sync-lists.service.ts'), "case 'delete': {", '\n}\n');
		// Only "List not found": "Target list not found" has the same status and
		// means the list is still there.
		expect(lists).toMatch(
			/deleteResponse\.status === 404 &&\s+deleteResponse\.error === LIST_NOT_FOUND/
		);
		expect(read('./sync-lists.service.ts')).toMatch(/const LIST_NOT_FOUND = 'List not found';/);

		const subtasks = slice(read('./sync-subtasks.service.ts'), "case 'delete': {", '\n}\n');
		expect(subtasks.indexOf('deleteResponse.status === 404')).toBeGreaterThan(-1);
		expect(subtasks.indexOf('deleteResponse.status === 404')).toBeLessThan(
			subtasks.indexOf('ensureOperationOk(')
		);

		const tasks = slice(read('./sync-tasks.service.ts'), "case 'delete': {", '\n}\n');
		expect(tasks.match(/deleteResponse\.status === 404/g)?.length).toBe(2);
	});

	it('the pulls keep their hands off an entity with any queued operation', () => {
		const tasks = read('./sync-tasks.service.ts');
		// A status list here once left an in-flight operation unguarded.
		expect(tasks).not.toMatch(/op\.status === '(pending|failed)'/);
		expect(tasks.match(/isQueued\(op\)/g)?.length).toBe(4);
		expect(read('./sync-lists.service.ts')).toMatch(
			/op\.entityType === 'task_list' && isQueued\(op\)/
		);
	});

	it('queues the default list when the server did not accept it, not only when the request threw', () => {
		const body = slice(
			read('./sync-lists.service.ts'),
			'private async createDefaultList',
			'async syncListOperation('
		);
		const queued = body.indexOf('await addOperation({');
		expect(queued).toBeGreaterThan(-1);
		// Outside the catch block: reached for a non-success answer as well.
		expect(body.slice(0, queued)).toMatch(/if \(created\) \{[\s\S]*\} else \{/);
	});
});
