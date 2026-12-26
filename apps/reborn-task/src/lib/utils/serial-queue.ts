/**
 * Runs async jobs one after another, in the order they were added.
 *
 * For work that reads state the previous job wrote (a new subtask takes its
 * position from the subtasks already saved), where the UI no longer blocks
 * the next request while one is running.
 *
 * A job that rejects does not stop the queue: the promise returned for that
 * job rejects, the next job still runs.
 */
export function createSerialQueue(): (job: () => Promise<void>) => Promise<void> {
	let tail: Promise<void> = Promise.resolve();

	return (job) => {
		const run = tail.then(job);
		tail = run.catch(() => undefined);
		return run;
	};
}
