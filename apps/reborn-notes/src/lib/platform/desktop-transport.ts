/**
 * Desktop (Tauri) shell: route API requests through the shell's HTTP layer
 * before any other module of the client entry runs. CapacitorHttp does the
 * same job on mobile, patched in by the native bridge. Same as re/task.
 *
 * `hooks.client.ts` imports this module FIRST, and that is the whole point:
 * ES modules run their imports before their own body, so a call in the body
 * of `hooks.client.ts` comes after every imported module has loaded. In
 * re/task, loading `$lib/platform` through the auth and sync services started
 * the connectivity probe before the transport was in place; WebKit's own
 * fetch then hit CORS from `tauri://localhost` and the app showed "Offline"
 * for up to 30 s after every start (re/task macOS M3 smoke, 2026-12-05).
 * re/notes' entry does not reach the probe today; the first import keeps it
 * that way whatever the entry imports later. `desktop-transport.spec.ts`
 * keeps the import first.
 */
import { installDesktopFetch } from '@reborn/platform/desktop';

if (__REBORN_DESKTOP__) installDesktopFetch();
