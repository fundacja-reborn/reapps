import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUEUE_LOCK_NAME, WAIT_FOR_OTHER_TAB_MS, withQueueLock } from './operation-queue-lock';

/**
 * The queue lock keeps two tabs of one origin from sending the same queue at
 * the same time. The fake below stands in for `navigator.locks` with the part
 * of the Web Locks API the lock uses: one holder per name, waiters served in
 * order, a waiting request ended by its abort signal.
 */

type LockCallback<T> = () => Promise<T> | T;

function fakeLockManager() {
	const held = new Set<string>();
	const waiters = new Map<string, Array<() => void>>();
	const requested: string[] = [];

	const release = (name: string) => {
		const next = waiters.get(name)?.shift();
		if (next) next();
		else held.delete(name);
	};

	return {
		requested,
		request<T>(
			name: string,
			options: { signal?: AbortSignal },
			callback: LockCallback<T>
		): Promise<T> {
			requested.push(name);
			return new Promise<T>((resolve, reject) => {
				const run = () => {
					held.add(name);
					Promise.resolve()
						.then(callback)
						.then(resolve, reject)
						.finally(() => release(name));
				};
				if (!held.has(name)) {
					run();
					return;
				}
				const queue = waiters.get(name) ?? [];
				waiters.set(name, queue);
				queue.push(run);
				options.signal?.addEventListener('abort', () => {
					const index = queue.indexOf(run);
					if (index === -1) return;
					queue.splice(index, 1);
					reject(new DOMException('The request was aborted.', 'AbortError'));
				});
			});
		}
	};
}

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function installLocks(locks: unknown) {
	Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
}

describe('withQueueLock', () => {
	let locks: ReturnType<typeof fakeLockManager>;

	beforeEach(() => {
		locks = fakeLockManager();
		installLocks(locks);
	});

	afterEach(() => {
		vi.useRealTimers();
		installLocks(undefined);
	});

	it('runs the queue right away when no tab is sending', async () => {
		const result = await withQueueLock(
			async () => 'sent',
			() => 'busy'
		);

		expect(result).toBe('sent');
		expect(locks.requested).toEqual([QUEUE_LOCK_NAME]);
	});

	it('waits for the tab that is sending, then runs', async () => {
		const events: string[] = [];
		const otherTab = deferred();

		const first = withQueueLock(
			async () => {
				events.push('first starts');
				await otherTab.promise;
				events.push('first ends');
				return 'first';
			},
			() => 'busy'
		);
		const second = withQueueLock(
			async () => {
				events.push('second starts');
				return 'second';
			},
			() => 'busy'
		);

		await Promise.resolve();
		await Promise.resolve();
		expect(events).toEqual(['first starts']);

		otherTab.resolve();
		expect(await first).toBe('first');
		expect(await second).toBe('second');
		expect(events).toEqual(['first starts', 'first ends', 'second starts']);
	});

	it('gives up the wait when the other tab is stuck, and does not run later', async () => {
		vi.useFakeTimers();
		const stuckTab = deferred();
		const fn = vi.fn(async () => 'sent');

		const stuck = withQueueLock(
			() => stuckTab.promise,
			() => undefined
		);
		const waiting = withQueueLock(fn, () => 'busy');

		await vi.advanceTimersByTimeAsync(WAIT_FOR_OTHER_TAB_MS - 1);
		expect(fn).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(await waiting).toBe('busy');

		stuckTab.resolve();
		await stuck;
		await vi.advanceTimersByTimeAsync(0);
		expect(fn).not.toHaveBeenCalled();
	});

	it('passes on an error of the run and frees the lock', async () => {
		await expect(
			withQueueLock(
				async () => {
					throw new Error('indexeddb failed');
				},
				() => 'busy'
			)
		).rejects.toThrow('indexeddb failed');

		expect(
			await withQueueLock(
				async () => 'sent',
				() => 'busy'
			)
		).toBe('sent');
	});

	it('runs without the Web Locks API', async () => {
		installLocks(undefined);

		expect(
			await withQueueLock(
				async () => 'sent',
				() => 'busy'
			)
		).toBe('sent');
	});
});
