import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, relative, resolve } from 'path';

/**
 * Regression: "No tasks" (and "No lists") shown before the app knows it.
 *
 * After a sign-in the local database is empty until the first sync of the
 * session has brought the account's data in. A view that says "No tasks"
 * during that time tells the user their tasks are gone. The sidebar list has
 * had both guards since #817 / #819; the route pages and the lists panel did
 * not, and the page of a filter view sits in the phone layout's off-screen
 * detail panel, where a screen reader still reaches it (measured on the
 * Android emulator on 2026-12-26: "No tasks" in the document for about 0.1 s
 * after a sign-in, with 16 tasks on the server).
 *
 * The rule, pinned here for every place that renders one of these texts:
 *   - never while the first sync of the session runs ($isInitialSync), and
 *   - for the texts that read the task index, only once the index has been
 *     read (taskIndex.isReady): before that an empty index means "not loaded".
 *
 * The start-up effect announces the sync before it reads anything
 * (initial-sync-trigger.regression.spec.ts), so $isInitialSync is up before
 * these views are on screen.
 */
const src = resolve(__dirname, '..');

function svelteFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return svelteFiles(path);
		return entry.name.endsWith('.svelte') ? [path] : [];
	});
}

const files = svelteFiles(src).map((path) => ({
	name: relative(src, path),
	source: readFileSync(path, 'utf-8')
}));

/** The markup before `key`, back to the `{#if` that opens its chain of branches. */
function chainBefore(source: string, key: string): string {
	const at = source.indexOf(key);
	// Two levels up: the text sits in an {:else} branch of a chain that is
	// itself inside the "the list is empty" block.
	const inner = source.lastIndexOf('{#if', at);
	const outer = source.lastIndexOf('{#if', inner - 1);
	return source.slice(outer === -1 ? inner : outer, at);
}

describe('re/task - an empty state is shown only once it is known (regression)', () => {
	it('"No tasks": every view waits for the task index and for the first sync', () => {
		const users = files.filter((f) => f.source.includes("$t('task.empty_state'"));
		expect(users.map((f) => f.name).sort()).toEqual([
			'lib/components/layout/sidebar/SidebarTaskList.svelte',
			'routes/(app)/all/+page.svelte',
			'routes/(app)/no-date/+page.svelte',
			'routes/(app)/overdue/+page.svelte',
			'routes/(app)/today/+page.svelte',
			'routes/(app)/upcoming/+page.svelte'
		]);

		for (const { name, source } of users) {
			const chain = chainBefore(source, "$t('task.empty_state'");
			const firstSync = chain.indexOf('$isInitialSync}');
			const indexRead = chain.indexOf('{:else if taskIndex.isReady}');
			expect(firstSync, name).toBeGreaterThan(-1);
			// The index guard is the branch the text sits in, after the
			// first-sync branch of the same chain.
			expect(indexRead, name).toBeGreaterThan(firstSync);
			expect(chain.slice(indexRead), name).not.toMatch(/\{:else\}|\{\/if\}/);
		}
	});

	it('"No tasks in this list" and "No lists" wait for the first sync', () => {
		for (const [file, key] of [
			['lib/components/tasks/TaskList.svelte', "$t('task.empty_list')"],
			['lib/components/layout/sidebar/TaskListsPanel.svelte', "$t('taskList.empty'"]
		] as const) {
			const users = files.filter((f) => f.source.includes(key));
			expect(users.map((f) => f.name)).toEqual([file]);

			const chain = chainBefore(users[0].source, key);
			const firstSync = chain.indexOf('{:else if $isInitialSync}');
			expect(firstSync, file).toBeGreaterThan(-1);
			// The text is the last branch of that chain.
			expect(chain.slice(firstSync), file).toMatch(/\{:else\}\s*<p[^>]*>\s*\{?$/);
		}
	});

	it('the lists page keeps its skeleton while the first sync runs', () => {
		const users = files.filter((f) => f.source.includes("$t('taskList.no_lists_yet')"));
		expect(users.map((f) => f.name)).toEqual(['routes/(app)/lists/+page.svelte']);

		const source = users[0].source;
		const skeleton = source.indexOf('{#if isLoading || $isInitialSync}');
		expect(skeleton).toBeGreaterThan(-1);
		expect(source.indexOf("$t('taskList.no_lists_yet')")).toBeGreaterThan(
			source.indexOf('{:else}', skeleton)
		);
	});
});
