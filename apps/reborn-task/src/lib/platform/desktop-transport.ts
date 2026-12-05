/**
 * Desktop (Tauri) shell: route API requests through the shell's HTTP layer
 * before any other module of the client entry runs. CapacitorHttp does the
 * same job on mobile, patched in by the native bridge. Same as re/notes.
 *
 * `hooks.client.ts` imports this module FIRST, and that is the whole point:
 * ES modules run their imports before their own body, so a call in the body
 * of `hooks.client.ts` came after every imported module had loaded. Loading
 * `$lib/platform` (reached through the auth and sync services) starts the
 * connectivity probe, whose first request then went out through WebKit's own
 * fetch; CORS refuses it from `tauri://localhost`, and the app showed
 * "Offline" for up to 30 s after every start (re/task macOS M3 smoke,
 * 2026-12-05). `desktop-transport.spec.ts` keeps the import first.
 */
import { installDesktopFetch } from '@reborn/platform/desktop';

if (__REBORN_DESKTOP__) installDesktopFetch();
