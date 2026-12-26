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
 * `syncProgress.isInProgress`, and that flag came up late three times: the
 * start-up effect read the lists and the task index before it announced the
 * sync (after a sign-in the app is on screen by then: about 0.1 s of "No
 * tasks" and "Synced" on a phone, measured on 2026-12-26), it pulls the
 * synced settings before it calls initialSync(), and initialSync() itself
 * reported progress only after a clean-up read.
 */
describe('re/task start-up sync - reported as running from its first request (regression)', () => {
	const effectStart = layout.indexOf('if (hasTriggeredInitialSync) return;');
	const effectEnd = layout.indexOf('});', layout.indexOf('runSync().catch', effectStart));
	const effect = layout.slice(effectStart, effectEnd);
	const ANNOUNCE = 'syncService.announceInitialSync()';
	const RETRACT = 'syncService.retractAnnouncement();';

	it('the hasE2E effect announces the sync before it reads anything', () => {
		const announce = effect.indexOf(ANNOUNCE);
		const body = effect.indexOf('const runSync = async () => {');
		expect(announce).toBeGreaterThan(-1);
		expect(body).toBeGreaterThan(announce);

		// In the effect itself, so before the first await of the steps below
		// and before the navigation a sign-in starts at the same moment.
		const head = effect.slice(0, body);
		expect(head).not.toMatch(/\bawait\b/);
		// Only with a network: offline no sync follows.
		expect(head).toMatch(
			/if \(navigator\.onLine\) untrack\(\(\) => syncService\.announceInitialSync\(\)\);/
		);
	});

	it('announces it again before the settings pull, for a network that came back', () => {
		const announce = effect.lastIndexOf(ANNOUNCE);
		const settingsPull = effect.indexOf('syncedSettings.pullAndMerge()');
		const sync = effect.indexOf('await syncService.initialSync()');
		expect(announce).toBeGreaterThan(effect.indexOf(ANNOUNCE));
		expect(settingsPull).toBeGreaterThan(announce);
		expect(sync).toBeGreaterThan(settingsPull);

		const online = effect.indexOf('if (navigator.onLine) {');
		expect(online).toBeGreaterThan(-1);
		expect(announce).toBeGreaterThan(online);

		// Nothing between this announcement and initialSync() can throw past
		// it: the settings pull is wrapped, so the sync always gets to end the
		// progress it was handed.
		const between = effect.slice(announce, sync);
		expect(between).toMatch(/try\s*\{[\s\S]*syncedSettings\.pullAndMerge\(\)[\s\S]*\}\s*catch/);
		expect(between.match(/\bawait\b/g) ?? []).toHaveLength(2);
	});

	it('takes the announcement back on every path that does not reach initialSync()', () => {
		// The network went away while the lists and the index were read.
		const sync = effect.indexOf('await syncService.initialSync()');
		const offline = effect.indexOf('} else {', sync);
		expect(offline).toBeGreaterThan(sync);
		expect(effect.indexOf(RETRACT, offline)).toBeGreaterThan(offline);

		// One of those steps failed.
		const failed = effect.indexOf('runSync().catch');
		expect(failed).toBeGreaterThan(offline);
		expect(effect.indexOf(RETRACT, failed)).toBeGreaterThan(failed);
		expect(effect.split(RETRACT)).toHaveLength(3);
	});

	it('retractAnnouncement() leaves a sync that did start alone', () => {
		const start = syncService.indexOf('retractAnnouncement(): void {');
		expect(start).toBeGreaterThan(-1);
		const body = syncService.slice(start, syncService.indexOf('private async _doInitialSync'));

		const report = body.indexOf('this.updateProgress(');
		expect(report).toBeGreaterThan(-1);
		// No announcement waiting: nothing to take back. _doInitialSync() clears
		// the announcement first thing, so this covers every sync that started.
		expect(body.slice(0, report)).toMatch(/if \(!this\.announceTimer\) return;/);
		expect(body.slice(0, report)).toMatch(/if \(this\._initialSyncPromise\) return;/);
		expect(body.slice(0, report)).toMatch(/this\.clearAnnouncement\(\);/);
		expect(body.slice(report)).toMatch(/isInProgress:\s*false/);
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

		// Three ways out: a pull that failed (sync-failed-pull.regression.spec.ts),
		// complete, and the catch.
		const ended = body.match(/isInProgress:\s*false/g) ?? [];
		expect(ended).toHaveLength(3);
		// A failure ends it as 'failed', not 'idle': the lists and the indicator
		// tell a first sync that failed from an account without tasks by it
		// (sync-status.store.spec.ts).
		const failure = body.slice(body.indexOf('} catch (error'));
		expect(failure).toMatch(/isInProgress:\s*false,[\s\S]*?stage:\s*'failed'/);
		expect(failure).not.toMatch(/stage:\s*'idle'/);
		expect(
			body.slice(body.indexOf('} catch (error')).match(/isInProgress:\s*false/g) ?? []
		).toHaveLength(1);
	});
});
