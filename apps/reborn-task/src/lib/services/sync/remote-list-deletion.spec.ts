import { describe, it, expect } from 'vitest';
import { listsMissingOnServer, planRemoteListDeletion } from './remote-list-deletion';

const set = (...ids: string[]) => new Set(ids);

describe('listsMissingOnServer', () => {
	const base = {
		localLists: [
			{ id: 'default', is_default: true, sync_status: 'synced' },
			{ id: 'kept', is_default: false, sync_status: 'synced' },
			{ id: 'gone', is_default: false, sync_status: 'synced' }
		],
		serverListIds: set('default', 'kept'),
		syncedBeforePull: set('default', 'kept', 'gone'),
		listIdsWithPendingOps: set()
	};

	it('names a synced list that the full server answer no longer has', () => {
		expect(listsMissingOnServer(base)).toEqual(['gone']);
	});

	it('keeps a list that became synced while the pull was in flight', () => {
		// Created and pushed after the server built its answer: missing from it
		// only because the server answered first.
		expect(listsMissingOnServer({ ...base, syncedBeforePull: set('default', 'kept') })).toEqual(
			[]
		);
	});

	it('keeps a list with a local change the server has not seen', () => {
		for (const sync_status of ['pending', 'sync_error', 'conflict', undefined]) {
			const localLists = [{ id: 'gone', is_default: false, sync_status }];
			expect(listsMissingOnServer({ ...base, localLists })).toEqual([]);
		}
	});

	it('keeps a list with an operation still in the offline queue', () => {
		expect(listsMissingOnServer({ ...base, listIdsWithPendingOps: set('gone') })).toEqual([]);
	});

	it('never names the default list of this device', () => {
		expect(listsMissingOnServer({ ...base, serverListIds: set('kept') })).toEqual(['gone']);
		// Stored as 1 in some records.
		const localLists = [{ id: 'default', is_default: 1, sync_status: 'synced' }];
		expect(listsMissingOnServer({ ...base, localLists, serverListIds: set('kept') })).toEqual([]);
	});
});

describe('planRemoteListDeletion', () => {
	const base = {
		listIds: ['gone'],
		localTasks: [
			{ id: 'a', task_list_id: 'gone', sync_status: 'synced' },
			{ id: 'b', task_list_id: 'gone', sync_status: 'synced' },
			{ id: 'elsewhere', task_list_id: 'kept', sync_status: 'synced' }
		],
		serverTaskListIds: new Map<string, string>([['elsewhere', 'kept']]),
		syncedBeforePull: set('a', 'b', 'elsewhere'),
		taskIdsWithPendingOps: set()
	};

	it('removes the tasks the server deleted together with their list', () => {
		expect(planRemoteListDeletion(base)).toEqual({ adoptTaskIds: [], removeTaskIds: ['a', 'b'] });
	});

	it('takes the server version of a task the server moved to another list', () => {
		const serverTaskListIds = new Map([
			['a', 'kept'],
			['elsewhere', 'kept']
		]);
		expect(planRemoteListDeletion({ ...base, serverTaskListIds })).toEqual({
			adoptTaskIds: ['a'],
			removeTaskIds: ['b']
		});
	});

	it('never touches a task of a list the server still has', () => {
		// "elsewhere" is missing from the server answer here, but its list is not
		// one of the deleted lists: this is not a general sweep of tasks.
		const plan = planRemoteListDeletion({ ...base, serverTaskListIds: new Map() });
		expect(plan.removeTaskIds).toEqual(['a', 'b']);
		expect(plan.adoptTaskIds).toEqual([]);
	});

	it('leaves a task with work the server has not seen', () => {
		const localTasks = [
			{ id: 'new', task_list_id: 'gone', sync_status: 'pending' },
			{ id: 'rejected', task_list_id: 'gone', sync_status: 'sync_error' },
			{ id: 'queued', task_list_id: 'gone', sync_status: 'synced' }
		];
		const plan = planRemoteListDeletion({
			...base,
			localTasks,
			syncedBeforePull: set('new', 'rejected', 'queued'),
			taskIdsWithPendingOps: set('queued')
		});
		expect(plan).toEqual({ adoptTaskIds: [], removeTaskIds: [] });
	});

	it('leaves a task that became synced while the pull was in flight', () => {
		const plan = planRemoteListDeletion({ ...base, syncedBeforePull: set('b', 'elsewhere') });
		expect(plan.removeTaskIds).toEqual(['b']);
	});

	it('leaves a task the server still reports in the deleted list', () => {
		// Not expected from the server (the list row is gone), so nothing is
		// decided here and the caller keeps the list.
		const serverTaskListIds = new Map([['a', 'gone']]);
		const plan = planRemoteListDeletion({ ...base, serverTaskListIds });
		expect(plan).toEqual({ adoptTaskIds: [], removeTaskIds: ['b'] });
	});

	it('does nothing when no list was deleted elsewhere', () => {
		expect(planRemoteListDeletion({ ...base, listIds: [] })).toEqual({
			adoptTaskIds: [],
			removeTaskIds: []
		});
	});
});
