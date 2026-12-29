/**
 * Whether the folded "later" group of a task view is open (due-horizon.ts).
 *
 * Kept per view, a filter section or a list id, and only on this device, like
 * the sort of each view (task-sort.store.ts): how far ahead someone wants to
 * look differs between a phone and a desktop. A view that was never opened is
 * closed. Flags only, no user content.
 */

import { writable } from 'svelte/store';
import { browser } from '$app/environment';
import { createLogger } from '@reborn/utils';

const logger = createLogger('later-group');

const STORAGE_KEY = 'reborn-task-later-group-open';

/** The views whose group is open. A closed view has no entry. */
export type OpenLaterGroups = Readonly<Record<string, true>>;

function load(): OpenLaterGroups {
	if (!browser) return {};
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		const open: Record<string, true> = {};
		for (const [view, value] of Object.entries(parsed)) {
			if (value === true) open[view] = true;
		}
		return open;
	} catch (err) {
		logger.warn('Failed to read the open "later" groups, starting closed', err);
		return {};
	}
}

function persist(open: OpenLaterGroups): void {
	if (!browser) return;
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(open));
	} catch (err) {
		// Quota / private mode: the group still opens, it is just not remembered.
		logger.warn('Failed to remember the open "later" groups', err);
	}
}

function createLaterGroupStore() {
	const { subscribe, update } = writable<OpenLaterGroups>(load());

	return {
		subscribe,

		/** Opens the group of a view, or closes it when it is open. */
		toggle(viewId: string) {
			update((open) => {
				const next: Record<string, true> = { ...open };
				if (next[viewId]) delete next[viewId];
				else next[viewId] = true;
				persist(next);
				return next;
			});
		}
	};
}

export const laterGroupOpen = createLaterGroupStore();
