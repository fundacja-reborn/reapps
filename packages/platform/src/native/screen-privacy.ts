/**
 * The picture the system keeps of the app's window (Android).
 *
 * Android photographs a window the moment the app starts to leave the
 * foreground. It shows that picture as the card in the recents screen, and
 * again for a moment while the app comes back, before the app has drawn its
 * own first frame. The photograph is taken before the web layer can paint
 * anything in response to "the app is leaving", so the App Lock curtain
 * (`app-lock-background.ts`) cannot be in it: the notes or tasks are.
 *
 * With App Lock on, the app asks the system not to take that picture at all
 * (`Activity.setRecentsScreenshotEnabled(false)`, Android 13+). The system then
 * draws a plain surface in the window's background colour instead, in the
 * recents screen and on the way back, and the curtain covers the live webview
 * from its first frame. Screenshots taken by the user keep working, unlike
 * with `FLAG_SECURE`.
 *
 * Android 12 and older have no such switch: the call reports `false` and the
 * curtain stays the only cover there. iOS takes its picture later, after the
 * app had time to paint, and has no counterpart of this call.
 *
 * The native side is the app-local `ScreenPrivacy` plugin
 * (`android/.../ScreenPrivacyPlugin.java` in each app, registered in
 * `MainActivity`), reached through a raw `registerPlugin` proxy like the other
 * bridges here.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';

/** The plugin's method surface (see ScreenPrivacyPlugin.java). */
interface RawScreenPrivacyPlugin {
  setRecentsPreviewHidden(options: { hidden: boolean }): Promise<{ applied: boolean }>;
}

let rawPlugin: RawScreenPrivacyPlugin | null = null;

/**
 * Hide or restore the system's picture of the app's window. Resolves `true`
 * when the system took the setting, `false` where it has none (iOS, Android 12
 * and older) or the bridge failed. Never throws: privacy of the recents card
 * must not break the App Lock flow that asks for it.
 */
export async function setCapacitorRecentsPreviewHidden(hidden: boolean): Promise<boolean> {
  if (Capacitor.getPlatform() !== 'android') return false;
  try {
    // Kept in a module variable, never returned: the proxy is thenable, and
    // returning it from an async function would hang the caller.
    rawPlugin ??= registerPlugin<RawScreenPrivacyPlugin>('ScreenPrivacy');
    const result = await rawPlugin.setRecentsPreviewHidden({ hidden });
    return result?.applied === true;
  } catch {
    return false;
  }
}
