import { setCapacitorRecentsPreviewHidden } from '@reborn/platform/native';

/**
 * The system's own picture of the app's window (Android): the card in the
 * recents screen, shown again for a moment while the app comes back. It is
 * taken before the web layer can paint the App Lock curtain, so with App Lock
 * on it would carry the notes. `app-lock.service.ts` hides it while App Lock is
 * enabled; the bridge and the why are in `screen-privacy.ts` of
 * `@reborn/platform/native`.
 *
 * Phone shells only: the web build folds `__REBORN_NATIVE__` to false and drops
 * the call, and the desktop shell has no such picture and no Capacitor bridge
 * to ask. On iOS and on Android 12 and older the call is a no-op.
 */
export async function setRecentsPreviewHidden(hidden: boolean): Promise<void> {
  if (!__REBORN_NATIVE__ || __REBORN_DESKTOP__) return;
  await setCapacitorRecentsPreviewHidden(hidden);
}
