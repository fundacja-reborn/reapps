import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get, type Writable } from 'svelte/store';
import type { SyncProgress } from '$lib/services/sync.service';

/**
 * The sync status after a first sync that failed.
 *
 * After a sign-in the local database is empty until the first sync of the
 * session has brought the account's data in. When that sync failed for a
 * reason other than a lost network (a server error, a timeout), the progress
 * went back to idle, the status to "synced" and the lists to "No tasks": an
 * account with tasks on the server looked empty and in sync until the next
 * periodic sync, up to five minutes later (found on 2026-12-26).
 *
 * The store's inputs are replaced with plain writables: the real ones pull in
 * IndexedDB, the sync service and the platform bridges.
 */
vi.mock('$app/environment', () => ({ browser: false }));
vi.mock('@reborn/platform', () => ({ recheckWhenSyncIsSlow: vi.fn() }));
vi.mock('./network.store', async () => {
	const { writable } = await import('svelte/store');
	return { isOnline: writable(true) };
});
vi.mock('./connectivity.store', () => ({ connectivityStore: null }));
vi.mock('$lib/services/sync.service', async () => {
	const { writable } = await import('svelte/store');
	return {
		syncProgress: writable({ isInProgress: false, stage: 'idle', progress: 0, message: '' }),
		lastSyncedAt: writable(null)
	};
});
vi.mock('./offline-operations.store', async () => {
	const { writable } = await import('svelte/store');
	return { pendingOperations: writable([]), failedOperations: writable([]) };
});
vi.mock('./session-expired.store', async () => {
	const { writable } = await import('svelte/store');
	return { sessionExpired: writable(false) };
});
vi.mock('./local-mode.store', async () => {
	const { writable } = await import('svelte/store');
	return { localOnly: writable(false) };
});
vi.mock('./sync-errors.store', async () => {
	const { writable } = await import('svelte/store');
	return { errorCount: writable(0) };
});
vi.mock('./app-update.store', async () => {
	const { writable } = await import('svelte/store');
	return { appUpdateStore: writable({ paused: false }) };
});

import { syncStatus, isInitialSync, isInitialSyncFailed } from './sync-status.store';
import {
	syncProgress as realProgress,
	lastSyncedAt as realSyncedAt
} from '$lib/services/sync.service';
import { isOnline as realOnline } from './network.store';
import { failedOperations as realFailedOps } from './offline-operations.store';

const syncProgress = realProgress as unknown as Writable<SyncProgress>;
const lastSyncedAt = realSyncedAt as unknown as Writable<string | null>;
const isOnline = realOnline as unknown as Writable<boolean>;
const failedOperations = realFailedOps as unknown as Writable<unknown[]>;

const idle: SyncProgress = { isInProgress: false, stage: 'idle', progress: 0, message: '' };
const running: SyncProgress = { isInProgress: true, stage: 'lists', progress: 0, message: '' };
const failed: SyncProgress = { isInProgress: false, stage: 'failed', progress: 0, message: '' };

describe('re/task sync status - a first sync that failed', () => {
	beforeEach(() => {
		syncProgress.set(idle);
		lastSyncedAt.set(null);
		isOnline.set(true);
		failedOperations.set([]);
	});

	it('is not "synced": the indicator reports an error and the lists know why they are empty', () => {
		syncProgress.set(running);
		expect(get(isInitialSync)).toBe(true);
		expect(get(isInitialSyncFailed)).toBe(false);
		expect(get(syncStatus).status).toBe('syncing');

		syncProgress.set(failed);
		expect(get(isInitialSync)).toBe(false);
		expect(get(isInitialSyncFailed)).toBe(true);
		expect(get(syncStatus).status).toBe('error');
		// No failed operations: a tap on the indicator runs a plain sync (the
		// retry), not the clean-up of rejected operations.
		expect(get(syncStatus).failedCount).toBe(0);
	});

	it('ends when the retry starts', () => {
		syncProgress.set(failed);
		syncProgress.set(running);

		expect(get(isInitialSyncFailed)).toBe(false);
		expect(get(isInitialSync)).toBe(true);
		expect(get(syncStatus).status).toBe('syncing');
	});

	it('ends when a periodic sync succeeds, which reports no progress', () => {
		syncProgress.set(failed);
		lastSyncedAt.set('2026-12-26T12:00:00.000Z');

		expect(get(isInitialSyncFailed)).toBe(false);
		expect(get(syncStatus).status).toBe('synced');
	});

	it('offline outranks it in the indicator, the lists still say nothing came down', () => {
		syncProgress.set(failed);
		isOnline.set(false);

		expect(get(syncStatus).status).toBe('offline');
		expect(get(isInitialSyncFailed)).toBe(true);
	});

	it('a start-up sync that fails later in the session changes nothing: the data is local', () => {
		lastSyncedAt.set('2026-12-26T12:00:00.000Z');
		syncProgress.set(failed);

		expect(get(isInitialSyncFailed)).toBe(false);
		expect(get(syncStatus).status).toBe('synced');
	});

	it('an announcement taken back is not a failure', () => {
		syncProgress.set(running);
		syncProgress.set(idle);

		expect(get(isInitialSyncFailed)).toBe(false);
		expect(get(syncStatus).status).toBe('synced');
	});

	it('rejected operations still report the error with their count', () => {
		failedOperations.set([{ id: 'op-1' }]);

		expect(get(syncStatus).status).toBe('error');
		expect(get(syncStatus).failedCount).toBe(1);
		expect(get(isInitialSyncFailed)).toBe(false);
	});
});
