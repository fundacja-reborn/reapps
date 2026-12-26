/**
 * One sender of the offline queue per origin.
 *
 * Every tab of the app reads the same queue from the same IndexedDB. Since
 * the queue sends an operation again after a failed or interrupted attempt,
 * a second tab starting its sync in the middle of another tab's run would
 * take that tab's in-flight operations for interrupted ones and send them a
 * second time.
 */
export const QUEUE_LOCK_NAME = 'reborn-task-offline-queue';

/**
 * How long a tab waits for another tab's run. A run is a handful of short
 * requests, so this is reached only when that tab is stuck (a frozen
 * background tab, requests running into their timeouts).
 */
export const WAIT_FOR_OTHER_TAB_MS = 15_000;

/**
 * Run `fn` while this tab holds the queue lock. When another tab holds it,
 * this tab waits its turn: the other run started before it could see what
 * this tab has queued since, so skipping would leave such a change waiting
 * for the next sync. `fn` then reads the queue as that run left it.
 *
 * After WAIT_FOR_OTHER_TAB_MS without the lock `fn` does not run and
 * `whenBusy()` is returned, so a stuck tab cannot hold up the sync of the
 * others for good.
 *
 * Without the Web Locks API (an old WebView) `fn` just runs, as it did before
 * the lock existed. The native shells have a single WebView anyway.
 */
export async function withQueueLock<T>(fn: () => Promise<T>, whenBusy: () => T): Promise<T> {
	const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
	if (!locks?.request) return fn();

	const waiting = new AbortController();
	const giveUp = setTimeout(() => waiting.abort(), WAIT_FOR_OTHER_TAB_MS);
	try {
		return await locks.request(QUEUE_LOCK_NAME, { signal: waiting.signal }, () => {
			clearTimeout(giveUp);
			return fn();
		});
	} catch (error: unknown) {
		// Only the wait can be aborted: the timer is cleared the moment the
		// lock is granted, so an aborted signal means `fn` never started.
		if (waiting.signal.aborted) return whenBusy();
		throw error;
	} finally {
		clearTimeout(giveUp);
	}
}
