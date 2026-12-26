import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskEncryptedBooleans } from '@reborn/types';

/**
 * The task index feeds every task list in the app. These tests pin how it
 * behaves while it is being rebuilt, because the list on screen reads it the
 * whole time:
 *
 * - a rebuild never passes through an empty index (the list used to blink to
 *   its empty state and back on every sync, three times during a cold start);
 * - a change the user makes while a rebuild runs is not lost by the swap;
 * - of two overlapping builds the newer one wins;
 * - a build still running at lock or logout does not bring decrypted titles
 *   back into memory.
 */

const { getAll, isInitialized } = vi.hoisted(() => ({
	getAll: vi.fn<() => Promise<TaskEncryptedBooleans[]>>(),
	isInitialized: vi.fn(() => true)
}));

vi.mock('@reborn/storage', () => ({ taskStore: { getAll } }));

vi.mock('@reborn/crypto', () => ({
	cryptoManager: {
		isInitialized,
		decryptText: vi.fn(async (ciphertext: string) => ciphertext.replace('enc:', '')),
		decryptObject: vi.fn(async () => ({}))
	}
}));

import { taskIndex, type TaskIndexEntry } from './task-title-index.svelte';

function task(id: string, overrides: Partial<TaskEncryptedBooleans> = {}): TaskEncryptedBooleans {
	return {
		id,
		title_encrypted: `enc:title ${id}`,
		task_list_id: 'list-1',
		created_at: '2026-01-01T00:00:00.000Z',
		updated_at: '2026-01-01T00:00:00.000Z',
		position: 0,
		is_completed: false,
		is_starred: false,
		is_template: false,
		deleted_at: null,
		...overrides
	} as unknown as TaskEncryptedBooleans;
}

function entry(title: string, overrides: Partial<TaskIndexEntry> = {}): TaskIndexEntry {
	return {
		title,
		listId: 'list-1',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		isCompleted: false,
		isStarred: false,
		isDeleted: false,
		deletedAt: null,
		dueDate: null,
		hasTime: false,
		isRecurring: false,
		isTemplate: false,
		completedAt: null,
		completedOccurrencesCount: 0,
		position: 0,
		parentTaskId: null,
		...overrides
	};
}

/** A store read that the test answers when it chooses to. */
function deferredRead() {
	let resolve!: (tasks: TaskEncryptedBooleans[]) => void;
	const promise = new Promise<TaskEncryptedBooleans[]>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const ids = () =>
	taskIndex
		.getFiltered()
		.items.map((item) => item.id)
		.sort();

/** Let the pending store read, the decryption and the batch pause finish. */
const settle = () => new Promise((r) => setTimeout(r, 5));

describe('TaskIndex', () => {
	beforeEach(() => {
		taskIndex.clear();
		getAll.mockReset();
		isInitialized.mockReturnValue(true);
	});

	it('keeps the current entries readable for the whole rebuild', async () => {
		getAll.mockResolvedValueOnce([task('a'), task('b')]);
		await taskIndex.build();
		expect(ids()).toEqual(['a', 'b']);

		const sizes: number[] = [];
		const stop = taskIndex.onChange(() => sizes.push(taskIndex.count));

		const read = deferredRead();
		getAll.mockReturnValueOnce(read.promise);
		const rebuild = taskIndex.rebuild();

		// The store read has not even answered yet: the list still has its rows.
		expect(ids()).toEqual(['a', 'b']);
		await settle();
		expect(ids()).toEqual(['a', 'b']);

		read.resolve([task('a'), task('b'), task('c')]);
		await rebuild;
		stop();

		expect(ids()).toEqual(['a', 'b', 'c']);
		// One notification, with the new content. Never an empty index in between.
		expect(sizes).toEqual([3]);
	});

	it('drops entries that are gone from the store', async () => {
		getAll.mockResolvedValueOnce([task('a'), task('b')]);
		await taskIndex.build();

		getAll.mockResolvedValueOnce([task('b')]);
		await taskIndex.rebuild();

		expect(ids()).toEqual(['b']);
	});

	it('keeps a change made while the rebuild was running', async () => {
		getAll.mockResolvedValueOnce([task('a'), task('b')]);
		await taskIndex.build();

		// The rebuild reads the store before the three changes below reach it.
		const read = deferredRead();
		getAll.mockReturnValueOnce(read.promise);
		const rebuild = taskIndex.rebuild();

		taskIndex.patch('a', { isCompleted: true });
		taskIndex.remove('b');
		taskIndex.update('c', entry('created during the rebuild'));

		read.resolve([task('a'), task('b')]);
		await rebuild;

		expect(taskIndex.get('a')?.isCompleted).toBe(true);
		expect(taskIndex.get('b')).toBeUndefined();
		expect(taskIndex.get('c')?.title).toBe('created during the rebuild');
	});

	it('does not replay a change that the build already read from the store', async () => {
		getAll.mockResolvedValueOnce([task('a')]);
		await taskIndex.build();

		const first = deferredRead();
		getAll.mockReturnValueOnce(first.promise);
		const older = taskIndex.rebuild();

		// Made before the second build starts, so that build reads it from the
		// store. Replaying it would put the old title over what the store holds
		// by then (a sync pull wrote a newer one).
		taskIndex.patch('a', { title: 'edited locally' });

		getAll.mockResolvedValueOnce([task('a', { title_encrypted: 'enc:newer from the server' })]);
		const newer = taskIndex.rebuild();

		first.resolve([task('a')]);
		await Promise.all([older, newer]);

		expect(taskIndex.get('a')?.title).toBe('newer from the server');
	});

	it('lets the newer of two overlapping builds win, and the older one wait for it', async () => {
		const first = deferredRead();
		const second = deferredRead();
		getAll.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

		let olderDone = false;
		const older = taskIndex.build().then(() => {
			olderDone = true;
		});
		const newer = taskIndex.build();

		// The older read answers first, with what is by now a stale snapshot.
		first.resolve([task('stale')]);
		await settle();
		expect(ids()).toEqual([]);
		expect(olderDone).toBe(false);

		second.resolve([task('fresh')]);
		await Promise.all([older, newer]);

		expect(ids()).toEqual(['fresh']);
		expect(olderDone).toBe(true);
	});

	it('does not publish a build that was running when the index was cleared', async () => {
		const read = deferredRead();
		getAll.mockReturnValueOnce(read.promise);
		const build = taskIndex.build();

		// Lock or logout.
		taskIndex.clear();

		read.resolve([task('a'), task('b')]);
		await build;
		await settle();

		expect(taskIndex.count).toBe(0);
		expect(taskIndex.isBuilding).toBe(false);
	});

	it('reports ready only after a build has filled it, and not after a clear', async () => {
		expect(taskIndex.isReady).toBe(false);

		const read = deferredRead();
		getAll.mockReturnValueOnce(read.promise);
		const build = taskIndex.build();
		// Still reading: an empty index here means "not loaded", not "no tasks".
		expect(taskIndex.isReady).toBe(false);

		read.resolve([]);
		await build;
		// An account without tasks is ready too: now the list is known to be empty.
		expect(taskIndex.isReady).toBe(true);
		expect(taskIndex.count).toBe(0);

		taskIndex.clear();
		expect(taskIndex.isReady).toBe(false);
	});

	it('empties the index on rebuild when there is no key to decrypt with', async () => {
		getAll.mockResolvedValueOnce([task('a')]);
		await taskIndex.build();
		expect(taskIndex.count).toBe(1);

		isInitialized.mockReturnValue(false);
		await taskIndex.rebuild();

		expect(taskIndex.count).toBe(0);
		expect(taskIndex.isReady).toBe(false);
		expect(getAll).toHaveBeenCalledTimes(1);
	});
});
