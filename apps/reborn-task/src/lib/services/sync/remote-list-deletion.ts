/**
 * Lists deleted on another device.
 *
 * `GET /api/tasklists` returns the account's live lists and says nothing about
 * the deleted ones: the server removes the row, together with its tasks or
 * after moving them to another list. A pull that only saves what came down
 * therefore kept a deleted list on every other device until the next sign-in,
 * still holding the tasks the server no longer has, and a task added to it
 * there could never be pushed (404 "List not found", retried for ever).
 *
 * These helpers decide what a device may drop after a full pull. They follow
 * the rule the notes sync uses for the same problem: drop only what was
 * already synced before the pull started and is missing from the full server
 * answer. A record that became synced while the request was in flight is
 * missing only because the server answered first.
 *
 * Pure functions (no IndexedDB, no network), so they can be unit-tested
 * without the browser-only parts of the sync engine, like operation-error.ts.
 */

export interface ListSyncState {
	id: string;
	is_default?: boolean | number | null;
	sync_status?: string | null;
}

export interface TaskSyncState {
	id: string;
	task_list_id: string;
	sync_status?: string | null;
}

/**
 * Local lists the server no longer has.
 *
 * A list qualifies only when all of this holds:
 *   - it was synced before the pull started and still is (no local edit that
 *     the server has not seen, no rejected one),
 *   - nothing about it waits in the offline queue,
 *   - it is not this device's default list (the app always needs one, and the
 *     server refuses to delete it),
 *   - the full server answer does not contain it.
 */
export function listsMissingOnServer(input: {
	localLists: readonly ListSyncState[];
	serverListIds: ReadonlySet<string>;
	syncedBeforePull: ReadonlySet<string>;
	listIdsWithPendingOps: ReadonlySet<string>;
}): string[] {
	const { localLists, serverListIds, syncedBeforePull, listIdsWithPendingOps } = input;
	return localLists
		.filter(
			(list) =>
				list.sync_status === 'synced' &&
				!list.is_default &&
				syncedBeforePull.has(list.id) &&
				!serverListIds.has(list.id) &&
				!listIdsWithPendingOps.has(list.id)
		)
		.map((list) => list.id);
}

export interface RemoteListDeletionPlan {
	/** Tasks the server moved to another list: its version replaces the local one. */
	adoptTaskIds: string[];
	/** Tasks the server deleted together with their list: removed here as well. */
	removeTaskIds: string[];
}

/**
 * What to do with the local tasks of lists the server no longer has.
 *
 * Only a settled task is touched: synced, with nothing in the offline queue.
 * The server's answer then decides. If the server has the task in another
 * list, the list was deleted with "move tasks" and the server version is
 * taken. If the server does not have it at all and it was synced before the
 * pull started, it was deleted with the list. Every other task is left alone
 * (an unsynced one holds work the server has not seen), and the caller keeps
 * a list for as long as a local task still points at it.
 */
export function planRemoteListDeletion(input: {
	listIds: readonly string[];
	localTasks: readonly TaskSyncState[];
	/** Task id -> list id for every task of the account on the server, trash included. */
	serverTaskListIds: ReadonlyMap<string, string>;
	syncedBeforePull: ReadonlySet<string>;
	taskIdsWithPendingOps: ReadonlySet<string>;
}): RemoteListDeletionPlan {
	const { listIds, localTasks, serverTaskListIds, syncedBeforePull, taskIdsWithPendingOps } = input;
	const deletedLists = new Set(listIds);
	const plan: RemoteListDeletionPlan = { adoptTaskIds: [], removeTaskIds: [] };

	for (const task of localTasks) {
		if (!deletedLists.has(task.task_list_id)) continue;
		if (task.sync_status !== 'synced' || taskIdsWithPendingOps.has(task.id)) continue;

		const serverListId = serverTaskListIds.get(task.id);
		if (serverListId === undefined) {
			if (syncedBeforePull.has(task.id)) plan.removeTaskIds.push(task.id);
		} else if (serverListId !== task.task_list_id) {
			plan.adoptTaskIds.push(task.id);
		}
	}

	return plan;
}
