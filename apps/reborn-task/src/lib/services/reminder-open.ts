/**
 * Opens the task of a clicked reminder once the app can show it (phones and
 * the Mac).
 *
 * A click can arrive while the app is still starting (it started the app) or
 * while App Lock takes over on the return to the app. Navigating right away
 * then reached a task page that could not load its task: before storage was
 * up the task "did not exist" (a toast and back to the start), and with the
 * key locked the load failed ("Task not found" without a redirect). Found in
 * the re/task macOS M3 smoke, 2026-12-05.
 *
 * So the task waits here until {@link PendingTaskOpenerDeps.canOpen} (storage
 * and the decrypted stores up, the key unlocked, not on a sign-in or lock
 * screen), and the caller pokes the opener whenever that may have changed:
 * after each navigation and when start-up finishes. A navigation that a lock
 * screen interrupts is tried again after the unlock, up to
 * {@link MAX_OPEN_TRIES} times; arriving on the task's page ends the request.
 */

export interface PendingTaskOpenerDeps {
	/** The app can show a task now. */
	canOpen: () => boolean;
	/** The task whose page is open, if any. */
	currentTaskId: () => string | null;
	/** Navigate to the task's page. */
	open: (taskId: string) => void;
}

/** Navigations tried for one click before it is dropped. */
export const MAX_OPEN_TRIES = 3;

export interface PendingTaskOpener {
	/** A reminder of this task was clicked: open it as soon as the app can. */
	request(taskId: string): void;
	/** Something changed (navigation, start-up done): open the task if it waits. */
	poke(): void;
	/** The task waiting to be opened, if any. */
	readonly pending: string | null;
}

export function createPendingTaskOpener(deps: PendingTaskOpenerDeps): PendingTaskOpener {
	let taskId: string | null = null;
	let tries = 0;

	function poke(): void {
		if (!taskId) return;
		if (deps.currentTaskId() === taskId) {
			taskId = null;
			return;
		}
		if (!deps.canOpen()) return;
		if (tries >= MAX_OPEN_TRIES) {
			taskId = null;
			return;
		}
		tries++;
		deps.open(taskId);
	}

	return {
		request(id: string): void {
			taskId = id;
			tries = 0;
			poke();
		},
		poke,
		get pending(): string | null {
			return taskId;
		}
	};
}
