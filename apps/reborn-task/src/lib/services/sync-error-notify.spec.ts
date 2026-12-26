/**
 * Toasts raised by the sync: which stay until closed and which go away.
 *
 * Regression (native smoke test, 2026-12-26): the answer to a tap on "Sync
 * error" used the default of `toastStore.error`, which keeps an error on
 * screen until the user closes it. The message "Some changes could not be
 * sent yet" was still up after the changes had been sent, and on a phone it
 * covered the indicator that by then said "Synced".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Writable } from 'svelte/store';

vi.mock('@reborn/ui', () => ({
	toastStore: { error: vi.fn(), remove: vi.fn() }
}));

vi.mock('$lib/stores/i18n.store', async () => {
	const { readable } = await import('svelte/store');
	return { t: readable((key: string) => key) };
});

vi.mock('$lib/stores/offline-operations.store', async () => {
	const { writable } = await import('svelte/store');
	return { failedOperations: writable<unknown[]>([]) };
});

import { toastStore } from '@reborn/ui';
import { failedOperations } from '$lib/stores/offline-operations.store';
import {
	RETRY_ANSWER_TOAST_MS,
	notifyChangesStillWaiting,
	notifySyncFailed,
	notifyTaskSyncErrors
} from './sync-error-notify';

const queue = failedOperations as unknown as Writable<unknown[]>;
const error = vi.mocked(toastStore.error);
const remove = vi.mocked(toastStore.remove);

/** Options of the last toast raised. */
function lastOptions() {
	const call = error.mock.calls.at(-1);
	if (!call) throw new Error('no toast was raised');
	return call[1];
}

beforeEach(() => {
	vi.useFakeTimers();
	error.mockClear();
	remove.mockClear();
	queue.set([{ id: 'op-1', status: 'failed' }]);
});

afterEach(() => {
	vi.runOnlyPendingTimers();
	vi.useRealTimers();
});

describe('answer to a tap on the sync indicator', () => {
	it('goes away on its own when changes are still waiting', () => {
		notifyChangesStillWaiting();

		expect(error).toHaveBeenCalledTimes(1);
		expect(error.mock.calls[0][0]).toBe('sync.partial_failure');
		expect(lastOptions()?.duration).toBe(RETRY_ANSWER_TOAST_MS);
		expect(Number.isFinite(RETRY_ANSWER_TOAST_MS)).toBe(true);
		expect(remove).not.toHaveBeenCalled();
	});

	it('is taken down at once when the queue empties while it is up', () => {
		notifyChangesStillWaiting();
		const id = lastOptions()?.id;

		vi.advanceTimersByTime(2000);
		queue.set([]);

		expect(remove).toHaveBeenCalledTimes(1);
		expect(remove).toHaveBeenCalledWith(id);
	});

	it('stays up while failed changes remain in the queue', () => {
		notifyChangesStillWaiting();

		queue.set([{ id: 'op-1', status: 'failed' }, { id: 'op-2', status: 'failed' }]);
		queue.set([{ id: 'op-2', status: 'failed' }]);

		expect(remove).not.toHaveBeenCalled();
	});

	it('is taken down when the queue empties after its time, too', () => {
		// The pointer can rest on the toast (it appears under the click in a
		// narrow window) and Sonner pauses it there for as long as it stays.
		notifyChangesStillWaiting();
		const id = lastOptions()?.id;

		vi.advanceTimersByTime(RETRY_ANSWER_TOAST_MS * 5);
		queue.set([]);

		expect(remove).toHaveBeenCalledWith(id);
	});

	it('watches the queue once, however many times the indicator is tapped', () => {
		notifyChangesStillWaiting();
		notifyChangesStillWaiting();
		notifyChangesStillWaiting();

		queue.set([]);

		expect(remove).toHaveBeenCalledTimes(1);
	});

	it('goes away on its own when the sync could not run', () => {
		notifySyncFailed();

		expect(error.mock.calls[0][0]).toBe('sync.failed');
		expect(lastOptions()?.duration).toBe(RETRY_ANSWER_TOAST_MS);
	});

	it('uses one id, so a second tap replaces the first answer', () => {
		notifySyncFailed();
		const first = lastOptions()?.id;
		notifyChangesStillWaiting();

		expect(first).toBeTruthy();
		expect(lastOptions()?.id).toBe(first);
	});
});

describe('changes the server rejected for good', () => {
	it('stay on screen until closed', () => {
		notifyTaskSyncErrors(2);

		expect(error).toHaveBeenCalledTimes(1);
		expect(lastOptions()?.duration).toBeUndefined();
	});

	it('raise nothing for a run without rejections', () => {
		notifyTaskSyncErrors(0);

		expect(error).not.toHaveBeenCalled();
	});
});
