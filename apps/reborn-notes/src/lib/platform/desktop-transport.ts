/**
 * Desktop (Tauri) shell: route API requests through the shell's HTTP layer
 * before any module sends one. CapacitorHttp does the same job on mobile,
 * patched in by the native bridge. Same as re/task.
 *
 * Every module that sends a request while it loads imports this module
 * itself, before anything else: today `$lib/platform` (its connectivity probe
 * starts with the platform singleton) and `hooks.client.ts` (the client
 * entry). Only an import edge orders modules in the built app. The bundler
 * moves shared modules into chunks that the entry chunk imports, and those
 * run before the entry's own code, whatever the order of imports in the
 * source: imported first by `hooks.client.ts` alone, this module still ran
 * after the probe. Installed in the body of `hooks.client.ts` before that,
 * the same. Either way the probe's first request went out through WebKit's
 * own fetch, CORS refused it from `tauri://localhost`, and the app showed
 * "Offline" for up to 30 s after every start (re/task macOS M3 smoke,
 * 2026-12-05; re/notes' entry does not reach the probe, it has the same
 * structure so that it never does). `desktop-transport.spec.ts` keeps both imports first.
 *
 * Also the shell's `window.confirm`: its dialog plugin makes it return a
 * Promise, which reads as "yes", so it is replaced with one that throws
 * (`installDesktopConfirmGuard`).
 */
import { installDesktopConfirmGuard, installDesktopFetch } from '@reborn/platform/desktop';

if (__REBORN_DESKTOP__) {
  installDesktopFetch();
  installDesktopConfirmGuard();
}
