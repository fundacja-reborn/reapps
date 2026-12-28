/**
 * FolderFs in the phone shells: the raw bridge to the app-local `FolderFs`
 * Capacitor plugin (`ios/App/App/FolderFsPlugin.swift`,
 * `android/.../FolderFsPlugin.java` in each app, registered in
 * `MainViewController` / `MainActivity`). The contract is `FolderFsPlugin` in
 * `../folder-fs.ts`.
 *
 * Talks DIRECTLY to the natively registered plugin through
 * `registerPlugin('FolderFs')` - the same raw-proxy pattern as the other
 * bridges here (no JS convenience layer, no nested dynamic import that could
 * wedge boot, guideline 61).
 *
 * The proxy answers EVERY property with a native method wrapper, `then`
 * included: never resolve a promise with it (returning it from an async
 * function makes the await hang forever). Call it where it is used.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import type { FolderFsPlugin } from '../folder-fs';

let plugin: FolderFsPlugin | null = null;

/** The FolderFs plugin proxy of this app (one per JS context). */
export function createCapacitorFolderFs(): FolderFsPlugin {
  plugin ??= registerPlugin<FolderFsPlugin>('FolderFs');
  return plugin;
}

/**
 * Whether the plugin of this phone shell has `describeDirectory`: Android
 * does, iOS does not. The proxy cannot be asked (it answers every method name
 * and would make a bridge call that can only fail), so the platform decides.
 */
export function capacitorFolderFsDescribesDirectories(): boolean {
  return Capacitor.getPlatform() === 'android';
}
