import { SyncBaseService } from './sync-base.service';
import { offlineOperationsStore } from '$lib/stores/offline-operations.store';
import type { StorageOfflineOperation } from '@reborn/types';

/**
 * Service responsible for managing offline operations
 */
export class SyncOfflineService extends SyncBaseService {
	constructor() {
		super('SyncOfflineService');
	}

	/**
	 * Get all offline operations
	 */
	async getAll(): Promise<StorageOfflineOperation[]> {
		return await offlineOperationsStore.getAll();
	}

	/**
	 * Everything a sync run still has to send: waiting, failed earlier, or
	 * left in progress by a run that was cut off.
	 */
	async getQueuedOperations(): Promise<StorageOfflineOperation[]> {
		return offlineOperationsStore.getQueuedOperations();
	}

	/**
	 * Read the queue into this tab's reactive list again. The list lives in
	 * memory, and another tab of this origin may have sent operations this
	 * tab still shows as waiting or failed.
	 */
	async refreshOperations(): Promise<void> {
		await offlineOperationsStore.loadOperations();
	}

	/**
	 * Update operation status
	 */
	async updateOperationStatus(
		id: string,
		status: 'pending' | 'in_progress' | 'completed' | 'failed',
		error?: string
	): Promise<void> {
		await offlineOperationsStore.updateOperationStatus(id, status, error);
	}

	/**
	 * Remove operation from queue
	 */
	async removeOperation(id: string): Promise<void> {
		await offlineOperationsStore.removeOperation(id);
	}

	/**
	 * Get IDs of entities that have an operation in the queue
	 */
	async getPendingEntityIds(entityType?: string): Promise<Set<string>> {
		const ops = await this.getQueuedOperations();
		const ids = new Set<string>();
		for (const op of ops) {
			if (!entityType || op.entityType === entityType) {
				ids.add(op.entityId);
			}
		}
		return ids;
	}

	/**
	 * Clean up duplicate operations from the queue
	 */
	async cleanupDuplicateOperations(): Promise<void> {
		try {
			const allOperations = await offlineOperationsStore.getAll();
			const operationsByEntity = new Map<string, StorageOfflineOperation[]>();

			// Group operations by entity
			for (const op of allOperations) {
				const key = `${op.entityType}-${op.entityId}`;
				if (!operationsByEntity.has(key)) {
					operationsByEntity.set(key, []);
				}
				operationsByEntity.get(key)!.push(op);
			}

			// Remove duplicates for each entity
			for (const [key, ops] of operationsByEntity) {
				if (ops.length <= 1) continue;

				// Sort by timestamp (newest first)
				ops.sort((a, b) => b.timestamp - a.timestamp);

				// Keep only the latest operation of each type
				const toKeep = new Set<string>();
				const typeSeen = new Set<string>();

				for (const op of ops) {
					if (!typeSeen.has(op.type)) {
						toKeep.add(op.id);
						typeSeen.add(op.type);
					}
				}

				// Remove duplicates
				for (const op of ops) {
					if (!toKeep.has(op.id)) {
						this.logger.debug(`Removing duplicate operation: ${op.id} (${op.type} for ${key})`);
						await offlineOperationsStore.removeOperation(op.id);
					}
				}
			}
		} catch (error: unknown) {
			this.logger.error('Failed to cleanup duplicate operations:', error);
		}
	}
}
