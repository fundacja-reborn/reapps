import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression: re/task opened with a restored master key (page reload, PWA
 * restart, first visit after signing in through re/notes) skipped the initial
 * pull on most fast loads. With an empty local database that is an empty app
 * showing "Synced".
 *
 * The pull on a cold start is started only by the `$session.hasE2E` effect in
 * the root layout, guarded by the one-shot `hasTriggeredInitialSync`. onMount's
 * `init()` also set that flag ("E2E already active on mount") without starting
 * any sync. `$session` trails the SessionManager (auth.store.ts attaches on a
 * 100 ms retry timer), so on a fast load `init()` finished first, the effect
 * then found the flag set and returned.
 *
 * The root layout pulls in IndexedDB, cryptoManager, $app and $env, which are
 * impractical to mount in Node, so these are source assertions that pin the
 * wiring (same approach as sync.push-rejection.spec.ts).
 */
const layout = readFileSync(resolve(__dirname, '../routes/+layout.svelte'), 'utf-8');
const syncService = readFileSync(resolve(__dirname, 'services/sync/sync.service.ts'), 'utf-8');

const SET_FLAG = /hasTriggeredInitialSync\s*=\s*true/g;

describe('re/task root layout - initial sync trigger (regression)', () => {
	it('sets the one-shot flag in exactly one place', () => {
		expect(layout.match(SET_FLAG) ?? []).toHaveLength(1);
	});

	it('sets it inside the hasE2E effect, which then starts the initial sync', () => {
		const start = layout.indexOf('if (hasTriggeredInitialSync) return;');
		const end = layout.indexOf('runSync().catch');
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);

		const effect = layout.slice(start, end);
		expect(effect.match(SET_FLAG) ?? []).toHaveLength(1);
		expect(effect).toMatch(/await syncService\.initialSync\(\)/);

		// The guard sits behind the hasE2E check of the same effect.
		const head = layout.slice(layout.lastIndexOf('$effect(', start), start);
		expect(head).toMatch(/!\$session\?\.hasE2E\)\s*return;/);
	});

	it('onMount init() does not claim the initial sync', () => {
		const start = layout.indexOf('const init = async () =>');
		// The call that starts init(), however it is formatted.
		const end = layout.search(/\binit\(\)\s*\.catch\(/);
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);

		const init = layout.slice(start, end);
		expect(init).not.toMatch(/hasTriggeredInitialSync/);
		// init() never starts the pull itself, so it has nothing to deduplicate.
		expect(init).not.toMatch(/initialSync\(/);
	});
});

/**
 * Regression: with an empty local database (a fresh sign-in, an account
 * without tasks) the lists showed "No tasks" and the footer "Synced" before
 * the first sync of the session had started. Both render from
 * `syncProgress.isInProgress`, and that flag came up late twice: the start-up
 * effect pulls the synced settings before it calls initialSync(), and
 * initialSync() itself reported progress only after a clean-up read.
 */
describe('re/task start-up sync - reported as running from its first request (regression)', () => {
	it('the hasE2E effect announces the sync before the settings pull', () => {
		const start = layout.indexOf('if (hasTriggeredInitialSync) return;');
		const effect = layout.slice(start, layout.indexOf('runSync().catch'));

		const announce = effect.indexOf('syncService.announceInitialSync()');
		const settingsPull = effect.indexOf('syncedSettings.pullAndMerge()');
		const sync = effect.indexOf('await syncService.initialSync()');
		expect(announce).toBeGreaterThan(-1);
		expect(settingsPull).toBeGreaterThan(announce);
		expect(sync).toBeGreaterThan(settingsPull);

		// Announced only on the path that goes on to initialSync(), which is
		// what ends the progress again.
		const online = effect.indexOf('if (navigator.onLine) {');
		expect(online).toBeGreaterThan(-1);
		expect(announce).toBeGreaterThan(online);

		// Nothing between the announcement and initialSync() can throw past it:
		// the settings pull is wrapped, so the sync always gets to end the
		// progress it was handed.
		const between = effect.slice(announce, sync);
		expect(between).toMatch(/try\s*\{[\s\S]*syncedSettings\.pullAndMerge\(\)[\s\S]*\}\s*catch/);
		expect(between.match(/\bawait\b/g) ?? []).toHaveLength(2);
	});

	it('init() announces the sync before it puts the task index on screen', () => {
		const start = layout.indexOf('const init = async () =>');
		const init = layout.slice(start, layout.search(/\binit\(\)\s*\.catch\(/));

		// Both branches (database opened here / opened by hooks.client.ts).
		const builds = init.match(/announceStartupSync\(\);\s*await taskTitleIndex\.build\(\);/g) ?? [];
		expect(builds).toHaveLength(2);
		expect(init.match(/taskTitleIndex\.build\(\)/g) ?? []).toHaveLength(2);

		const helperStart = layout.indexOf('const announceStartupSync = () => {');
		expect(helperStart).toBeGreaterThan(-1);
		const helper = layout.slice(helperStart, start);
		const announce = helper.indexOf('syncService.announceInitialSync()');
		expect(announce).toBeGreaterThan(-1);
		const guards = helper.slice(0, announce);
		// Only when the effect is still to come: it is what starts the sync.
		// The helper reads the effect's one-shot flag and never sets it.
		expect(guards).toMatch(/if \(hasTriggeredInitialSync\) return;/);
		expect(helper).not.toMatch(/hasTriggeredInitialSync\s*=[^=]/);
		// Only when that effect will have a key and a network to sync with.
		expect(guards).toMatch(/!cryptoManager\.isInitialized\(\) \|\| !navigator\.onLine/);
		// Never in local-only mode, read from the marker that is there at boot.
		expect(guards).toMatch(/if \(readLocalModeFromStorage\(\)\.active\) return;/);
	});

	it('announceInitialSync() does nothing where initialSync() would not end the progress', () => {
		const start = syncService.indexOf('announceInitialSync(): void {');
		expect(start).toBeGreaterThan(-1);
		const body = syncService.slice(start, syncService.indexOf('private clearAnnouncement'));

		const report = body.indexOf('this.updateProgress(');
		expect(report).toBeGreaterThan(-1);
		// Local-only mode: initialSync() returns at once and reports nothing.
		expect(body.slice(0, report)).toMatch(/if \(get\(localOnly\)\) return;/);
		// A sync already running reports its own progress.
		expect(body.slice(0, report)).toMatch(/if \(this\._initialSyncPromise\) return;/);
		expect(body.slice(report)).toMatch(/isInProgress:\s*true/);
	});

	it('an announced sync that never starts is taken back after a time limit', () => {
		const start = syncService.indexOf('announceInitialSync(): void {');
		const body = syncService.slice(start, syncService.indexOf('private clearAnnouncement'));

		const timer = body.indexOf('this.announceTimer = setTimeout(');
		expect(timer).toBeGreaterThan(body.indexOf('this.updateProgress('));
		const callback = body.slice(timer);
		// A sync that did start owns the progress: leave it alone.
		expect(callback).toMatch(/if \(this\._initialSyncPromise\) return;/);
		expect(callback).toMatch(/isInProgress:\s*false/);
		expect(callback).toMatch(/SyncService\.ANNOUNCE_TIMEOUT_MS/);

		// initialSync() cancels the limit before its first await.
		const sync = syncService.slice(syncService.indexOf('private async _doInitialSync'));
		const cancel = sync.indexOf('this.clearAnnouncement();');
		expect(cancel).toBeGreaterThan(-1);
		expect(sync.search(/\bawait\s+this\./)).toBeGreaterThan(cancel);
	});

	it('initialSync() reports progress before its first await', () => {
		const start = syncService.indexOf('private async _doInitialSync');
		expect(start).toBeGreaterThan(-1);
		const body = syncService.slice(start, start + 1500);

		const report = body.indexOf('this.updateProgress(');
		// The first await expression (the comment above it also says "await").
		const firstAwait = body.search(/\bawait\s+this\./);
		expect(report).toBeGreaterThan(-1);
		expect(firstAwait).toBeGreaterThan(report);
		expect(body.slice(report, firstAwait)).toMatch(/isInProgress:\s*true/);
	});

	it('initialSync() ends the progress on success and on failure', () => {
		const start = syncService.indexOf('private async _doInitialSync');
		const body = syncService.slice(start, syncService.indexOf('finally', start));

		const ended = body.match(/isInProgress:\s*false/g) ?? [];
		expect(ended).toHaveLength(2);
		expect(
			body.slice(body.indexOf('} catch (error')).match(/isInProgress:\s*false/g) ?? []
		).toHaveLength(1);
	});
});
