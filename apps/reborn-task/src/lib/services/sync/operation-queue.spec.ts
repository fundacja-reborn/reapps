import { describe, it, expect } from 'vitest';
import type { StorageOfflineOperation } from '@reborn/types';
import { OperationFailedError, PermanentOperationError } from './operation-error';
import {
	classifyFailure,
	dependencyIds,
	isQueued,
	prepareQueueRun,
	wasAttempted
} from './operation-queue';

let seq = 0;

function op(
	fields: Partial<StorageOfflineOperation> &
		Pick<StorageOfflineOperation, 'type' | 'entityType' | 'entityId'>
): StorageOfflineOperation {
	seq += 1;
	return {
		id: `op-${seq}`,
		operation: fields.type,
		data: { id: fields.entityId },
		createdAt: new Date(0).toISOString(),
		status: 'pending',
		timestamp: seq,
		...fields
	};
}

const ids = (operations: StorageOfflineOperation[]) => operations.map((o) => o.id);

describe('isQueued', () => {
	it('counts everything that has not finished, whatever happened to it before', () => {
		expect(isQueued({ status: 'pending' })).toBe(true);
		expect(isQueued({ status: undefined })).toBe(true);
		// The two states that used to drop out of the queue for good.
		expect(isQueued({ status: 'failed' })).toBe(true);
		expect(isQueued({ status: 'in_progress' })).toBe(true);
		expect(isQueued({ status: 'completed' })).toBe(false);
	});
});

describe('wasAttempted', () => {
	it('is false for an operation no request was made for', () => {
		expect(wasAttempted({ status: 'pending' })).toBe(false);
		expect(wasAttempted({ status: undefined })).toBe(false);
	});

	it('is true once a request may have reached the server', () => {
		expect(wasAttempted({ status: 'failed' })).toBe(true);
		expect(wasAttempted({ status: 'in_progress' })).toBe(true);
		expect(wasAttempted({ status: 'pending', retryCount: 1 })).toBe(true);
	});
});

describe('prepareQueueRun', () => {
	it('sends a failed and an interrupted operation again, oldest first', () => {
		const failed = op({ type: 'create', entityType: 'task', entityId: 't1', status: 'failed' });
		const interrupted = op({
			type: 'update',
			entityType: 'task',
			entityId: 't2',
			status: 'in_progress'
		});
		const waiting = op({ type: 'create', entityType: 'task', entityId: 't3' });

		const run = prepareQueueRun([waiting, interrupted, failed]);

		expect(ids(run.toSend)).toEqual(ids([failed, interrupted, waiting]));
		expect(run.dropIds).toEqual([]);
	});

	it('leaves a finished operation alone', () => {
		const done = op({ type: 'update', entityType: 'task', entityId: 't1', status: 'completed' });
		const run = prepareQueueRun([done]);
		expect(run.toSend).toEqual([]);
		expect(run.dropIds).toEqual([]);
	});

	it('keeps the create and only the newest update of an entity', () => {
		const create = op({ type: 'create', entityType: 'task', entityId: 't1' });
		const older = op({ type: 'update', entityType: 'task', entityId: 't1', status: 'failed' });
		const newer = op({ type: 'update', entityType: 'task', entityId: 't1' });

		const run = prepareQueueRun([newer, older, create]);

		expect(ids(run.toSend)).toEqual(ids([create, newer]));
		// The failed update is superseded by the edit made after it.
		expect(run.dropIds).toEqual([older.id]);
	});

	it('drops the updates before a delete', () => {
		const update = op({ type: 'update', entityType: 'sub_task', entityId: 's1' });
		const remove = op({ type: 'delete', entityType: 'sub_task', entityId: 's1' });

		const run = prepareQueueRun([update, remove]);

		expect(ids(run.toSend)).toEqual([remove.id]);
		expect(run.dropIds).toEqual([update.id]);
	});

	it('sends nothing for an entity created and deleted before the create was ever sent', () => {
		const create = op({ type: 'create', entityType: 'task', entityId: 't1' });
		const update = op({ type: 'update', entityType: 'task', entityId: 't1' });
		const remove = op({ type: 'delete', entityType: 'task', entityId: 't1' });

		const run = prepareQueueRun([create, update, remove]);

		expect(run.toSend).toEqual([]);
		expect(run.dropIds.sort()).toEqual(ids([create, update, remove]).sort());
	});

	it.each(['failed', 'in_progress'] as const)(
		'still sends the delete when the create was sent before (%s): the server may have the entity',
		(status) => {
			const create = op({ type: 'create', entityType: 'task', entityId: 't1', status });
			const update = op({ type: 'update', entityType: 'task', entityId: 't1' });
			const remove = op({ type: 'delete', entityType: 'task', entityId: 't1' });

			const run = prepareQueueRun([create, update, remove]);

			expect(ids(run.toSend)).toEqual([remove.id]);
			expect(run.dropIds.sort()).toEqual(ids([create, update]).sort());
		}
	);

	it('sends a parent before its children when their operations share a timestamp', () => {
		const subtask = op({ type: 'create', entityType: 'sub_task', entityId: 's1', timestamp: 5 });
		const task = op({ type: 'create', entityType: 'task', entityId: 't1', timestamp: 5 });
		const list = op({ type: 'create', entityType: 'task_list', entityId: 'l1', timestamp: 5 });

		const run = prepareQueueRun([subtask, task, list]);

		expect(ids(run.toSend)).toEqual(ids([list, task, subtask]));
	});

	it('sends the create before the update of the same entity at the same timestamp', () => {
		const update = op({ type: 'update', entityType: 'task', entityId: 't1', timestamp: 7 });
		const create = op({ type: 'create', entityType: 'task', entityId: 't1', timestamp: 7 });

		expect(ids(prepareQueueRun([update, create]).toSend)).toEqual(ids([create, update]));
	});

	it('keeps operations of different entities apart', () => {
		const createA = op({ type: 'create', entityType: 'task', entityId: 'a' });
		const deleteB = op({ type: 'delete', entityType: 'task', entityId: 'b' });
		// Same id, another kind of entity: not a create+delete pair.
		const deleteListA = op({ type: 'delete', entityType: 'task_list', entityId: 'a' });

		const run = prepareQueueRun([createA, deleteB, deleteListA]);

		expect(ids(run.toSend)).toEqual(ids([createA, deleteB, deleteListA]));
		expect(run.dropIds).toEqual([]);
	});
});

describe('classifyFailure', () => {
	it('gives up a payload the server rejected for good, without stopping the run', () => {
		const verdict = classifyFailure(new PermanentOperationError(400, 'invalid', 'POST: 400'));
		expect(verdict).toEqual({ kind: 'permanent', stopRun: false });
	});

	it('treats 404 and other 4xx answers as a refusal of this change', () => {
		for (const status of [404, 405, 409, 410, 422]) {
			expect(classifyFailure(new OperationFailedError(status, 'no')), `status ${status}`).toEqual({
				kind: 'refused',
				stopRun: false
			});
		}
	});

	it('never reads the session, a timeout or the rate limit as a verdict, and stops the run', () => {
		for (const status of [401, 408, 425, 429]) {
			expect(classifyFailure(new OperationFailedError(status, 'no')), `status ${status}`).toEqual({
				kind: 'undelivered',
				stopRun: true
			});
		}
	});

	it('stops the run when a gateway answers for a server that is away', () => {
		for (const status of [502, 503, 504]) {
			expect(classifyFailure(new OperationFailedError(status, 'no')), `status ${status}`).toEqual({
				kind: 'undelivered',
				stopRun: true
			});
		}
	});

	it('keeps going after a 500: it may be about this one change', () => {
		expect(classifyFailure(new OperationFailedError(500, 'boom'))).toEqual({
			kind: 'undelivered',
			stopRun: false
		});
	});

	it('stops the run when there was no answer at all', () => {
		// What ApiClient throws for a failed or timed-out request.
		expect(classifyFailure({ message: 'Failed to fetch', status: 0 })).toEqual({
			kind: 'undelivered',
			stopRun: true
		});
		// A response without a status.
		expect(classifyFailure(new OperationFailedError(0, 'failed'))).toEqual({
			kind: 'undelivered',
			stopRun: true
		});
	});

	it('keeps an operation whose answer could not be saved on this device', () => {
		expect(classifyFailure(new Error('IndexedDB write failed'))).toEqual({
			kind: 'undelivered',
			stopRun: false
		});
		expect(classifyFailure('odd')).toEqual({ kind: 'undelivered', stopRun: false });
	});
});

describe('dependencyIds', () => {
	it('names the entity itself and the list of a task', () => {
		const create = op({
			type: 'create',
			entityType: 'task',
			entityId: 't1',
			data: { id: 't1', task_list_id: 'l1' }
		});
		expect(dependencyIds(create)).toEqual(['t1', 'l1']);
	});

	it('names the template of a recurring task', () => {
		const create = op({
			type: 'create',
			entityType: 'task',
			entityId: 't2',
			data: { id: 't2', task_list_id: 'l1', parent_task_id: 't1' }
		});
		expect(dependencyIds(create)).toEqual(['t2', 'l1', 't1']);
	});

	it('names the task of a subtask', () => {
		const update = op({
			type: 'update',
			entityType: 'sub_task',
			entityId: 's1',
			data: { id: 's1', task_id: 't1' }
		});
		expect(dependencyIds(update)).toEqual(['s1', 't1']);
	});

	it('names the list the tasks of a deleted list move to', () => {
		const remove = op({
			type: 'delete',
			entityType: 'task_list',
			entityId: 'l1',
			data: { id: 'l1', deleteMode: 'move-tasks', targetListId: 'l2' }
		});
		expect(dependencyIds(remove)).toEqual(['l1', 'l2']);
	});

	it('copes with an operation that carries no data', () => {
		const remove = op({ type: 'delete', entityType: 'task', entityId: 't1', data: null });
		expect(dependencyIds(remove)).toEqual(['t1']);
	});
});
