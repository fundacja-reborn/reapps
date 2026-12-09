/**
 * Payload and link checks for the service worker's push notifications.
 *
 * The server sends exactly one push shape: `{ type: 'task_reminder', task_id }`
 * (push-cron.ts), never any text. The service worker builds the notification
 * from local data, so nothing a push carries is shown or opened as-is: if the
 * push service or the server were ever abused, a forged push could not put
 * its own words or link in front of the user.
 *
 * Kept apart from service-worker.ts (which registers listeners on import) so
 * the checks are unit-tested.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The task id of a push, or null. Null covers every payload that is not a
 * `task_reminder` with a UUID `task_id`; the caller then shows the generic
 * reminder (browsers expect a visible notification for every push).
 */
export function reminderTaskId(payload: unknown): string | null {
	if (!payload || typeof payload !== 'object') return null;
	const { type, task_id } = payload as { type?: unknown; task_id?: unknown };
	if (type !== 'task_reminder') return null;
	return typeof task_id === 'string' && UUID_RE.test(task_id) ? task_id : null;
}

/**
 * The page a notification click opens: the notification's own URL when it is
 * on the app's origin, otherwise `fallback` (the app's start page).
 */
export function sameOriginTarget(raw: unknown, origin: string, fallback: string): string {
	if (typeof raw !== 'string' || raw === '') return fallback;
	try {
		const url = new URL(raw, origin);
		return url.origin === origin ? url.href : fallback;
	} catch {
		return fallback;
	}
}
