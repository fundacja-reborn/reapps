/**
 * User-facing toast for permanent push rejections (sync_status: 'sync_error').
 *
 * Kept out of the sync engine so it stays free of UI imports and can be mocked
 * in sync tests. The persistent surfaces (red footer count + per-task badge +
 * inline reason) are driven by store state; this toast is the one-shot "it just
 * happened" signal after a batch push. Mirrors notes' `sync-error-notify.ts`.
 */
import { get } from 'svelte/store';
import { toastStore } from '@reborn/ui';
import { t } from '$lib/stores/i18n.store';
import { failedOperations } from '$lib/stores/offline-operations.store';
import type { SyncErrorCode } from '@reborn/types';

/** Localised one-line reason for a given rejection code (used inline + in toasts). */
export function syncErrorMessage(code: SyncErrorCode): string {
	const $t = get(t);
	switch (code) {
		case 'too_large':
			return $t('sync.errors.too_large');
		case 'quota_exceeded':
			return $t('sync.errors.quota_exceeded');
		case 'invalid':
			return $t('sync.errors.invalid');
		case 'rejected':
			return $t('sync.errors.rejected');
	}
}

/**
 * One aggregated toast after a sync left `count` items permanently rejected.
 *
 * Intentionally a count + pointer, not a list: a batch can reject several
 * items, and a toast is transient. The per-item reason is shown inline on each
 * marked task row (TaskItem), which is where the user goes to act.
 */
export function notifyTaskSyncErrors(count: number): void {
	if (count <= 0) return;
	const $t = get(t);
	toastStore.error($t('sync.errors.toast_batch', { values: { count } }), {
		description: $t('sync.errors.toast_marked')
	});
}

/**
 * The answer to a tap on the sync indicator that could not finish the job.
 *
 * Other errors stay until the user closes them (see `toastStore.error`). This
 * one is a note about a state the indicator itself keeps showing ("Sync
 * error") and the app keeps working on, so it goes away on its own. Left on
 * screen it still said "could not be sent yet" after the changes had been
 * sent, and on a phone it sat on top of the indicator, which by then said
 * "Synced" (native smoke test, 2026-12-26).
 *
 * One id for both messages: a second tap replaces the answer to the first.
 */
const RETRY_ANSWER_TOAST_ID = 'sync:retry-answer';

/** How long the answer stays on screen. Two sentences need more than Sonner's 4 s. */
export const RETRY_ANSWER_TOAST_MS = 8000;

let watchingQueue = false;

/**
 * Take the answer down as soon as nothing failed is left in the queue: the
 * next sync may send the changes a moment after the tap, and the time limit
 * alone does not cover a toast the pointer rests on (Sonner pauses it there,
 * and in a narrow window it appears right under the click). One subscription
 * for the session, started by the first answer; removing a toast that is no
 * longer on screen does nothing.
 */
function removeAnswerWhenQueueEmpties(): void {
	if (watchingQueue) return;
	watchingQueue = true;
	failedOperations.subscribe((operations) => {
		if (operations.length === 0) toastStore.remove(RETRY_ANSWER_TOAST_ID);
	});
}

/**
 * "Some changes could not be sent yet": the tap sent the queue again and
 * failed operations remain.
 */
export function notifyChangesStillWaiting(): void {
	toastStore.error(get(t)('sync.partial_failure'), {
		id: RETRY_ANSWER_TOAST_ID,
		duration: RETRY_ANSWER_TOAST_MS
	});
	removeAnswerWhenQueueEmpties();
}

/** "Synchronization failed": the sync started by the tap could not run at all. */
export function notifySyncFailed(): void {
	toastStore.error(get(t)('sync.failed'), {
		id: RETRY_ANSWER_TOAST_ID,
		duration: RETRY_ANSWER_TOAST_MS
	});
}
