import { get } from 'svelte/store';
import { createLogger } from '@reborn/utils';
import { taskCounts } from '$lib/stores/task-counts.store';
import { taskStore, listStore, subtaskStore } from '@reborn/storage';
import { localOnly } from '$lib/stores/local-mode.store';
import { taskTitleIndex } from '$lib/services/task-title-index.svelte';
import { SyncListsService } from './sync-lists.service';
import { SyncTasksService } from './sync-tasks.service';
import { SyncSubtasksService } from './sync-subtasks.service';
import { SyncOfflineService } from './sync-offline.service';
import { PermanentOperationError } from './operation-error';
import { classifyFailure, dependencyIds, isQueued, prepareQueueRun } from './operation-queue';
import { withQueueLock } from './operation-queue-lock';
import { planRemoteListDeletion } from './remote-list-deletion';
import { connectivityStore, checkOnline } from '$lib/stores/connectivity.store';
import { isNetworkError } from '$lib/stores/network.store';
import { refreshSyncErrors } from '$lib/stores/sync-errors.store';
import { notifyTaskSyncErrors } from '$lib/services/sync-error-notify';
import type { StorageOfflineOperation, TaskEncryptedBooleans, SyncErrorCode } from '@reborn/types';

const logger = createLogger('SyncService');

/** Hint the connectivity probe on network-smelling errors so the indicator
 * catches up with reality (navigator.onLine cannot, because a VPN tunnel
 * satisfies the browser's "interface present" heuristic). */
function reportIfNetwork(err: unknown): void {
	if (isNetworkError(err)) connectivityStore?.markFailure();
}

/** ApiClient throws a plain { message, status } when the request itself failed. */
function failureMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	const message = (error as { message?: unknown } | null)?.message;
	return typeof message === 'string' && message ? message : 'Unknown error';
}

export interface SyncRunOptions {
	/**
	 * Give up the changes the server refuses again in this run (see
	 * FailureKind in operation-queue.ts). Set only by a sync the user asked
	 * for from the "Sync error" indicator; every other sync keeps them queued.
	 */
	giveUpRefused?: boolean;
}

interface OfflineOperationsResult {
	processedOps: StorageOfflineOperation[];
	failedCount: number;
}

export interface SyncProgress {
	isInProgress: boolean;
	/** `failed`: the last initialSync() ended with an error. The lists read it
	 * to tell "nothing came down" from "there is nothing" (isInitialSyncFailed
	 * in sync-status.store). */
	stage: 'idle' | 'lists' | 'tasks' | 'complete' | 'failed';
	progress: number; // 0-100
	message: string;
}

/**
 * Main sync service that orchestrates all sync operations
 */
class SyncService {
	private isSyncing = false;
	/** Stored promise so concurrent callers wait for the same sync to finish */
	private _initialSyncPromise: Promise<void> | null = null;
	private progressCallbacks: ((progress: SyncProgress) => void)[] = [];
	private conflictCallbacks: ((updatedCount: number) => void)[] = [];
	private syncSoonTimer: ReturnType<typeof setTimeout> | null = null;
	private static readonly SYNC_SOON_DELAY_MS = 1500;
	private announceTimer: ReturnType<typeof setTimeout> | null = null;
	/** The runs of the offline queue, one after another (syncOfflineOperations). */
	private queueRuns: Promise<unknown> = Promise.resolve();
	/** How long an announced sync may wait for initialSync() before the
	 * announcement is taken back (see announceInitialSync). */
	private static readonly ANNOUNCE_TIMEOUT_MS = 15_000;

	// Sub-services
	private listsService: SyncListsService;
	private tasksService: SyncTasksService;
	private subtasksService: SyncSubtasksService;
	private offlineService: SyncOfflineService;

	constructor() {
		// Initialize sub-services
		this.listsService = new SyncListsService();
		this.tasksService = new SyncTasksService();
		this.subtasksService = new SyncSubtasksService();
		this.offlineService = new SyncOfflineService();

		logger.debug('Sync service initialized');
	}

	/**
	 * Legacy method kept for backward compatibility
	 */
	setAuthToken(_token: string): void {
		// Kept for backward compatibility - auth token is handled by AuthInterceptor via localStorage
		void _token;
		logger.debug('Auth token update requested (handled by AuthInterceptor)');
	}

	/**
	 * Subscribe to sync progress updates
	 */
	onProgress(callback: (progress: SyncProgress) => void): () => void {
		this.progressCallbacks.push(callback);
		return () => {
			this.progressCallbacks = this.progressCallbacks.filter((cb) => cb !== callback);
		};
	}

	private updateProgress(progress: SyncProgress) {
		this.progressCallbacks.forEach((cb) => cb(progress));
	}

	/**
	 * Subscribe to conflict notifications (server data was newer than local)
	 */
	onConflict(callback: (updatedCount: number) => void): () => void {
		this.conflictCallbacks.push(callback);
		return () => {
			this.conflictCallbacks = this.conflictCallbacks.filter((cb) => cb !== callback);
		};
	}

	private notifyConflict(updatedCount: number) {
		if (updatedCount > 0) {
			this.conflictCallbacks.forEach((cb) => cb(updatedCount));
		}
	}

	/**
	 * Perform initial sync after login
	 * This syncs all data from server to local IndexedDB.
	 * Concurrent callers share the same in-flight promise so that
	 * post-sync logic (ensureDefaultList) only runs after a real sync.
	 */
	async initialSync(options: SyncRunOptions = {}): Promise<void> {
		// Local-only / no-account mode: there is no server session, so every sync
		// is a no-op. Without this gate the hasE2E effect in +layout would push to
		// the server with no token and fail every queued operation with a 401.
		if (get(localOnly)) return;
		if (this._initialSyncPromise) {
			logger.debug('Sync already in progress, waiting for existing sync');
			return this._initialSyncPromise;
		}

		this._initialSyncPromise = this._doInitialSync(options).finally(() => {
			this._initialSyncPromise = null;
		});

		return this._initialSyncPromise;
	}

	/**
	 * Report the sync as running before its first request. The start-up path
	 * (the root layout) reads the task index and pulls the synced settings
	 * first, and calls initialSync() only after that. With an empty local
	 * database (a fresh sign-in, an account without tasks) the list showed
	 * "No tasks" and the footer "Synced" for as long as that took.
	 *
	 * Call it only on a path that ends in initialSync(): that call takes the
	 * progress over and always ends it, whether the sync succeeds or fails.
	 * A caller that sees the sync will not start after all (a step in between
	 * failed, the network went away) takes the announcement back with
	 * retractAnnouncement(). Should it not get that far, the announcement is
	 * taken back after ANNOUNCE_TIMEOUT_MS, so "syncing" can never stay on
	 * screen for good.
	 *
	 * Does nothing where initialSync() does nothing either (local-only mode)
	 * and nothing while a sync is already running, which reports its own
	 * progress.
	 */
	announceInitialSync(): void {
		if (get(localOnly)) return;
		if (this._initialSyncPromise) return;

		this.updateProgress({
			isInProgress: true,
			stage: 'lists',
			progress: 0,
			message: 'Starting sync...'
		});

		this.clearAnnouncement();
		this.announceTimer = setTimeout(() => {
			this.announceTimer = null;
			if (this._initialSyncPromise) return;
			logger.warn('Announced sync did not start, clearing the progress');
			this.updateProgress({
				isInProgress: false,
				stage: 'idle',
				progress: 0,
				message: ''
			});
		}, SyncService.ANNOUNCE_TIMEOUT_MS);
	}

	/** True when a pull of the sync that just ran gave up (see lastPullFailed). */
	private anyPullFailed(): boolean {
		return (
			this.listsService.lastPullFailed ||
			this.tasksService.lastPullFailed ||
			this.subtasksService.lastPullFailed
		);
	}

	/**
	 * True once a sync of this session has pulled the lists, the tasks and the
	 * subtasks without a failure. Until then an empty local database says
	 * nothing about the account: do not create a default list on the strength
	 * of it (the next sync would push it next to the one on the server).
	 */
	hasPulledAccountData(): boolean {
		return get(lastSyncedAt) !== null;
	}

	private clearAnnouncement(): void {
		if (this.announceTimer) {
			clearTimeout(this.announceTimer);
			this.announceTimer = null;
		}
	}

	/**
	 * Take back an announcement whose sync will not start: the caller failed,
	 * or lost the network, between announceInitialSync() and initialSync().
	 * Without it "syncing" stayed on screen until the time limit.
	 *
	 * Does nothing when no announcement is waiting, which includes every sync
	 * that did start: _doInitialSync() takes the announcement over and ends
	 * the progress itself.
	 */
	retractAnnouncement(): void {
		if (!this.announceTimer) return;
		this.clearAnnouncement();
		if (this._initialSyncPromise) return;
		this.updateProgress({
			isInProgress: false,
			stage: 'idle',
			progress: 0,
			message: ''
		});
	}

	private async _doInitialSync(options: SyncRunOptions): Promise<void> {
		this.isSyncing = true;
		// From here the sync ends its own progress (success and failure below).
		this.clearAnnouncement();
		logger.info('Starting initial sync');

		try {
			// Before the first await, so the sync counts as running from the call
			// itself. The lists render "syncing" or "no tasks" from this flag, and
			// with the clean-up read below in between "no tasks" could show first.
			this.updateProgress({
				isInProgress: true,
				stage: 'lists',
				progress: 0,
				message: 'Syncing offline operations...'
			});

			// Process offline operations first to ensure server has latest data
			const offlineOpsResult = await this.syncOfflineOperations(options);

			// Track if we just synced soft delete operations
			let syncedSoftDeletes = 0;
			let syncedRecurringSoftDeletes = 0;

			// Check recently completed operations from this sync
			if (offlineOpsResult && offlineOpsResult.processedOps) {
				for (const op of offlineOpsResult.processedOps) {
					if (
						op.type === 'update' &&
						op.entityType === 'task' &&
						op.data &&
						typeof op.data === 'object' &&
						op.data !== null &&
						'deleted_at' in op.data &&
						op.data.deleted_at !== null
					) {
						syncedSoftDeletes++;

						if ('is_recurring' in op.data && op.data.is_recurring === 1) {
							syncedRecurringSoftDeletes++;
						}
					}
				}
			}

			// Give the server a moment to process the operations
			// This prevents UI flicker when soft-deleted tasks haven't been processed yet
			if (syncedSoftDeletes > 0) {
				logger.debug(
					`Waiting for server to process ${syncedSoftDeletes} soft delete operations...`
				);

				// Longer wait for multiple deletes or recurring tasks
				let waitTime = 500;
				if (syncedRecurringSoftDeletes > 0) {
					waitTime = 1500; // Extra time for recurring tasks
				} else if (syncedSoftDeletes > 5) {
					waitTime = 1000; // Extra time for multiple deletes
				}

				await new Promise((resolve) => setTimeout(resolve, waitTime));
			}

			this.updateProgress({
				isInProgress: true,
				stage: 'lists',
				progress: 25,
				message: 'Syncing task lists...'
			});

			// Sync task lists with retry
			const listUpdates = await this.listsService.retryWithBackoff(() =>
				this.listsService.syncLists()
			);

			this.updateProgress({
				isInProgress: true,
				stage: 'tasks',
				progress: 50,
				message: 'Syncing tasks...'
			});

			// Then sync tasks with retry
			const taskUpdates = await this.tasksService.retryWithBackoff(() =>
				this.tasksService.syncTasks()
			);

			this.updateProgress({
				isInProgress: true,
				stage: 'tasks',
				progress: 75,
				message: 'Syncing subtasks...'
			});

			// Sync subtasks with retry
			await this.subtasksService.retryWithBackoff(() => this.subtasksService.syncSubtasks());

			await this.dropListsDeletedElsewhere();

			// Refresh task counts after sync
			taskCounts.refresh();

			// Rebuild title index cache after sync
			await taskTitleIndex.rebuild();

			if (this.anyPullFailed()) {
				// The pulls do not throw (what did come down is kept and shown),
				// but this sync has not brought the account's data in: no
				// "complete", no lastSyncedAt. See the catch below for 'failed'.
				logger.warn('Initial sync finished with a failed pull');
				this.updateProgress({
					isInProgress: false,
					stage: 'failed',
					progress: 0,
					message: 'Sync incomplete'
				});
				return;
			}

			this.updateProgress({
				isInProgress: false,
				stage: 'complete',
				progress: 100,
				message: 'Sync complete'
			});

			lastSyncedAt.set(new Date().toISOString());

			// Notify about server-side changes (conflict detection)
			const totalServerUpdates = listUpdates + taskUpdates;
			if (totalServerUpdates > 0) {
				logger.info(
					`Detected ${totalServerUpdates} server-side updates (lists: ${listUpdates}, tasks: ${taskUpdates})`
				);
				this.notifyConflict(totalServerUpdates);
			}

			logger.info('Initial sync completed');
		} catch (error: unknown) {
			reportIfNetwork(error);
			logger.error('Initial sync failed:', error);
			this.updateProgress({
				isInProgress: false,
				// Not 'idle': after a sign-in the local database is still empty, and
				// the lists must not say "No tasks" (nor the footer "Synced") about
				// an account whose tasks never came down.
				stage: 'failed',
				progress: 0,
				message: 'Sync failed'
			});
			// Don't re-throw - let the app work offline
		} finally {
			this.isSyncing = false;
		}
	}

	/**
	 * Drop the lists another device deleted, with the tasks the server deleted
	 * along with them. Runs after the list, task and subtask pulls of one sync.
	 *
	 * The list pull names the lists the server no longer has; the task pull
	 * says what the server did with their tasks. Without both nothing is
	 * dropped: a failed pull leaves this for the next sync. A list goes only
	 * once no local task points at it any more, so a task the server has not
	 * seen (added here while the list was being deleted elsewhere) keeps its
	 * list and stays visible. The rules are in remote-list-deletion.ts.
	 */
	private async dropListsDeletedElsewhere(): Promise<void> {
		const listIds = this.listsService.takeListsMissingOnServer();
		const pulled = this.tasksService.takePulledTasks();
		if (listIds.length === 0) return;
		if (!pulled || this.anyPullFailed()) {
			logger.info('Lists deleted on another device are kept until a complete pull');
			return;
		}

		try {
			const { offlineOperationsStore } = await import('@reborn/storage');
			const taskIdsWithPendingOps = new Set(
				(await offlineOperationsStore.getAll())
					.filter((op) => op.entityType === 'task' && isQueued(op))
					.map((op) => op.entityId)
			);
			const serverTaskListIds = new Map<string, string>();
			for (const [id, task] of pulled.byId) serverTaskListIds.set(id, task.task_list_id);

			const plan = planRemoteListDeletion({
				listIds,
				localTasks: await taskStore.getAll(),
				serverTaskListIds,
				syncedBeforePull: pulled.syncedBeforePull,
				taskIdsWithPendingOps
			});

			const moved = plan.adoptTaskIds.flatMap((id) => {
				const task = pulled.byId.get(id);
				return task ? [task] : [];
			});
			if (moved.length > 0) await this.tasksService.adoptServerTasks(moved);

			if (plan.removeTaskIds.length > 0) {
				for (const taskId of plan.removeTaskIds) {
					const subtasks = await subtaskStore.query('task_id', taskId);
					if (subtasks.length > 0) await subtaskStore.deleteMany(subtasks.map((s) => s.id));
				}
				await taskStore.deleteMany(plan.removeTaskIds);
			}

			// Read again instead of trusting the plan: a save that was skipped
			// (shadow indexes not derivable) leaves its task on the list.
			let droppedLists = 0;
			for (const listId of listIds) {
				const stillThere = await taskStore.query('task_list_id', listId);
				if (stillThere.length > 0) {
					logger.info(`List ${listId} is gone on the server but still holds local tasks - kept`);
					continue;
				}
				await listStore.delete(listId);
				droppedLists++;
			}

			if (droppedLists > 0) {
				const { taskListStore } = await import('$lib/stores/decrypted-lists.store');
				await taskListStore.loadLists();
			}
			logger.info(
				`Lists deleted on another device: dropped ${droppedLists} of ${listIds.length}, ` +
					`${plan.removeTaskIds.length} tasks removed, ${moved.length} tasks moved`
			);
		} catch (error: unknown) {
			logger.error('Failed to drop lists deleted on another device:', error);
		}
	}

	/**
	 * Schedule a sync to server after a short debounce delay.
	 * Called after every addOperation() so that pending changes are pushed
	 * within ~1.5 s instead of waiting for the 5-minute periodic sync.
	 * Multiple calls within the delay window are collapsed into one sync.
	 */
	scheduleSyncSoon(): void {
		if (get(localOnly)) return;
		if (!checkOnline()) return;

		if (this.syncSoonTimer) {
			clearTimeout(this.syncSoonTimer);
		}

		this.syncSoonTimer = setTimeout(() => {
			this.syncSoonTimer = null;
			this.syncToServer().catch((error) => {
				logger.error('Scheduled sync failed:', error);
			});
		}, SyncService.SYNC_SOON_DELAY_MS);
	}

	/**
	 * Lightweight bidirectional sync for periodic use and tab-return.
	 * Push pending ops → pull lists + tasks + subtasks → refresh stores.
	 * Unlike initialSync(), no progress callbacks and no soft-delete wait.
	 */
	async periodicSync(): Promise<void> {
		if (get(localOnly)) return;
		if (!checkOnline()) {
			logger.debug('Offline - skipping periodic sync');
			return;
		}

		if (this.isSyncing) {
			logger.debug('Sync already in progress, skipping periodic sync');
			return;
		}

		this.isSyncing = true;
		logger.info('Starting periodic bidirectional sync');

		try {
			// Push the offline operations still in the queue
			await this.syncOfflineOperations();

			// Pull from server: lists → tasks → subtasks
			const listUpdates = await this.listsService.retryWithBackoff(() =>
				this.listsService.syncLists()
			);
			const taskUpdates = await this.tasksService.retryWithBackoff(() =>
				this.tasksService.syncTasks()
			);
			await this.subtasksService.retryWithBackoff(() => this.subtasksService.syncSubtasks());

			await this.dropListsDeletedElsewhere();

			// Refresh task counts and title index
			taskCounts.refresh();
			await taskTitleIndex.rebuild();

			if (this.anyPullFailed()) {
				// Not a sync that brought the account's data in: a first sync
				// that failed stays "failed" for the lists and the indicator.
				logger.warn('Periodic sync finished with a failed pull');
				return;
			}

			lastSyncedAt.set(new Date().toISOString());

			// Notify about server-side changes
			const totalServerUpdates = listUpdates + taskUpdates;
			if (totalServerUpdates > 0) {
				logger.info(
					`Periodic sync: ${totalServerUpdates} server-side updates (lists: ${listUpdates}, tasks: ${taskUpdates})`
				);
				this.notifyConflict(totalServerUpdates);
			}

			logger.info('Periodic sync completed');
		} catch (error: unknown) {
			reportIfNetwork(error);
			logger.error('Periodic sync failed:', error);
		} finally {
			this.isSyncing = false;
		}
	}

	/**
	 * Sync changes from IndexedDB to server
	 * This should be called periodically or after changes
	 */
	async syncToServer(): Promise<{ failedCount: number }> {
		if (get(localOnly)) return { failedCount: 0 };
		if (!checkOnline()) {
			logger.info('Offline - skipping sync to server');
			return { failedCount: 0 };
		}

		if (this.isSyncing) {
			logger.debug('Sync already in progress');
			return { failedCount: 0 };
		}

		this.isSyncing = true;

		try {
			// Process offline operations queue
			const result = await this.syncOfflineOperations();

			// Log sync result
			if (result.processedOps.length > 0) {
				logger.info(`Synced ${result.processedOps.length} operations to server`);
			}

			return { failedCount: result.failedCount };
		} catch (error: unknown) {
			reportIfNetwork(error);
			logger.error('Failed to sync to server:', error);
			throw error;
		} finally {
			this.isSyncing = false;
		}
	}

	/**
	 * Send the offline operations queue.
	 *
	 * One run at a time in this tab: two overlapping runs (a scheduled push
	 * and the push of a full sync) would send the same operations twice. A
	 * caller that arrives during a run waits for it and then does its own,
	 * which finds whatever that run left.
	 *
	 * @returns Information about processed operations
	 */
	syncOfflineOperations(options: SyncRunOptions = {}): Promise<OfflineOperationsResult> {
		const run = this.queueRuns.then(() => this.runOfflineOperations(options));
		this.queueRuns = run.catch(() => undefined);
		return run;
	}

	private async runOfflineOperations(options: SyncRunOptions): Promise<OfflineOperationsResult> {
		const nothingSent: OfflineOperationsResult = { processedOps: [], failedCount: 0 };

		if (get(localOnly)) return nothingSent;

		if (!checkOnline()) {
			logger.info('Offline - skipping offline operations sync');
			return nothingSent;
		}

		// One sender per origin as well; a tab that finds another one sending
		// waits its turn (operation-queue-lock.ts).
		return withQueueLock(
			() => this.sendQueuedOperations(options),
			() => {
				logger.warn('Another tab kept the offline queue for too long - this sync sends nothing');
				return nothingSent;
			}
		);
	}

	/**
	 * One run over the queue: everything still in it goes out, oldest first.
	 *
	 * An operation that fails stays queued (status `failed`) and the next sync
	 * sends it again; until 2026-12 a failed operation was never sent again,
	 * so one bad moment of the network kept a change on this device for good.
	 * What ends an operation without success is in classifyFailure().
	 */
	private async sendQueuedOperations(options: SyncRunOptions): Promise<OfflineOperationsResult> {
		const processedOps: StorageOfflineOperation[] = [];
		let failedCount = 0;
		// Operations given up in this run, with their entity marked sync_error;
		// tallied so we raise ONE aggregated toast after the batch instead of
		// per-op spam.
		let newSyncErrors = 0;

		try {
			const queuedOperations = await this.offlineService.getQueuedOperations();

			// Cancel out CREATE+DELETE pairs, keep the newest update per entity
			const { toSend, dropIds } = prepareQueueRun(queuedOperations);
			for (const dropId of dropIds) {
				await this.offlineService.removeOperation(dropId);
			}

			logger.info(
				`Processing ${toSend.length} offline operations (${dropIds.length} superseded or cancelled out)`
			);

			// Entities whose operation did not get through in this run. A later
			// refusal that depends on one of them says nothing about that change.
			const stillWaiting = new Set<string>();

			for (const operation of toSend) {
				try {
					// Update operation status
					await this.offlineService.updateOperationStatus(operation.id, 'in_progress');

					// Process based on entity type
					await this.processOperation(operation);

					// Mark as completed and remove from queue
					await this.offlineService.removeOperation(operation.id);
					logger.debug(`Successfully synced operation ${operation.id}`);

					// Track processed operation
					processedOps.push(operation);
				} catch (error: unknown) {
					reportIfNetwork(error);

					const verdict = classifyFailure(error);
					const givenUp =
						verdict.kind === 'permanent' ||
						(verdict.kind === 'refused' &&
							options.giveUpRefused === true &&
							!dependencyIds(operation).some((id) => stillWaiting.has(id)));

					if (givenUp) {
						// Permanent 4xx (e.g. server Zod rejection or a 413 body-limit),
						// or a refusal the user chose to stop retrying: dead-letter the
						// op - drop it from the queue so it stops shielding the entity
						// from pulls and re-failing forever - and mark the entity
						// sync_error so the user sees which one and why. A later local
						// edit re-queues a push, clearing it.
						logger.warn(
							`Operation ${operation.id} given up (${verdict.kind}) - dead-lettering:`,
							failureMessage(error)
						);
						let marked = false;
						try {
							marked = await this.markEntitySyncError(
								operation.entityType,
								operation.entityId,
								error instanceof PermanentOperationError ? error.code : 'rejected'
							);
						} catch (markErr: unknown) {
							logger.error(
								`Failed to mark ${operation.entityType} ${operation.entityId} sync_error:`,
								markErr
							);
						}
						await this.offlineService.removeOperation(operation.id);
						// Nothing to point at when the entity is gone from this device
						// (a delete that was refused).
						if (marked) newSyncErrors++;
						continue;
					}

					logger.error(`Failed to sync operation ${operation.id}:`, error);
					failedCount++;
					stillWaiting.add(operation.entityId);

					// Stays queued; the next sync sends it again.
					await this.offlineService.updateOperationStatus(
						operation.id,
						'failed',
						failureMessage(error)
					);

					if (verdict.stopRun) {
						logger.info('Server not reachable - the rest of the queue waits for the next sync');
						break;
					}
				}
			}

			logger.info('Offline operations sync completed');

			// Refresh task counts after syncing changes
			taskCounts.refresh();
		} catch (error: unknown) {
			reportIfNetwork(error);
			logger.error('Failed to sync offline operations:', error);
		}

		// The status indicator reads this tab's in-memory list of operations.
		// Another tab may have sent some of them since, so read the queue again:
		// without this the tab kept showing "Sync error" for changes that had
		// already reached the server.
		try {
			await this.offlineService.refreshOperations();
		} catch (error: unknown) {
			logger.error('Failed to refresh the list of offline operations:', error);
		}

		// Surface permanent rejections: one aggregated toast for this run, and
		// rescan IndexedDB so the footer count + per-task badges reflect the new
		// (or cleared) sync_error entities. Runs even on the happy path so a
		// previously-errored task that just synced clears its badge.
		if (newSyncErrors > 0) notifyTaskSyncErrors(newSyncErrors);
		void refreshSyncErrors();

		return { processedOps, failedCount };
	}

	/**
	 * Process a single offline operation
	 */
	private async processOperation(operation: StorageOfflineOperation): Promise<void> {
		switch (operation.entityType) {
			case 'task_list':
				await this.listsService.syncListOperation(operation);
				break;
			case 'task': {
				// For CREATE operations, we need to check and preserve local deleted_at
				if (operation.type === 'create') {
					const localTask = await taskStore.get(operation.entityId);
					const response = await this.tasksService.syncTaskOperation(operation);

					// Preserve local deleted_at state if it exists
					// This prevents "flicker" when syncing soft-deleted tasks
					if (localTask?.deleted_at && response && !response.deleted_at) {
						logger.debug(`Preserving local deleted_at for task ${operation.entityId}`);
						response.deleted_at = localTask.deleted_at;
						await taskStore.save(response as unknown as TaskEncryptedBooleans);
					}
				} else {
					// For other operations (update, delete), just sync normally
					await this.tasksService.syncTaskOperation(operation);
				}
				break;
			}
			case 'sub_task':
				await this.subtasksService.syncSubtaskOperation(operation);
				break;
			default:
				logger.warn(`Unknown entity type: ${operation.entityType}`);
		}
	}

	/**
	 * Mark an entity as permanently rejected after its operation was dead-lettered.
	 * The entity keeps the user's local edit but leaves the push retry loop; the UI
	 * surfaces it (footer count + per-task badge). A later local edit re-marks it
	 * 'pending' and re-queues a push, which clears the error on success.
	 *
	 * Only tasks store a `sync_error_code` (the only entity with a list badge and
	 * the only realistic 413/400 case). Lists/subtasks are marked sync_error so the
	 * footer count is complete; their reason defaults to 'rejected'.
	 *
	 * @returns false when the entity is no longer on this device (nothing marked)
	 */
	private async markEntitySyncError(
		entityType: string,
		entityId: string,
		code: SyncErrorCode
	): Promise<boolean> {
		if (entityType === 'task') {
			const current = await taskStore.get(entityId);
			if (current) {
				await taskStore.save({
					...current,
					sync_status: 'sync_error',
					sync_error_code: code
				} as unknown as TaskEncryptedBooleans);
				return true;
			}
		} else if (entityType === 'task_list') {
			const current = await listStore.get(entityId);
			if (current) {
				await listStore.save({ ...current, sync_status: 'sync_error' });
				return true;
			}
		} else if (entityType === 'sub_task') {
			const current = await subtaskStore.get(entityId);
			if (current) {
				await subtaskStore.save({ ...current, sync_status: 'sync_error' });
				return true;
			}
		}
		return false;
	}
}

// Export singleton instance
export const syncService = new SyncService();

// Export sync progress store
import { writable } from 'svelte/store';
export const syncProgress = writable<SyncProgress>({
	isInProgress: false,
	stage: 'idle',
	progress: 0,
	message: ''
});

// Timestamp of the last successful sync. Stays `null` until the very first
// sync of the current session completes - used by `isInitialSync` in
// sync-status.store to distinguish "fresh login, syncing" from "no data".
export const lastSyncedAt = writable<string | null>(null);

// Store for conflict notifications (number of server-updated entities, 0 = no conflict)
export const syncConflict = writable<number>(0);

// Connect sync service to progress store
syncService.onProgress((progress) => {
	syncProgress.set(progress);
});

// Connect sync service to conflict store
syncService.onConflict((updatedCount) => {
	syncConflict.set(updatedCount);
	// Auto-clear after 10 seconds
	setTimeout(() => syncConflict.set(0), 10000);
});
