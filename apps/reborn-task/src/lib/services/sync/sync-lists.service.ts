import { SyncBaseService } from './sync-base.service';
import { ensureOperationOk } from './operation-error';
import { isQueued } from './operation-queue';
import { listsMissingOnServer } from './remote-list-deletion';
import { listStore } from '@reborn/storage';
import { cryptoManager } from '@reborn/crypto';
import type { ListEncrypted, StorageOfflineOperation } from '@reborn/types';
import { taskListStore } from '$lib/stores/decrypted-lists.store';
import { t } from '$lib/stores/i18n.store';
import { get } from 'svelte/store';

/** The server's answer to DELETE /api/tasklists/[id] for a list it does not have. */
const LIST_NOT_FOUND = 'List not found';

/**
 * Service responsible for syncing task lists
 */
export class SyncListsService extends SyncBaseService {
	/**
	 * Lists the last pull found on this device but not on the server: deleted
	 * on another device. syncLists() only names them; the orchestrator drops
	 * them after the task pull has said what became of their tasks (see
	 * remote-list-deletion.ts).
	 */
	private missingOnServer: string[] = [];

	constructor() {
		super('SyncListsService');
	}

	/** The lists the last pull found missing on the server; reading clears them. */
	takeListsMissingOnServer(): string[] {
		const ids = this.missingOnServer;
		this.missingOnServer = [];
		return ids;
	}

	/** Lists with an operation still in the offline queue. */
	private async listIdsWithPendingOps(): Promise<Set<string>> {
		const { offlineOperationsStore } = await import('@reborn/storage');
		const ops = await offlineOperationsStore.getAll();
		return new Set(
			ops.filter((op) => op.entityType === 'task_list' && isQueued(op)).map((op) => op.entityId)
		);
	}

	/**
	 * Retry with backoff - public wrapper for use by orchestrator
	 */
	async retryWithBackoff<T>(
		fn: () => Promise<T>,
		maxRetries?: number,
		initialDelay?: number
	): Promise<T> {
		return super.retryWithBackoff(fn, maxRetries, initialDelay);
	}

	/**
	 * Sync task lists from server
	 * @returns Number of lists updated from server (newer than local)
	 */
	async syncLists(): Promise<number> {
		let serverUpdates = 0;
		this.beginPull();
		this.missingOnServer = [];
		try {
			// Taken before the request: a list created and pushed while it is
			// in flight is missing from the answer only because the server
			// answered first, and must not count as deleted there.
			const syncedBeforePull = new Set(
				(await listStore.getAll())
					.filter((list) => list.sync_status === 'synced')
					.map((list) => list.id)
			);

			// Fetch lists from server
			const response = await this.apiClient.get<ListEncrypted[]>('tasklists');

			this.handleApiError(response, 'task lists');
			if (!response.success) {
				this.failPull();
				return 0;
			}

			// Log the full response for debugging
			this.logger.debug('Task lists API response:', response);

			// A success without a list array is not "the account has no lists".
			// Treating it as one once created a new default list on every sync
			// (the Android shell read every GET body as empty, see parseResponse
			// in @reborn/api-client), so only a real empty array may create one.
			if (!Array.isArray(response.data)) {
				this.logger.warn('Task lists response had no list array - nothing saved, no list created');
				this.failPull();
				return 0;
			}
			const lists = response.data;
			this.logger.info(`Fetched ${lists.length} lists from server`);

			if (lists.length === 0) {
				// A list made on this device and not pushed yet (offline start,
				// failed push) is already the default - do not add a second one.
				const localLists = await listStore.getAll();
				if (localLists.some((list) => !list.deleted_at)) {
					this.logger.info('No lists on server yet, but this device has one - not creating another');
					return 0;
				}
				this.logger.info('No lists found on server, creating default list');
				await this.createDefaultList();
				return 0;
			}

			// Save each list to IndexedDB - skip entities with pending local changes
			for (const list of lists) {
				try {
					const localList = await listStore.get(list.id);
					// 'sync_error' = a permanently-rejected (dead-lettered) local edit;
					// keep it for the same reason as 'pending' - don't clobber it.
					if (localList?.sync_status === 'pending' || localList?.sync_status === 'sync_error') {
						this.logger.debug(`Skipping list ${list.id} - unsynced local changes exist`);
						continue;
					}
					// Detect server-side updates (existing local entity overwritten by newer server data)
					if (localList && list.sync_version > (localList.sync_version || 0)) {
						serverUpdates++;
					}
					this.logger.debug(`Saving list ${list.id} to IndexedDB:`, list);
					// Data from server is already synced
					await listStore.save(list);
					this.logger.debug(`Successfully saved list ${list.id}`);
				} catch (error: unknown) {
					this.logger.error(`Failed to save list ${list.id}:`, error);
				}
			}

			// The answer is the account's full set of live lists (never empty
			// here), so a synced local list that is not in it was deleted on
			// another device. Named only; see takeListsMissingOnServer().
			try {
				this.missingOnServer = listsMissingOnServer({
					localLists: await listStore.getAll(),
					serverListIds: new Set(lists.map((list) => list.id)),
					syncedBeforePull,
					listIdsWithPendingOps: await this.listIdsWithPendingOps()
				});
				if (this.missingOnServer.length > 0) {
					this.logger.info(
						`${this.missingOnServer.length} local lists are no longer on the server`
					);
				}
			} catch (error: unknown) {
				this.missingOnServer = [];
				this.logger.error('Failed to compare local lists with the server:', error);
			}

			// Load lists into the store after sync
			try {
				this.logger.debug('Loading lists into taskListStore after sync');
				await taskListStore.loadLists();
				this.logger.debug('Lists loaded into taskListStore successfully');
			} catch (loadError) {
				this.logger.error('Failed to load lists into taskListStore:', loadError);
			}
		} catch (error: unknown) {
			this.logger.error('Failed to sync task lists:', error);
			// Don't throw - we want to continue with tasks even if lists fail
			this.failPull();
		}
		return serverUpdates;
	}

	/**
	 * Create a default list for new users
	 */
	private async createDefaultList(): Promise<void> {
		try {
			this.logger.info('Creating default list for new user');

			// Create encrypted list data
			const $t = get(t);
			const defaultListName = $t('taskList.default') || 'My Tasks';
			const nameEncrypted = await cryptoManager.encryptText(defaultListName);
			const now = new Date().toISOString();

			const defaultList = {
				id: crypto.randomUUID(),
				user_id: '', // Will be set by server
				name_encrypted: nameEncrypted,
				order_index: 0,
				is_default: true,
				created_at: now,
				updated_at: now,
				deleted_at: null,
				sync_version: 0,
				// Fields for frontend compatibility
				sync_status: 'pending' as const,
				last_sync_at: null,
				device_id: undefined
			} satisfies ListEncrypted;

			// Save to IndexedDB
			await listStore.save(defaultList);

			// Sync to server
			let created: ListEncrypted | undefined;
			try {
				const response = await this.apiClient.post<ListEncrypted>('tasklists', defaultList);
				if (response.success && response.data) {
					created = response.data;
				} else {
					this.logger.warn('Server did not accept the default list:', response.status);
				}
			} catch (apiError: unknown) {
				this.logger.warn('API call failed for default list:', apiError);
			}

			if (created) {
				// Update with server response (might have different ID)
				await listStore.save(created);
			} else {
				// Queue for later sync - the list is already in IndexedDB. Also
				// for an answer that was not a success: without the operation the
				// list never reached the server, and neither did its tasks.
				const { addOperation } = await import('@reborn/storage');
				await addOperation({
					type: 'create',
					entityType: 'task_list',
					entityId: defaultList.id,
					data: defaultList
				});
			}

			// Reload lists into store
			await taskListStore.loadLists();
		} catch (error: unknown) {
			this.logger.error('Failed to create default list:', error);
		}
	}

	/**
	 * Sync a single task list operation
	 */
	async syncListOperation(operation: StorageOfflineOperation): Promise<void> {
		const listData = operation.data as ListEncrypted;
		const request = this.operationRequest(operation);

		switch (operation.type) {
			case 'create': {
				// Create list on server
				const createResponse = await this.apiClient.post<ListEncrypted>(
					'tasklists',
					listData,
					request
				);
				ensureOperationOk(createResponse, 'POST /api/tasklists');

				// Update local list with server response (might have different ID or timestamps)
				if (createResponse.data) {
					await listStore.save(createResponse.data);
				}
				break;
			}

			case 'update': {
				// Update list on server
				const updateResponse = await this.apiClient.put<ListEncrypted>(
					`tasklists/${listData.id}`,
					listData,
					request
				);
				ensureOperationOk(updateResponse, `PUT /api/tasklists/${listData.id}`);
				// Mark local entity as synced so the next pull doesn't skip it
				await listStore.save({ ...listData, sync_status: 'synced' });
				break;
			}

			case 'delete': {
				// Check if there's additional metadata for delete operation
				let deleteBody = undefined;

				// If the operation has additional metadata (like deleteMode)
				if (typeof operation.data === 'object' && operation.data !== null) {
					const data = operation.data as Record<string, unknown>;
					if (data.deleteMode) {
						deleteBody = {
							deleteMode: data.deleteMode,
							targetListId: data.targetListId
						};
					}
				}

				// Delete list on server with optional body
				const deleteResponse = await this.apiClient.delete(
					`tasklists/${listData.id}`,
					deleteBody,
					request
				);

				// Already gone on the server (another device deleted it first, or
				// an earlier attempt got through and its answer was lost): nothing
				// is left to delete. Only for the list itself: the same status with
				// "Target list not found" means the list is still there and its
				// tasks were not moved, so that one stays in the queue.
				if (
					!deleteResponse.success &&
					deleteResponse.status === 404 &&
					deleteResponse.error === LIST_NOT_FOUND
				) {
					this.logger.debug(`List ${listData.id} is already deleted on the server`);
					break;
				}

				ensureOperationOk(deleteResponse, `DELETE /api/tasklists/${listData.id}`);
				break;
			}
		}
	}
}
