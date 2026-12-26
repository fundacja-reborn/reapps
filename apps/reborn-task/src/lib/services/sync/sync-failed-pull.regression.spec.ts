import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression (2026-12-26): a sync whose pulls failed counted as complete.
 *
 * The three pulls (lists, tasks, subtasks) never throw, so that one failed
 * entity does not stop the others. Nothing told the orchestrator, though:
 * with the server answering 500 to all three, initialSync() still reported
 * "complete" and set lastSyncedAt. After a sign-in (empty local database)
 * that gave, measured in the browser with the three requests failing:
 *   - "No tasks" in the list and "Synced" in the indicator, for an account
 *     with 16 tasks on the server, and
 *   - a second default list: the post-sync safety net saw no lists on the
 *     device, created one and queued it for the server.
 *
 * Source-level for the same reason as sync.push-rejection.spec.ts: the sync
 * engine needs IndexedDB, cryptoManager and $app modules that are impractical
 * to wire up in Node. What the lists and the indicator make of the result is
 * tested for real in stores/sync-status.store.spec.ts.
 */
const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf-8');

const base = read('./sync-base.service.ts');
const orchestrator = read('./sync.service.ts');

function between(source: string, from: string, to: string): string {
	const start = source.indexOf(from);
	const end = source.indexOf(to, start + from.length);
	expect(start, from).toBeGreaterThan(-1);
	expect(end, to).toBeGreaterThan(start);
	return source.slice(start, end);
}

describe('task sync - a pull that failed is reported to the orchestrator', () => {
	it('the base service keeps the outcome of the last pull', () => {
		expect(base).toMatch(/private pullFailed = false;/);
		expect(base).toMatch(/get lastPullFailed\(\): boolean \{\s*return this\.pullFailed;/);
		expect(base).toMatch(/protected beginPull\(\): void \{\s*this\.pullFailed = false;/);
		expect(base).toMatch(/protected failPull\(\): void \{\s*this\.pullFailed = true;/);
	});

	it.each([
		['lists', './sync-lists.service.ts', 'async syncLists()', 'private async createDefaultList'],
		['tasks', './sync-tasks.service.ts', 'async syncTasks()', 'return serverUpdates;'],
		['subtasks', './sync-subtasks.service.ts', 'async syncSubtasks()', '\n\t/**']
	])('the %s pull resets it first and sets it wherever it gives up', (_, file, from, to) => {
		const body = between(read(file), from, to);

		// Reset before the request, outside the try: a pull that throws on its
		// first line still starts from "not failed".
		expect(body.indexOf('this.beginPull();')).toBeGreaterThan(-1);
		expect(body.indexOf('this.beginPull();')).toBeLessThan(body.indexOf('try {'));

		// A non-success response the error handler let through (expired session).
		expect(body).toMatch(/if \(!response\.success\) \{\s*this\.failPull\(\);\s*return/);
		// A success without the data is not "the account has none".
		const noData = body.indexOf('!Array.isArray(response.data)');
		expect(noData).toBeGreaterThan(-1);
		expect(body.slice(noData, noData + 260)).toContain('this.failPull();');
		// Anything thrown: the catch swallows it, and says so.
		const swallowed = body.lastIndexOf('} catch (error: unknown) {');
		expect(body.slice(swallowed)).toContain('this.failPull();');
	});
});

describe('task sync - a sync with a failed pull is not complete', () => {
	it('initialSync() ends as failed and leaves lastSyncedAt alone', () => {
		const body = between(orchestrator, 'private async _doInitialSync', '} catch (error');

		const check = body.indexOf('if (this.anyPullFailed()) {');
		const complete = body.indexOf("stage: 'complete'");
		const synced = body.indexOf('lastSyncedAt.set(');
		expect(check).toBeGreaterThan(body.indexOf('this.subtasksService.syncSubtasks()'));
		expect(complete).toBeGreaterThan(check);
		expect(synced).toBeGreaterThan(check);

		const failedBranch = body.slice(check, complete);
		expect(failedBranch).toMatch(/isInProgress:\s*false,\s*stage:\s*'failed'/);
		expect(failedBranch).toMatch(/return;\s*\}/);
		expect(failedBranch).not.toContain('lastSyncedAt.set(');
	});

	it('periodicSync() leaves lastSyncedAt alone as well', () => {
		const body = between(orchestrator, 'async periodicSync()', '} catch (error');

		const check = body.indexOf('if (this.anyPullFailed()) {');
		const synced = body.indexOf('lastSyncedAt.set(');
		expect(check).toBeGreaterThan(body.indexOf('this.subtasksService.syncSubtasks()'));
		expect(synced).toBeGreaterThan(check);
		expect(body.slice(check, synced)).toMatch(/return;\s*\}/);
	});

	it('anyPullFailed() asks all three pulls', () => {
		const body = between(orchestrator, 'private anyPullFailed(): boolean {', '\n\t}');
		expect(body).toContain('this.listsService.lastPullFailed');
		expect(body).toContain('this.tasksService.lastPullFailed');
		expect(body).toContain('this.subtasksService.lastPullFailed');
	});
});

describe('task sync - no default list from a device that has not seen the account', () => {
	it('hasPulledAccountData() is true only after a sync that set lastSyncedAt', () => {
		const body = between(orchestrator, 'hasPulledAccountData(): boolean {', '\n\t}');
		expect(body).toMatch(/return get\(lastSyncedAt\) !== null;/);
	});

	it('the safety net after the sign-in sync waits for it', () => {
		const auth = read('../auth-operations.service.ts');
		const chain = between(
			auth,
			'// Ensure default list exists after sync',
			'ensureDefaultList(userId)'
		);
		expect(chain).toMatch(/if \(userId && syncService\.hasPulledAccountData\(\)\) \{/);
	});

	it('the first-run retry in the app shell waits for it', () => {
		const shell = read('../../../routes/(app)/+layout.svelte');
		const retry = between(shell, '// If still no lists, create default', 'ensureDefaultList(');
		expect(retry).toMatch(
			/if \(\$activeLists\.length === 0 && syncService\.hasPulledAccountData\(\)\) \{/
		);
	});

	it('nothing else creates a default list for an account', () => {
		// The local-only branches (no server to duplicate on) and the list
		// pull itself, which creates one only for a real empty array.
		const files = ['../auth-operations.service.ts', '../../../routes/(app)/+layout.svelte'];
		const calls = files.flatMap((f) => read(f).match(/\.ensureDefaultList\(/g) ?? []);
		expect(calls).toHaveLength(4);
	});
});
