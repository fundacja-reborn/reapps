import { derived } from 'svelte/store';
import { browser } from '$app/environment';
import { recheckWhenSyncIsSlow } from '@reborn/platform';
import { isOnline } from './network.store';
import { connectivityStore } from './connectivity.store';
import { syncProgress, lastSyncedAt, type SyncProgress } from '$lib/services/sync.service';
import { pendingOperations, failedOperations } from './offline-operations.store';
import { sessionExpired } from './session-expired.store';
import { localOnly } from './local-mode.store';
import { errorCount } from './sync-errors.store';
import { appUpdateStore } from './app-update.store';

export { lastSyncedAt };

/** The first sync of the session failed and no sync has succeeded since. */
function firstSyncFailed(progress: SyncProgress, syncedAt: string | null): boolean {
	return !progress.isInProgress && progress.stage === 'failed' && syncedAt === null;
}

// A sync still running after a few seconds may be waiting on a network that
// only looks connected (a VPN with no upstream): check connectivity then, so
// "offline" shows within seconds instead of after the request timeout.
if (browser && connectivityStore) {
	recheckWhenSyncIsSlow(
		derived(syncProgress, ($p) => $p.isInProgress),
		connectivityStore
	);
}

export type SyncStatusType =
	| 'synced'
	| 'syncing'
	| 'offline'
	| 'error'
	// One or more entities were permanently rejected by the server (a 4xx the
	// client can't fix by retrying); their operation was dead-lettered out of the
	// queue. Distinct from transient 'error': this needs user action (e.g. fix an
	// invalid/oversized task).
	| 'sync_error'
	| 'pending'
	| 'auth-error'
	| 'local_only'
	// Native build below the server's min_build: its server traffic is paused
	// until the app is updated (update-pause.ts in @reborn/platform). Outranks
	// offline / errors, which the pause itself causes.
	| 'update_required';

export interface SyncStatusState {
	status: SyncStatusType;
	pendingCount: number;
	failedCount: number;
	errorCount: number;
	message: string;
	progress: number;
	lastSyncedAt: string | null;
}

/**
 * Unified sync status derived from multiple stores.
 * Priority: local_only > update_required > auth-error > offline > syncing > sync_error > error >
 * pending > synced
 */
export const syncStatus = derived(
	[
		isOnline,
		syncProgress,
		pendingOperations,
		failedOperations,
		errorCount,
		sessionExpired,
		lastSyncedAt,
		localOnly,
		appUpdateStore
	],
	([
		$isOnline,
		$syncProgress,
		$pendingOps,
		$failedOps,
		$errorCount,
		$sessionExpired,
		$lastSyncedAt,
		$localOnly,
		$appUpdate
	]): SyncStatusState => {
		const pendingCount = $pendingOps.length;
		const failedCount = $failedOps.length;
		const base = {
			pendingCount,
			failedCount,
			errorCount: $errorCount,
			message: '',
			progress: 0,
			lastSyncedAt: $lastSyncedAt
		};

		if ($localOnly) {
			// No account, no server: sync never runs, so this overrides everything.
			return { ...base, status: 'local_only' };
		}

		if ($appUpdate.paused) {
			return { ...base, status: 'update_required' };
		}

		if ($sessionExpired && $isOnline) {
			return { ...base, status: 'auth-error' };
		}

		if (!$isOnline) {
			return { ...base, status: 'offline' };
		}

		if ($syncProgress.isInProgress) {
			return {
				...base,
				status: 'syncing',
				message: $syncProgress.message,
				progress: $syncProgress.progress
			};
		}

		if ($errorCount > 0) {
			// Permanent rejections need user action (fix the invalid/oversized item),
			// so they outrank a transient sync error and the pending count.
			return { ...base, status: 'sync_error' };
		}

		if (failedCount > 0) {
			return { ...base, status: 'error' };
		}

		if (firstSyncFailed($syncProgress, $lastSyncedAt)) {
			// Nothing has come down in this session and the attempt failed: not
			// "Synced". (With failedCount 0 a tap on the indicator runs a plain
			// sync, which is the retry.)
			return { ...base, status: 'error' };
		}

		if (pendingCount > 0) {
			return { ...base, status: 'pending' };
		}

		return { ...base, status: 'synced', pendingCount: 0, failedCount: 0 };
	}
);

// True only during the very first sync after a fresh login (IndexedDB empty,
// `lastSyncedAt` not yet written). Used to swap empty-list placeholders for a
// reassuring loading state so users don't think their tasks were lost.
export const isInitialSync = derived(
	[syncProgress, lastSyncedAt],
	([$syncProgress, $lastSyncedAt]) => $syncProgress.isInProgress && $lastSyncedAt === null
);

// True when the first sync of the session ended with an error and none has
// succeeded since. After a sign-in the local database is empty then, and an
// empty list is not "No tasks": the account's tasks are still on the server.
// The lists show "could not be downloaded yet" with a retry instead, and the
// indicator "Sync error" instead of "Synced". Ends with the next sync that
// starts (the progress leaves 'failed') or succeeds (the periodic sync sets
// `lastSyncedAt` without touching the progress).
export const isInitialSyncFailed = derived(
	[syncProgress, lastSyncedAt],
	([$syncProgress, $lastSyncedAt]) => firstSyncFailed($syncProgress, $lastSyncedAt)
);
