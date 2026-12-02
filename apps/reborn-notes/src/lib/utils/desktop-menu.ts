/**
 * The app menu of the desktop shell on macOS: what re/notes adds to the shared
 * part (`@reborn/platform/desktop`, `menu.ts`; Rust: `reborn_desktop::menu`
 * with this app's `src-tauri/src/app_menu.rs`).
 *
 * The menu is native, but its texts follow the app's language rather than the
 * system's: the page sends them (keys `desktop.menu.*`) at startup and on each
 * language change. The shell keeps English texts until then. "Settings...",
 * "New Note" and "Back Up Now" come back as events, so the page decides what
 * they do on the screen it shows.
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
 * One key per translated menu text: re/notes' own (`TEXTS` in `app_menu.rs`:
 * the items that carry the app's name, New Note, Back Up Now) and the shared
 * ones (`COMMON_TEXTS` in `menu.rs`), checked by `desktop-menu.spec.ts`.
 */
export const DESKTOP_MENU_KEYS = [
  'about',
  'hide',
  'quit',
  'new_note',
  'backup_now',
  ...COMMON_DESKTOP_MENU_KEYS
] as const;

export type DesktopMenuKey = (typeof DESKTOP_MENU_KEYS)[number];

/** Event the shell emits for "New Note" (`NEW_NOTE_EVENT` in `app_menu.rs`). */
export const DESKTOP_MENU_NEW_NOTE_EVENT = 'desktop-menu:new-note';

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
 * Whether "Settings..." may open the settings from this page. Not from the
 * sign-in and lock screens (the auth guard would send the user straight back,
 * and the lock screen would prompt again), nor from a public share view.
 */
export function canOpenSettingsFrom(pathname: string, base: string): boolean {
  return !pathname.startsWith(`${base}/auth/`) && !pathname.startsWith(`${base}/s/`);
}

/** Whether `pathname` is the notes view (the app's root route). */
export function isNotesView(pathname: string, base: string): boolean {
  if (!pathname.startsWith(base)) return false;
  return (pathname.slice(base.length) || '/') === '/';
}

/**
 * "New Note" picked outside the notes view (in Settings): the layout opens the
 * notes view and leaves this flag; the view creates the note once its start
 * place is open, so the restored place cannot cover the new note.
 */
let newNotePending = false;

export function setNewNotePending(): void {
  newNotePending = true;
}

/** Reads and clears the flag. */
export function takeNewNotePending(): boolean {
  const pending = newNotePending;
  newNotePending = false;
  return pending;
}

/** Call `handler` when the user picks "New Note" (Cmd+N). Returns an unsubscribe. */
export function onDesktopMenuNewNote(handler: () => void): () => void {
  return onDesktopMenuEvent(DESKTOP_MENU_NEW_NOTE_EVENT, handler);
}

/** Call `handler` when the user picks "Back Up Now". Returns an unsubscribe. */
export function onDesktopMenuBackupNow(handler: () => void): () => void {
  return onDesktopMenuEvent(DESKTOP_MENU_BACKUP_NOW_EVENT, handler);
}
