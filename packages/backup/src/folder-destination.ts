/**
 * A {@link BackupDestination} backed by the shell's folder access (FolderFs):
 * it writes encrypted backups into the directory the user picked (outside the
 * app sandbox), reads them back for the self-test, and lists / removes them
 * for rotation. Native-only - web has no persistent unattended write target.
 *
 * This package stays platform-free: the app hands in its folder access as
 * {@link BackupFolderAccess}, the part of the FolderFs contract
 * (`FolderFsPlugin` in `@reborn/platform`) the backup uses. The backup folder
 * must be picked with a WRITE grant (`pickDirectory({ write: true })`).
 */

import {
  isBackupFilename,
  parseBackupTimestamp,
  type BackupFile,
  type RebornApp
} from './auto-backup';
import type { BackupDestination } from './auto-backup-runner';

/** What the automated backup needs from a shell's folder access. */
export interface BackupFolderAccess {
  /** The system folder picker (a user gesture); `write: true` for the backup folder. */
  pickDirectory(options: {
    write: boolean;
  }): Promise<{ bookmark?: string; name?: string; cancelled?: boolean }>;
  listFiles(options: {
    bookmark: string;
    extensions?: string[];
  }): Promise<{ files: Array<{ path: string; mtime: number }> }>;
  readFile(options: { bookmark: string; path: string }): Promise<{ content: string }>;
  writeFile(options: { bookmark: string; path: string; content: string }): Promise<unknown>;
  deleteFile(options: { bookmark: string; path: string }): Promise<unknown>;
  /** Give the OS-level grant of a forgotten folder back (Android SAF). */
  releaseDirectory(options: { bookmark: string; write?: boolean }): Promise<void>;
}

/**
 * Folder access that loads the app's bridge module on first use, so the web
 * bundle never pulls it (the module throws on web by construction).
 *
 * The bridge object is taken out of the loaded module inside each call and
 * never returned from an async function: a Capacitor plugin is a Proxy that
 * answers EVERY property, `then` included, so a promise resolved with it
 * calls `plugin.then(...)` - a native call that never settles - and the await
 * hangs forever, silently.
 */
export function lazyFolderAccess(
  load: () => Promise<{ getFolderFs(): BackupFolderAccess }>
): BackupFolderAccess {
  return {
    pickDirectory: async (options) => (await load()).getFolderFs().pickDirectory(options),
    listFiles: async (options) => (await load()).getFolderFs().listFiles(options),
    readFile: async (options) => (await load()).getFolderFs().readFile(options),
    writeFile: async (options) => (await load()).getFolderFs().writeFile(options),
    deleteFile: async (options) => (await load()).getFolderFs().deleteFile(options),
    releaseDirectory: async (options) => (await load()).getFolderFs().releaseDirectory(options)
  };
}

/**
 * Build the folder destination for a given bookmark. A missing bookmark
 * (folder not yet picked) yields a destination that reports "not configured",
 * so the scheduler skips cleanly rather than throwing.
 */
export function createFolderDestination(
  app: RebornApp,
  folder: BackupFolderAccess,
  bookmark: string | undefined
): BackupDestination {
  return {
    async isConfigured(): Promise<boolean> {
      return typeof bookmark === 'string' && bookmark.length > 0;
    },

    async write(filename: string, blob: Blob): Promise<void> {
      await folder.writeFile({
        bookmark: bookmark as string,
        path: filename,
        content: await blob.text()
      });
    },

    async read(filename: string): Promise<string> {
      const { content } = await folder.readFile({ bookmark: bookmark as string, path: filename });
      return content;
    },

    async list(): Promise<BackupFile[]> {
      const { files } = await folder.listFiles({
        bookmark: bookmark as string,
        extensions: ['json']
      });
      const out: BackupFile[] = [];
      for (const f of files) {
        // FolderFs paths are rooted at the directory leaf; our backups are flat,
        // so the basename is the filename we wrote.
        const name = f.path.split('/').pop() ?? f.path;
        if (!isBackupFilename(app, name)) continue;
        // Prefer the timestamp encoded in the name; fall back to file mtime.
        const at =
          parseBackupTimestamp(app, name) ?? (f.mtime ? new Date(f.mtime).toISOString() : '');
        out.push({ name, at });
      }
      return out;
    },

    async remove(filename: string): Promise<void> {
      await folder.deleteFile({ bookmark: bookmark as string, path: filename });
    }
  };
}
