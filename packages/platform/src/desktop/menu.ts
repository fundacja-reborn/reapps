/**
 * The app menu of the desktop shell on macOS (`packages/desktop-shell/src/menu.rs`),
 * the part every app shares.
 *
 * The menu is native, but its texts follow the app's language rather than the
 * system's: the page sends them (keys `desktop.menu.*` of the app's
 * translations) at startup and on each language change. The shell keeps
 * English texts until then. "Settings..." and the app's own File items come
 * back as events, so the page decides what they do on the screen it shows.
 *
 * Each app lists its own keys (the items that carry its name and its File
 * items) next to {@link COMMON_DESKTOP_MENU_KEYS}, and its own events.
 *
 * Desktop-only: callers sit behind `__REBORN_DESKTOP__`. On Windows and Linux
 * the shell has no menu and ignores the texts.
 */

import { getDesktopBridge, invokeDesktop } from './bridge';

/**
 * The translated texts of the items every app has, the keys of
 * `COMMON_TEXTS` in `menu.rs` (each app's `desktop-menu.spec.ts` checks them).
 */
export const COMMON_DESKTOP_MENU_KEYS = [
  'settings',
  'services',
  'hide_others',
  'show_all',
  'file',
  'edit',
  'undo',
  'redo',
  'cut',
  'copy',
  'paste',
  'select_all',
  'view',
  'window',
  'minimize',
  'zoom',
  'close_window'
] as const;

/** Translation key of a menu text. */
export const desktopMenuMessageId = (key: string): string => `desktop.menu.${key}`;

/** Event the shell emits for "Settings..." (`OPEN_SETTINGS_EVENT` in Rust). */
export const DESKTOP_MENU_SETTINGS_EVENT = 'desktop-menu:settings';

/**
 * The menu texts of `keys` in the current language. A key without a
 * translation comes back from svelte-i18n as the key itself; it is left out,
 * so that item keeps the text it has.
 */
export function desktopMenuTexts(
  keys: readonly string[],
  translate: (id: string) => string
): Record<string, string> {
  const texts: Record<string, string> = {};
  for (const key of keys) {
    const id = desktopMenuMessageId(key);
    const text = translate(id);
    if (text && text !== id) texts[key] = text;
  }
  return texts;
}

/** Send the menu texts of `keys` in the current language to the shell. Never rejects. */
export async function localizeDesktopMenu(
  keys: readonly string[],
  translate: (id: string) => string
): Promise<void> {
  try {
    await invokeDesktop<null>('desktop_menu_localize', {
      texts: desktopMenuTexts(keys, translate)
    });
  } catch {
    // The menu keeps its previous texts; nothing else depends on them.
  }
}

/** Call `handler` each time the shell emits `event`. Returns an unsubscribe. */
export function onDesktopMenuEvent(event: string, handler: () => void): () => void {
  const events = getDesktopBridge()?.event;
  if (!events) {
    return () => {
      /* outside the shell: nothing to stop */
    };
  }
  let stop: (() => void) | null = null;
  let stopped = false;
  events
    .listen(event, () => handler())
    .then(
      (unlisten) => {
        // Unsubscribed before the listener was in place: drop it right away.
        if (stopped) unlisten();
        else stop = unlisten;
      },
      () => {
        // No listener means the menu item does nothing; the app works on.
      }
    );
  return () => {
    stopped = true;
    stop?.();
  };
}

/** Call `handler` when the user picks "Settings...". Returns an unsubscribe. */
export function onDesktopMenuSettings(handler: () => void): () => void {
  return onDesktopMenuEvent(DESKTOP_MENU_SETTINGS_EVENT, handler);
}
