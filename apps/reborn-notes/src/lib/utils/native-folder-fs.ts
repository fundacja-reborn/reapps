/**
 * FolderFs of this build: persistent access to a user-picked directory OUTSIDE
 * the app sandbox (folder sync, automated backup). The contract and what it is
 * for: `FolderFsPlugin` in `@reborn/platform`.
 *
 * The phones talk to the app-local `FolderFs` Capacitor plugin
 * (`createCapacitorFolderFs` in `@reborn/platform/native`), the desktop app to
 * the shell's own commands (`createDesktopFolderFs` in
 * `@reborn/platform/desktop`) - the same wrapper pattern as
 * `native-secure-storage.ts`. On web the body is dead code
 * (`__REBORN_NATIVE__` is a build-time `false`), so neither bridge reaches the
 * web bundle.
 *
 * The Capacitor proxy answers `then` too: never return what `getFolderFs()`
 * gives from an async function (the await would hang). Call it where it is
 * used.
 */

import type { FolderFsPlugin } from '@reborn/platform';
import { createDesktopFolderFs } from '@reborn/platform/desktop';
import {
  capacitorFolderFsDescribesDirectories,
  createCapacitorFolderFs
} from '@reborn/platform/native';

export type { FolderFsPlugin, NativeFsEntry } from '@reborn/platform';

let plugin: FolderFsPlugin | null = null;

/** The FolderFs of this shell. Throws on web builds (native-only capability). */
export function getFolderFs(): FolderFsPlugin {
  if (!__REBORN_NATIVE__) throw new Error('FolderFs is native-only');
  // Desktop (Tauri) shell: no Capacitor bridge exists there. One branch per
  // build (a constant ternary is what the bundler folds).
  plugin ??= __REBORN_DESKTOP__ ? createDesktopFolderFs() : createCapacitorFolderFs();
  return plugin;
}

/**
 * Whether this shell can say where a picked folder is (`describeDirectory`):
 * the desktop app and Android. iOS gives the folder's name only, and its
 * plugin proxy would still answer the call with one that can only fail, so
 * ask here first. A constant ternary, so the web bundle keeps none of it.
 */
export function folderFsDescribesDirectories(): boolean {
  return __REBORN_NATIVE__
    ? __REBORN_DESKTOP__
      ? true
      : capacitorFolderFsDescribesDirectories()
    : false;
}
