/**
 * Folder access of this shell (FolderFs): a user-picked directory outside the
 * app sandbox that the app can read and write across launches. re/task uses it
 * for one thing, the folder of the automatic backup (`$lib/services/auto-backup`).
 *
 * The contract and both implementations are shared with re/notes
 * (`FolderFsPlugin` in `@reborn/platform`): the app-local Capacitor plugin on
 * the phones (`FolderFsPlugin.java` / `.swift`, a copy of the re/notes plugin
 * pinned by `native-folder-fs-plugin.regression.spec.ts`), the shell's own
 * `folder_fs_*` commands in the desktop app.
 *
 * `isSameDirectory` of the contract is not offered by the re/task desktop
 * shell (re/notes needs it for folder sync) and must not be called here
 * (`desktop-capabilities.spec.ts`).
 *
 * On web the body is dead code (`__REBORN_NATIVE__` is a build-time `false`),
 * so neither bridge reaches the web bundle.
 */
import type { FolderFsPlugin } from '@reborn/platform';
import { createDesktopFolderFs } from '@reborn/platform/desktop';
import {
	capacitorFolderFsDescribesDirectories,
	createCapacitorFolderFs
} from '@reborn/platform/native';

export type { FolderFsPlugin, NativeFsEntry } from '@reborn/platform';

let plugin: FolderFsPlugin | null = null;

/**
 * The folder access of this shell. Synchronous on purpose: a Capacitor plugin
 * is a Proxy that answers `then` too, so it must never be the value a promise
 * resolves with (the await would hang). Throws on web builds.
 */
export function getFolderFs(): FolderFsPlugin {
	if (!__REBORN_NATIVE__) {
		throw new Error('FolderFs is native-only');
	}
	// One branch per build (a constant ternary is what the bundler folds).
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
