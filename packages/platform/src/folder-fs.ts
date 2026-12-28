/**
 * The FolderFs contract: persistent access to a directory the user picked
 * OUTSIDE the app sandbox - the capability WKWebView and the Android WebView
 * lack (no File System Access API). It is the native counterpart of the web
 * `FileSystemDirectoryHandle`: an opaque, persistable reference (a base64
 * security-scoped bookmark on iOS, a SAF tree-Uri string on Android, a random
 * token in the desktop shell) plus recursive enumeration, lazy reads and, for
 * a folder picked with `write: true`, writes and deletes.
 *
 * Two features sit on it: the one-way folder sync of re/notes (disk -> app,
 * read only) and the automated encrypted backup of both apps (writes and
 * rotates files in one folder).
 *
 * Implementations, one per shell, behind the same interface:
 * - phones: the app-local `FolderFs` Capacitor plugin of each app
 *   (`ios/App/App/FolderFsPlugin.swift`, `android/.../FolderFsPlugin.java`),
 *   reached through `createCapacitorFolderFs` in `@reborn/platform/native`;
 * - desktop: the shell's `folder_fs_*` commands (`packages/desktop-shell`),
 *   reached through `createDesktopFolderFs` in `@reborn/platform/desktop`.
 *
 * Each app picks one in its `$lib/utils/native-folder-fs.ts` wrapper.
 */

/** One file found by a native directory walk (metadata only; bytes read lazily). */
export interface NativeFsEntry {
  /** `<leaf>/<sub>/<file>.md`, rooted at the directory leaf name (web walk shape). */
  path: string;
  /** Last-modified, ms epoch. 0 = unknown (treated as "always changed"). */
  mtime: number;
  /** File size in bytes. */
  size: number;
  /**
   * Opaque platform handle to the file, threaded back into `readFile` so the
   * lazy read is O(1). Android: the SAF documentId (SAF Uris are NOT
   * path-addressable, so a documentId is the only cheap way back to the file).
   * iOS omits it - its URLs are path-addressable, so `readFile` resolves from
   * `path` alone.
   */
  id?: string;
}

/** Method surface of FolderFs (see FolderFsPlugin.swift for the reference implementation). */
export interface FolderFsPlugin {
  /**
   * Present the system folder picker (user gesture). Resolves a base64 bookmark.
   *
   * `write: true` persists a READ|WRITE grant - for the automated-backup folder,
   * which the engine writes and rotates files in. Omitted/false persists READ only
   * (the read-only folder sync). On Android this maps to the SAF persisted-permission
   * modes (least privilege: sync folders never gain write); on iOS the document-picker
   * folder grant is read-write by nature, so the flag is a no-op there.
   */
  pickDirectory(options?: {
    write?: boolean;
  }): Promise<{ bookmark?: string; name?: string; cancelled?: boolean }>;
  /**
   * Recursively list files matching `extensions` (default `['md']`). Returns a
   * refreshed `staleBookmark` when the OS reported the stored bookmark stale -
   * persist it over the old one.
   */
  listFiles(options: {
    bookmark: string;
    extensions?: string[];
  }): Promise<{ files: NativeFsEntry[]; staleBookmark?: string }>;
  /**
   * Read one file's UTF-8 content (iOS downloads iCloud placeholders first).
   * `id` is the optional opaque handle from `listFiles` (Android SAF documentId);
   * iOS ignores it and resolves the file from `path`.
   */
  readFile(options: {
    bookmark: string;
    path: string;
    id?: string;
  }): Promise<{ content: string; mtime: number }>;
  /** Same on-disk directory? (dedup at link time). */
  isSameDirectory(options: { a: string; b: string }): Promise<{ same: boolean }>;
  /**
   * Write (create or overwrite) one UTF-8 file at `path` relative to the
   * bookmarked directory root. The automated backup engine uses this to drop an
   * encrypted backup envelope into the user-chosen folder. Requires a folder
   * picked with `{ write: true }`. Returns a refreshed `staleBookmark` on the
   * same terms as {@link listFiles}.
   */
  writeFile(options: {
    bookmark: string;
    path: string;
    content: string;
  }): Promise<{ staleBookmark?: string }>;
  /**
   * Delete one file at `path` relative to the bookmarked directory root, used by
   * backup rotation. `path` is the file's display name at the folder root (our
   * backups are flat); the Android side resolves it to a SAF documentId. Deleting
   * an already-absent file is a no-op (rotation is idempotent). Requires a folder
   * picked with `{ write: true }`.
   */
  deleteFile(options: { bookmark: string; path: string }): Promise<{ staleBookmark?: string }>;
  /**
   * Relinquish the OS-level persisted grant behind a bookmark that the app is
   * about to forget - the mirror of {@link pickDirectory}. `write` must echo the
   * mode the folder was picked with so the released modes match the persisted
   * ones. Android releases the SAF grant (which otherwise dangles in the OS until
   * uninstall); iOS resolves as a no-op - a plain security-scoped bookmark holds
   * no OS-level grant, deleting the bookmark string is the release. Releasing an
   * unknown grant is a no-op, so the call is safe to repeat.
   */
  releaseDirectory(options: { bookmark: string; write?: boolean }): Promise<void>;
  /**
   * Where the linked folder is now, for display ("~/Documents/Notes",
   * "iCloud Drive/Projects", "Documents/Backups" on Android).
   *
   * - Desktop shell: always a path, and it follows a folder renamed or moved
   *   since it was picked.
   * - Android: a path for a folder in the device's own storage or on a memory
   *   card; no `path` for a folder of another provider (a cloud drive), whose
   *   ids say nothing about a place. Rejects (`FOLDER_NOT_FOUND`) for a folder
   *   deleted or moved since it was picked.
   * - iOS: the plugin has no such method (the system gives the app no path a
   *   person would recognize). The plugin proxy answers any method name, so
   *   ask `capacitorFolderFsDescribesDirectories()` before calling it in a
   *   phone shell.
   */
  describeDirectory?(options: { bookmark: string }): Promise<{ path?: string }>;
}
