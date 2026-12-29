/**
 * Rules of the task offline-operation queue: which operations a sync run
 * sends and in what order, and what a failed attempt means for the operation.
 *
 * Pure (no IndexedDB, no network), so the rules can be tested without the
 * browser-only modules the sync engine needs; sync.service.ts applies them.
 * See guideline 36, "Kolejka operacji ponawia nieudane operacje".
 */
import type { StorageOfflineOperation } from '@reborn/types';
import { OperationFailedError, PermanentOperationError } from './operation-error';

/**
 * Still to be sent. A finished operation is removed from the queue, so this
 * is everything in it: waiting (`pending`, or no status on old rows), failed
 * on an earlier attempt, and `in_progress`. Only one run sends at a time, so
 * an operation found `in_progress` at the start of a run was left behind by
 * a run that was cut off (the app was closed in the middle of a request).
 *
 * Until 2026-12 only `pending` operations were sent: one failed request (a
 * weak connection, a server restart) kept the change on this device for good.
 */
export function isQueued(op: Pick<StorageOfflineOperation, 'status'>): boolean {
	return op.status !== 'completed';
}

/** Whether a request for this operation may already have reached the server. */
export function wasAttempted(op: Pick<StorageOfflineOperation, 'status' | 'retryCount'>): boolean {
	return op.status === 'failed' || op.status === 'in_progress' || (op.retryCount ?? 0) > 0;
}

export interface QueueRun {
	/** The operations to send, in order. */
	toSend: StorageOfflineOperation[];
	/** Queued operations to remove unsent: superseded, or cancelled out. */
	dropIds: string[];
}

/** A parent before its children when two operations share a timestamp. */
const ENTITY_ORDER: Record<string, number> = { task_list: 0, task: 1, sub_task: 2 };
const TYPE_ORDER: Record<string, number> = { create: 0, update: 1, delete: 2 };

/**
 * Reduce the queue to what has to reach the server, oldest first.
 *
 * Per entity:
 * - created and deleted before the create was ever sent: nothing to send;
 * - created and deleted after the create was sent at least once: the server
 *   may have the entity (the answer was lost, the app was closed), so the
 *   delete still goes out. Without the create: a delete of something the
 *   server does not have counts as done;
 * - a delete makes the updates before it pointless;
 * - of several updates only the newest goes out (each carries the whole
 *   entity);
 * - what comes after a delete is the entity's next life: a backup restored in
 *   place brings a deleted list or task back under its own id, so its create
 *   (and what follows it) goes out after the delete. Until 2026-12 a delete
 *   ended the entity for the queue, and a create queued after it was dropped:
 *   the restored task stayed on this device only. Without an account the queue
 *   is never sent, so there every delete is still in it when a backup is
 *   imported;
 * - of several creates in one life the newest goes out, and it stands for the
 *   updates queued before it. A restored backup sends the subtasks of a task
 *   it brings back once more (the server removed them with the task); taking
 *   the newest keeps them behind their task in the run.
 */
export function prepareQueueRun(operations: StorageOfflineOperation[]): QueueRun {
	const queued = operations.filter(isQueued);
	const byEntity = new Map<string, StorageOfflineOperation[]>();
	for (const op of queued) {
		const key = `${op.entityType}-${op.entityId}`;
		const ops = byEntity.get(key);
		if (ops) ops.push(op);
		else byEntity.set(key, [op]);
	}

	const toSend: StorageOfflineOperation[] = [];
	for (const ops of byEntity.values()) {
		ops.sort((a, b) => a.timestamp - b.timestamp);

		let lastDelete = -1;
		for (let i = ops.length - 1; i >= 0; i--) {
			if (ops[i].type === 'delete') {
				lastDelete = i;
				break;
			}
		}

		if (lastDelete >= 0) {
			// The lives that ended. The server may hold the entity if it was
			// there before the queue began (the queue does not start with its
			// create) or if a create of it was sent at least once.
			const ended = ops.slice(0, lastDelete + 1);
			const onServer =
				ended[0].type !== 'create' || ended.some((op) => op.type === 'create' && wasAttempted(op));
			if (onServer) toSend.push(ops[lastDelete]);
		}

		// The life that goes on. Of several creates the newest goes out: it
		// carries the whole entity as it is now, and it was queued after the
		// create of its parent (a restored task, then its subtasks).
		const current = ops.slice(lastDelete + 1);
		const creates = current.filter((op) => op.type === 'create');
		const create = creates[creates.length - 1];
		if (create) toSend.push(create);
		const updates = current.filter((op) => op.type === 'update');
		const newestUpdate = updates[updates.length - 1];
		// An update older than that create is already in it - unless an earlier
		// create may have reached the server: then the server answers the create
		// with the row it has, and the update is what brings that row up to date.
		if (
			newestUpdate &&
			(!create || newestUpdate.timestamp >= create.timestamp || creates.some(wasAttempted))
		) {
			toSend.push(newestUpdate);
		}
	}

	toSend.sort(
		(a, b) =>
			a.timestamp - b.timestamp ||
			(ENTITY_ORDER[a.entityType] ?? 9) - (ENTITY_ORDER[b.entityType] ?? 9) ||
			(TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9)
	);

	const sending = new Set(toSend.map((op) => op.id));
	return { toSend, dropIds: queued.filter((op) => !sending.has(op.id)).map((op) => op.id) };
}

/**
 * What a failed attempt says about the operation:
 * - `permanent`: the server refused the payload itself (400 / 403 / 413).
 *   Sending it again cannot work; the queue gives it up at once.
 * - `refused`: the server answered and turned this change down for another
 *   reason, in practice 404: the entity or its parent is not on the server.
 *   That can pass (the parent's own operation is still on its way), so the
 *   queue keeps sending it; only the user gives it up (the sync indicator).
 * - `undelivered`: no verdict on the change. No answer, a timeout, the
 *   session, the rate limit, a server error. Never given up.
 */
export type FailureKind = 'permanent' | 'refused' | 'undelivered';

export interface FailureVerdict {
	kind: FailureKind;
	/**
	 * The server cannot be reached or is not taking requests, so the rest of
	 * the run would fail the same way: stop and leave it for the next sync.
	 */
	stopRun: boolean;
}

/** An answer about the session, the rate limit or a request that timed out. */
const NOT_ABOUT_THE_CHANGE = new Set([401, 408, 425, 429]);
/** A gateway answering for a server that is down or restarting. */
const SERVER_AWAY = new Set([502, 503, 504]);

/** The HTTP status behind a failure: 0 for "no answer", null for a local error. */
function statusOf(error: unknown): number | null {
	if (error instanceof OperationFailedError) return error.status;
	// ApiClient throws a plain { message, status: 0 } when the request itself
	// failed (no network, timeout).
	if (typeof error === 'object' && error !== null && !(error instanceof Error)) {
		const status = (error as { status?: unknown }).status;
		if (typeof status === 'number') return status;
	}
	return null;
}

export function classifyFailure(error: unknown): FailureVerdict {
	if (error instanceof PermanentOperationError) return { kind: 'permanent', stopRun: false };

	const status = statusOf(error);
	// Thrown on this device (saving the server's answer failed, say): nothing
	// is known about the server, and the next operation may well go through.
	if (status === null) return { kind: 'undelivered', stopRun: false };
	if (status === 0 || NOT_ABOUT_THE_CHANGE.has(status) || SERVER_AWAY.has(status)) {
		return { kind: 'undelivered', stopRun: true };
	}
	if (status >= 400 && status < 500) return { kind: 'refused', stopRun: false };
	// 500 and the like: may be about this one change, so the run goes on.
	return { kind: 'undelivered', stopRun: false };
}

/**
 * The ids an operation needs on the server before it can succeed: its own
 * entity (an update needs the create) and the entity's parents.
 *
 * A refusal says something about the change only when none of these is still
 * waiting in the same run: "404, list not found" for a task whose list could
 * not be sent a moment ago is about the list, not the task.
 */
export function dependencyIds(op: StorageOfflineOperation): string[] {
	const ids = [op.entityId];
	const data = op.data;
	if (typeof data !== 'object' || data === null) return ids;

	const fields =
		op.entityType === 'task'
			? ['task_list_id', 'parent_task_id']
			: op.entityType === 'sub_task'
				? ['task_id']
				: ['targetListId'];
	for (const field of fields) {
		const value = (data as Record<string, unknown>)[field];
		if (typeof value === 'string' && value) ids.push(value);
	}
	return ids;
}
