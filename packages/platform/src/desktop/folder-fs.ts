/**
 * FolderFs for the desktop (Tauri) shell: access to folders the user linked
 * through the system dialog, behind the shell's `folder_fs_*` commands
 * (`packages/desktop-shell/src/folder_fs.rs`).
 *
 * Same contract as the Capacitor plugin (`FolderFsPlugin` in
 * `../folder-fs.ts`); each app's `$lib/utils/native-folder-fs.ts` hands this
 * implementation out on desktop builds - so the folder sync of re/notes and
 * the automated backup of both apps work unchanged.
 *
 * The `bookmark` is a random token here, not a path: the shell keeps the
 * token -> folder mapping on its side and resolves every call against it, so
 * page code can only reach folders the user picked (see the trust model in
 * `folder_fs.rs`). A token never goes stale, so no `staleBookmark` is ever
 * returned.
 *
 * A shell registers only the commands its app uses (re/task has no folder
 * sync, so no `folder_fs_is_same_directory`); calling one that is not
 * registered rejects like any other shell failure.
 */

import type { FolderFsPlugin, NativeFsEntry } from '../folder-fs';
import { invokeDesktop, invokeDesktopDialog } from './bridge';

/** Error payload of a rejected `folder_fs_*` command. */
interface ShellFolderError {
  code?: unknown;
  message?: unknown;
}

/**
 * Turn a shell rejection into the error the callers already understand.
 *
 * A linked folder that was moved or deleted becomes a `NotFoundError`
 * DOMException - the folder-sync runner maps exactly that to its targeted
 * "folder gone" state (the web File System Access API throws the same). Every
 * other failure stays a plain Error carrying the shell's `code`.
 */
export function toFolderError(rejection: unknown): Error {
  if (rejection instanceof Error) return rejection;
  const payload: ShellFolderError =
    typeof rejection === 'object' && rejection !== null ? rejection : {};
  const code = typeof payload.code === 'string' ? payload.code : 'UNKNOWN';
  const message = typeof payload.message === 'string' ? payload.message : 'Folder access failed';
  if (code === 'FOLDER_NOT_FOUND') return new DOMException(message, 'NotFoundError');
  return Object.assign(new Error(message), { code });
}

async function call<T>(
  command: string,
  args: Record<string, unknown>,
  invoke: typeof invokeDesktop = invokeDesktop
): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (rejection) {
    throw toFolderError(rejection);
  }
}

export function createDesktopFolderFs(): FolderFsPlugin {
  return {
    pickDirectory(options) {
      // The folder picker is a system dialog (see invokeDesktopDialog).
      return call<{ bookmark?: string; name?: string; cancelled?: boolean }>(
        'folder_fs_pick_directory',
        { write: options?.write === true },
        invokeDesktopDialog
      );
    },

    listFiles({ bookmark, extensions }) {
      return call<{ files: NativeFsEntry[] }>('folder_fs_list_files', { bookmark, extensions });
    },

    readFile({ bookmark, path }) {
      return call<{ content: string; mtime: number }>('folder_fs_read_file', { bookmark, path });
    },

    isSameDirectory({ a, b }) {
      return call<{ same: boolean }>('folder_fs_is_same_directory', { a, b });
    },

    describeDirectory({ bookmark }) {
      return call<{ path: string }>('folder_fs_describe_directory', { bookmark });
    },

    writeFile({ bookmark, path, content }) {
      return call<{ staleBookmark?: string }>('folder_fs_write_file', { bookmark, path, content });
    },

    deleteFile({ bookmark, path }) {
      return call<{ staleBookmark?: string }>('folder_fs_delete_file', { bookmark, path });
    },

    async releaseDirectory({ bookmark }) {
      await call<null>('folder_fs_release_directory', { bookmark });
    }
  };
}
