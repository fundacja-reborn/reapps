/**
 * The app menu of the desktop shell on macOS: what re/task adds to the shared
 * part (`@reborn/platform/desktop`, `menu.ts`; Rust: `reborn_desktop::menu`
 * with this app's `src-tauri/src/app_menu.rs`).
 *
 * The menu is native, but its texts follow the app's language rather than the
 * system's: the page sends them (keys `desktop.menu.*`, the `desktop.json`
 * namespace of the task translations) at startup and on each language change.
 * The shell keeps English texts until then. "Settings..." and "New Task" come
 * back as events, so the page decides what they do on the screen it shows.
 *
 * Desktop-only: callers sit behind `__REBORN_DESKTOP__`. On Windows and Linux
 * the shell has no menu and ignores the texts.
 */

import {
	COMMON_DESKTOP_MENU_KEYS,
	desktopMenuTexts as sharedMenuTexts,
	localizeDesktopMenu as sharedLocalizeMenu,
	onDesktopMenuEvent
} from '@reborn/platform/desktop';

export {
	DESKTOP_MENU_SETTINGS_EVENT,
	desktopMenuMessageId,
	onDesktopMenuSettings
} from '@reborn/platform/desktop';

/**
 * One key per translated menu text: re/task's own (`TEXTS` in `app_menu.rs`:
 * the items that carry the app's name, New Task, Back Up Now) and the shared ones
 * (`COMMON_TEXTS` in `menu.rs`), checked by `desktop-menu.spec.ts`.
 */
export const DESKTOP_MENU_KEYS = [
	'about',
	'hide',
	'quit',
	'new_task',
	'backup_now',
	...COMMON_DESKTOP_MENU_KEYS
] as const;

export type DesktopMenuKey = (typeof DESKTOP_MENU_KEYS)[number];

/** Event the shell emits for "New Task" (`NEW_TASK_EVENT` in `app_menu.rs`). */
export const DESKTOP_MENU_NEW_TASK_EVENT = 'desktop-menu:new-task';

/** Event the shell emits for "Back Up Now" (`BACKUP_NOW_EVENT` in `app_menu.rs`). */
export const DESKTOP_MENU_BACKUP_NOW_EVENT = 'desktop-menu:backup-now';

/**
 * The menu texts in the current language. A key without a translation comes
 * back from svelte-i18n as the key itself; it is left out, so that item keeps
 * the text it has.
 */
export function desktopMenuTexts(translate: (id: string) => string): Record<string, string> {
	return sharedMenuTexts(DESKTOP_MENU_KEYS, translate);
}

/** Send the menu texts in the current language to the shell. Never rejects. */
export function localizeDesktopMenu(translate: (id: string) => string): Promise<void> {
	return sharedLocalizeMenu(DESKTOP_MENU_KEYS, translate);
}

/**
 * Whether a menu item may act on this page. Not on the sign-in and lock
 * screens (the auth guard would send the user straight back, and the lock
 * screen would prompt again), nor on a public share view.
 */
export function canOpenSettingsFrom(pathname: string, base: string): boolean {
	return !pathname.startsWith(`${base}/auth/`) && !pathname.startsWith(`${base}/s/`);
}

/**
 * Whether the route is one of the task views (the `(app)` group: lists, filter
 * views, a task), where "New Task" opens the quick-add in place.
 */
export function isTaskView(routeId: string | null | undefined): boolean {
	return routeId?.startsWith('/(app)/') ?? false;
}

/**
 * "New Task" picked outside the task views (in Settings): the root layout
 * opens the task views and leaves this flag; the `(app)` layout opens the
 * quick-add once it is mounted.
 */
let newTaskPending = false;

export function setNewTaskPending(): void {
	newTaskPending = true;
}

/** Reads and clears the flag. */
export function takeNewTaskPending(): boolean {
	const pending = newTaskPending;
	newTaskPending = false;
	return pending;
}

/** Call `handler` when the user picks "New Task" (Cmd+N). Returns an unsubscribe. */
export function onDesktopMenuNewTask(handler: () => void): () => void {
	return onDesktopMenuEvent(DESKTOP_MENU_NEW_TASK_EVENT, handler);
}

/** Call `handler` when the user picks "Back Up Now". Returns an unsubscribe. */
export function onDesktopMenuBackupNow(handler: () => void): () => void {
	return onDesktopMenuEvent(DESKTOP_MENU_BACKUP_NOW_EVENT, handler);
}
