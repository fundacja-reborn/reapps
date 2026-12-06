/**
 * Native builds: the "update required" pause of server traffic
 * (`installUpdatePause` in @reborn/platform), installed in front of the
 * shell's own transport (CapacitorHttp on the phones, desktop-transport on
 * desktop) before any module sends a request.
 *
 * It imports desktop-transport itself: only an import edge orders modules in
 * the built app (see desktop-transport.ts), and the pause has to wrap the
 * shell transport, not the webview's fetch underneath it. Every module that
 * sends a request while it loads imports this one right after
 * desktop-transport (`$lib/platform`, `hooks.client.ts`), which
 * `desktop-transport.spec.ts` keeps in place.
 */
import './desktop-transport';
import { installUpdatePause } from '@reborn/platform';
import { appUpdateStore } from '$lib/stores/app-update.store';
import { API_BASE } from '$lib/utils/api-base';

if (__REBORN_NATIVE__) {
  let paused = false;
  appUpdateStore.subscribe((state) => {
    paused = state.paused;
  });
  installUpdatePause({ apiBase: API_BASE, isPaused: () => paused });
}
