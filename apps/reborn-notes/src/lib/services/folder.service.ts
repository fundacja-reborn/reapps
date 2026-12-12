/**
 * Folder service for Reborn Notes.
 *
 * Wraps @reborn/storage folder operations with E2E encryption via CryptoManager.
 * Folder names are always encrypted with the user's master key - E2E must be unlocked before use.
 */
import {
  folderOperations,
  folderQueries,
  folderStore,
  noteOperations,
  noteQueries,
  noteStore,
  savedSearchStore
} from '@reborn/storage';
import type { FolderEncrypted, NoteStoredLocal } from '@reborn/types';
import type { FolderWithChildren } from '@reborn/types';
import { cryptoManager } from '@reborn/crypto';
import { get } from 'svelte/store';
import { authStore } from '$lib/stores/auth.store';
import {
  pushFolder,
  pushFolderUpdate,
  pushFolderDelete,
  pushNoteUpdate,
  pushNoteDelete,
  pushSavedSearchUpdate
} from './notes-sync.service';
import { noteIndex } from '$lib/services/note-index.svelte';
import { getSetting } from '$lib/utils/app-settings';
import { sortFoldersByCustomOrder, sortFoldersByName } from '$lib/utils/folder-helpers';
import { createUndecryptableRowCache, decodeTextField } from './undecryptable-rows';
import {
  decodeFolderMetadata,
  encodeFolderMetadata,
  isValidAppearancePatch,
  mergeFolderAppearance,
  readFolderAppearance,
  readFolderSyncMarker,
  withFolderSyncMarker
} from './folder-metadata';
import { decodeNoteMetadata, encodeNoteMetadata } from './note-metadata';
import { newArchivedAt, readArchivedAt, withArchivedAt } from './archive-marker';

// ── User identity ─────────────────────────────────────────────────

function getUserId(): string {
  const state = get(authStore);
  return state.userId!;
}

// ── Codec ─────────────────────────────────────────────────────────

async function encodeName(name: string): Promise<string> {
  if (!cryptoManager.isInitialized()) {
    throw new Error('[E2E] encodeName called without master key loaded');
  }
  return cryptoManager.encryptText(name);
}

// Session cache of rows that already failed to decrypt - see
// undecryptable-rows.ts for the shared pattern (guideline 63, #15).
const undecryptableRows = createUndecryptableRowCache();

// Separate cache for an undecryptable metadata bundle on a row whose NAME
// decrypts. Deliberately NOT the row-level `decrypt_failed` flag: appearance is
// cosmetic, the folder stays fully usable with the default look, and the
// repair path for a flagged folder (rename) would not rewrite the bundle - the
// flag would stick. Choosing a color/icon again rewrites the bundle (= repair).
// The cache only keeps a broken bundle from re-logging crypto errors on every
// store refresh. A folder with a broken bundle also reads as "not archived":
// the safe direction, it stays visible.
const undecryptableMetadata = createUndecryptableRowCache();

async function decodeBundleFields(
  enc: FolderEncrypted
): Promise<{ color?: string; icon?: string; archived_at?: string; folder_sync?: boolean }> {
  if (!enc.metadata_encrypted) return {};
  if (undecryptableMetadata.has(enc.id, enc.updated_at)) return {};
  const bundle = await decodeFolderMetadata(cryptoManager, enc.metadata_encrypted);
  if (bundle === null) {
    undecryptableMetadata.mark(enc.id, enc.updated_at);
    return {};
  }
  undecryptableMetadata.clear(enc.id);
  const archivedAt = readArchivedAt(bundle);
  return {
    ...readFolderAppearance(bundle),
    ...(archivedAt ? { archived_at: archivedAt } : {}),
    ...(readFolderSyncMarker(bundle) ? { folder_sync: true } : {})
  };
}

// The name is the folder's ONLY ciphertext: structure (parent_id), ordering and
// contents stay fully usable on an undecryptable row, and a rename re-encrypts
// the name under the current key (= repairs the row). The UI therefore keeps
// selection/expansion active and offers rename + delete.
function toUndecryptable(enc: FolderEncrypted): Omit<FolderWithChildren, 'children'> {
  return {
    id: enc.id,
    parent_id: enc.parent_id,
    name: '',
    order_index: enc.order_index,
    is_archived: enc.is_archived,
    created_at: enc.created_at,
    updated_at: enc.updated_at,
    decrypt_failed: true
  };
}

async function toDecrypted(enc: FolderEncrypted): Promise<Omit<FolderWithChildren, 'children'>> {
  if (undecryptableRows.has(enc.id, enc.updated_at)) return toUndecryptable(enc);
  const name = await decodeTextField(enc.name_encrypted, 'folder name');
  if (name === null) {
    undecryptableRows.mark(enc.id, enc.updated_at);
    return toUndecryptable(enc);
  }
  undecryptableRows.clear(enc.id);
  return {
    id: enc.id,
    parent_id: enc.parent_id,
    name,
    ...(await decodeBundleFields(enc)),
    order_index: enc.order_index,
    is_archived: enc.is_archived,
    created_at: enc.created_at,
    updated_at: enc.updated_at
  };
}

// ── Public API ───────────────────────────────────────────────────

// Sibling sort is applied here, after decryption - the storage layer can only
// order by `order_index` (ciphertext-friendly). Which comparator runs depends
// on the user's folderSortMode setting: 'alphabetical' (default) sorts by
// decrypted name; 'custom' renders the user-arranged order_index with a name
// tiebreak (see sortFoldersByCustomOrder in folder-helpers).
//
// This is the FULL tree: archived folders are included and carry their
// `archived_at` marker. The folder store splits it into the everyday tree and
// the archive scope (utils/archive-scope.ts).
export async function getFolderTree(): Promise<FolderWithChildren[]> {
  const all = await folderQueries.getFolderTree();
  const mode = (await getSetting('folderSortMode')) ?? 'alphabetical';
  const sortSiblings = mode === 'custom' ? sortFoldersByCustomOrder : sortFoldersByName;

  async function convertNode(
    node: FolderEncrypted & { children: (typeof node)[] }
  ): Promise<FolderWithChildren> {
    const decrypted = await toDecrypted(node);
    const children = await Promise.all(node.children.map(convertNode));
    return {
      ...decrypted,
      children: sortSiblings(children)
    };
  }

  const tree = await Promise.all(all.map(convertNode as never));
  return sortSiblings(tree as FolderWithChildren[]);
}

// `options.skipSync` defers the network push to the caller - used by batch
// importers (folder/vault import) that must order folder pushes BEFORE note
// pushes to avoid the server's `folder_id` FK check returning 404.
export async function createFolder(
  name: string,
  parentId?: string,
  options?: { skipSync?: boolean }
): Promise<string> {
  const data: Omit<FolderEncrypted, 'id' | 'order_index' | 'created_at' | 'updated_at'> = {
    user_id: getUserId(),
    name_encrypted: await encodeName(name.trim()),
    is_archived: false,
    sync_version: 0,
    sync_status: 'pending',
    ...(parentId ? { parent_id: parentId } : {})
  };
  const id = await folderOperations.createFolder(data);
  const created = await folderStore.get(id);
  if (created && !options?.skipSync)
    pushFolder({
      id: created.id,
      name_encrypted: created.name_encrypted,
      parent_id: created.parent_id,
      order_index: created.order_index,
      created_at: created.created_at
    });
  return id;
}

// `options.skipSync` defers the push to the caller, like createFolder above -
// callers that mutate several folders at once (e.g. folder-sync re-homing a
// destination path) batch one ordered pushPendingItems() so a child never
// PATCHes before its freshly-created parent lands (server 404).
export async function renameFolder(
  id: string,
  name: string,
  options?: { skipSync?: boolean }
): Promise<void> {
  const existing = await folderStore.get(id);
  if (!existing) throw new Error('Folder not found');
  const name_encrypted = await encodeName(name.trim());
  await folderStore.save({
    ...existing,
    name_encrypted,
    updated_at: new Date().toISOString(),
    sync_status: 'pending'
  });
  if (!options?.skipSync) pushFolderUpdate(id, { name_encrypted });
}

/**
 * Set or clear a folder's color and/or icon (keys from the closed sets in
 * `$lib/utils/appearance-colors` / `$lib/utils/folder-icons`). A field named
 * with `undefined` goes back to the default; a field not named is kept, as is
 * anything else in the bundle (fields from a newer app version).
 *
 * Zero Knowledge: the merged bundle is padded and encrypted client-side; the
 * server stores and syncs only the ciphertext.
 */
export async function setFolderAppearance(
  id: string,
  patch: { color?: string | undefined; icon?: string | undefined }
): Promise<void> {
  if (!isValidAppearancePatch(patch)) throw new Error('Unknown folder color or icon');
  if (!cryptoManager.isInitialized()) {
    throw new Error('[E2E] setFolderAppearance called without master key loaded');
  }
  const existing = await folderStore.get(id);
  if (!existing) throw new Error('Folder not found');
  // An undecryptable bundle is replaced (null -> {}): nothing in it can be
  // preserved, and the new choice repairs the row.
  const current = (await decodeFolderMetadata(cryptoManager, existing.metadata_encrypted)) ?? {};
  const metadata_encrypted = await encodeFolderMetadata(
    cryptoManager,
    mergeFolderAppearance(current, patch)
  );
  await folderStore.save({
    ...existing,
    metadata_encrypted,
    updated_at: new Date().toISOString(),
    sync_status: 'pending'
  });
  pushFolderUpdate(id, { metadata_encrypted });
}

/**
 * Archive a folder or take it out of the archive. Sets / removes the
 * `archived_at` marker inside the folder's encrypted metadata bundle. The
 * marker covers the whole subtree - subfolders and every note inside - and
 * nothing is moved or rewritten: one folder record changes, so archiving a
 * folder with hundreds of notes is a single sync push, and restoring puts
 * everything back in place.
 *
 * Zero Knowledge: the bundle keeps its padded length, so the server sees one
 * more folder metadata update (like a color change). The plain `is_archived`
 * column on folders is deliberately NOT used.
 *
 * Returns false when nothing changed (already in the requested state).
 */
export async function setFolderArchived(id: string, archived: boolean): Promise<boolean> {
  if (!cryptoManager.isInitialized()) {
    throw new Error('[E2E] setFolderArchived called without master key loaded');
  }
  const existing = await folderStore.get(id);
  if (!existing) throw new Error('Folder not found');
  const decoded = await decodeFolderMetadata(cryptoManager, existing.metadata_encrypted);
  if (decoded && (readArchivedAt(decoded) !== undefined) === archived) return false;
  // An undecryptable bundle holds nothing this device can read: there is no
  // marker to remove, and archiving replaces it (null -> {}), like a new
  // color choice does.
  if (!decoded && !archived) return false;
  const metadata_encrypted = await encodeFolderMetadata(
    cryptoManager,
    withArchivedAt(decoded ?? {}, archived ? newArchivedAt() : undefined)
  );
  await folderStore.save({
    ...existing,
    metadata_encrypted,
    updated_at: new Date().toISOString(),
    sync_status: 'pending'
  });
  pushFolderUpdate(id, { metadata_encrypted });
  return true;
}

/**
 * Set or remove the folder sync marker: a device mirrors a directory on its
 * disk into this folder (FolderSensitiveMetadata.folder_sync). Only the folder
 * sync service calls this - after a run on the linked device, and when that
 * device unlinks the directory. Other devices read the marker to tell the
 * user that notes in the folder are copies of files.
 *
 * Zero Knowledge: the bundle keeps its padded length (the marker is always
 * counted in the sizing), so the server sees one more folder metadata update,
 * like a color change, and cannot tell a synced folder from any other.
 *
 * Returns false when nothing changed (already in that state, or the bundle
 * cannot be read and there is nothing to remove).
 */
export async function setFolderSyncMarker(id: string, on: boolean): Promise<boolean> {
  if (!cryptoManager.isInitialized()) {
    throw new Error('[E2E] setFolderSyncMarker called without master key loaded');
  }
  const existing = await folderStore.get(id);
  if (!existing) return false;
  const decoded = await decodeFolderMetadata(cryptoManager, existing.metadata_encrypted);
  if (decoded && readFolderSyncMarker(decoded) === on) return false;
  // An undecryptable bundle (other key epoch) holds no marker this device can
  // remove; setting one replaces it (null -> {}), as a new color choice does.
  if (!decoded && !on) return false;
  const metadata_encrypted = await encodeFolderMetadata(
    cryptoManager,
    withFolderSyncMarker(decoded ?? {}, on)
  );
  await folderStore.save({
    ...existing,
    metadata_encrypted,
    updated_at: new Date().toISOString(),
    sync_status: 'pending'
  });
  pushFolderUpdate(id, { metadata_encrypted });
  return true;
}

/**
 * The note's metadata bundle with its own archive marker set to `at`, or null
 * when the note already has one or its bundle cannot be read (then nothing is
 * rewritten). Used when a folder that kept the note in the archive goes away.
 */
async function ownArchiveMarkerFor(note: NoteStoredLocal, at: string): Promise<string | null> {
  const decoded = await decodeNoteMetadata(cryptoManager, note.metadata_encrypted);
  if (!decoded || readArchivedAt(decoded) !== undefined) return null;
  return encodeNoteMetadata(cryptoManager, withArchivedAt(decoded, at));
}

export type DeleteFolderMode = 'detach' | 'cascade';

export interface FolderDeleteSummary {
  /** Number of subfolders that will be deleted (any depth, excludes the folder itself). */
  subfolderCount: number;
  /** Number of active (non-trashed) notes that live inside the folder or its descendants. */
  noteCount: number;
}

/**
 * Count what would be affected by deleting a folder, so the UI can render an
 * informed confirmation dialog (radio choice between detach and cascade).
 */
export async function getFolderDeleteSummary(id: string): Promise<FolderDeleteSummary> {
  const descendantIds = await folderOperations.getDescendantIds(id);
  const allIds = [id, ...descendantIds];
  let noteCount = 0;
  for (const fid of allIds) {
    const notes = await noteQueries.byFolder(fid);
    noteCount += notes.length;
  }
  return { subfolderCount: descendantIds.length, noteCount };
}

/** Progress of a long-running deleteFolder, reported once per processed item. */
export interface DeleteFolderProgress {
  /** 'notes' while notes are detached/trashed, 'folders' while folder records are deleted. */
  phase: 'notes' | 'folders';
  /** Items completed in the current phase. */
  current: number;
  /** Item count of the current phase (notes across the subtree, or folders incl. the root). */
  total: number;
}

export type DeleteFolderProgressCallback = (progress: DeleteFolderProgress) => void;

/**
 * Delete a folder, with control over what happens to the notes inside.
 *
 * - `detach` (default): notes (in this folder and any descendant) keep
 *   existing but get `folder_id = null`, ending up in "All Notes". Mirrors
 *   Prisma's `onDelete: SetNull`. Notes that were in the archive only because
 *   one of these folders (or a folder above) is archived get their own
 *   archive marker in the same write, so deleting the folder does not drop
 *   them back among the active notes - they stay in the archive, folderless.
 * - `cascade`: notes are soft-deleted (moved to Trash) following the same
 *   path as `deleteNote`. They remain restorable from the trash for the
 *   normal retention window.
 *
 * `onProgress` reports per-item progress (notes first, then folders) so the
 * UI can render a bar during large deletions - a subtree with hundreds of
 * notes means many seconds of sequential IndexedDB work. When omitted, the
 * up-front note count sweep is skipped entirely, so programmatic callers
 * (e.g. the periodic-folder dedup) pay no extra reads.
 */
export async function deleteFolder(
  id: string,
  mode: DeleteFolderMode = 'detach',
  onProgress?: DeleteFolderProgressCallback
): Promise<void> {
  const folderIds = [id, ...(await folderOperations.getDescendantIds(id))];

  // Count notes up front so the progress bar gets a stable total. The sweep
  // re-reads what the loop below reads again, but these are cheap IndexedDB
  // reads next to the per-note write+sync work that dominates the runtime.
  let noteTotal = 0;
  if (onProgress) {
    for (const fid of folderIds) {
      noteTotal += (await noteQueries.byFolder(fid)).length;
    }
    if (noteTotal > 0) onProgress({ phase: 'notes', current: 0, total: noteTotal });
  }
  let notesDone = 0;

  for (const fid of folderIds) {
    const notes = await noteQueries.byFolder(fid);
    for (const note of notes) {
      if (mode === 'cascade') {
        // Soft-delete: same path as deleteNote() - trash locally, push DELETE.
        // Also clear folder_id (like detach): the folder is being deleted, so the
        // server SetNulls the note anyway. Without this the trashed note keeps the
        // dead FK, and the trashed-note retry sweep PATCHes it with a folder the
        // server no longer has -> 404 "Folder not found" -> recovered by the note
        // unpark, but a whole bulk-cascade would log that storm needlessly.
        await noteOperations.moveToTrash(note.id);
        const trashed = await noteStore.get(note.id);
        const wasSynced = note.sync_status !== 'pending';
        if (trashed) {
          await noteStore.save({
            ...trashed,
            folder_id: undefined,
            sync_status: wasSynced ? 'pending' : 'synced'
          });
        }
        noteIndex.patch(note.id, {
          isTrashed: true,
          folderId: undefined,
          updatedAt: new Date().toISOString()
        });
        if (wasSynced) pushNoteDelete(note.id);
      } else {
        // Detach: clear folder_id locally + on the server. A note archived
        // through this folder keeps its place in the archive via its own marker.
        const archivedVia = noteIndex.archivedFolder(fid);
        await noteOperations.moveToFolder(note.id, null);
        const current = await noteStore.get(note.id);
        const ownMarker =
          current && archivedVia && !current.is_ephemeral
            ? await ownArchiveMarkerFor(current, archivedVia.at)
            : null;
        if (current) {
          await noteStore.save({
            ...current,
            ...(ownMarker ? { metadata_encrypted: ownMarker } : {}),
            sync_status: 'pending'
          });
        }
        noteIndex.patch(note.id, {
          folderId: undefined,
          ...(ownMarker && archivedVia ? { archivedAt: archivedVia.at } : {})
        });
        // A pristine ephemeral note has no server row (deleting its folder is not
        // a deliberate action on the note, so it is not promoted) - skip the push
        // to avoid a 404; it stays ephemeral and is cleaned up. #349
        if (!current?.is_ephemeral) {
          pushNoteUpdate(note.id, {
            folder_id: null,
            ...(ownMarker ? { metadata_encrypted: ownMarker } : {})
          });
        }
      }
      notesDone += 1;
      // Clamped: a note that appeared between the count sweep and this loop
      // must not push `current` past `total` - the progress bar and the
      // "{current} of {total}" copy both assume current <= total.
      if (onProgress && noteTotal > 0) {
        onProgress({ phase: 'notes', current: Math.min(notesDone, noteTotal), total: noteTotal });
      }
    }
  }

  // Unpark saved searches from the deleted folder (and its descendants).
  // A saved search is semantically independent of where it is parked, so it
  // survives the folder and falls back to the search-panel list. Mirrors the
  // server's `onDelete: SetNull` - but done explicitly here so sync_version
  // bumps and other devices converge without the 404-unpark fallback.
  let unparkedAny = false;
  for (const fid of folderIds) {
    const parked = await savedSearchStore.query('folder_id', fid);
    for (const search of parked) {
      const { folder_id: _gone, ...rest } = search;
      await savedSearchStore.save({
        ...rest,
        updated_at: new Date().toISOString(),
        sync_status: 'pending'
      });
      pushSavedSearchUpdate(search.id, { folder_id: null });
      unparkedAny = true;
    }
  }
  if (unparkedAny) {
    // Dynamic import keeps the service free of a static service→store cycle.
    const { savedSearchesStore } = await import('$lib/stores/saved-searches.store');
    await savedSearchesStore.refresh();
  }

  // Then delete folders bottom-up (descendants first, root last).
  onProgress?.({ phase: 'folders', current: 0, total: folderIds.length });
  let foldersDone = 0;
  for (const fid of folderIds.slice(1).reverse()) {
    await folderOperations.deleteFolder(fid);
    pushFolderDelete(fid);
    foldersDone += 1;
    onProgress?.({ phase: 'folders', current: foldersDone, total: folderIds.length });
  }
  await folderOperations.deleteFolder(id);
  pushFolderDelete(id);
  onProgress?.({ phase: 'folders', current: folderIds.length, total: folderIds.length });
}

// `options.skipSync` defers the push to the caller (see renameFolder above).
// The storage layer marks the row `pending` atomically with the move itself,
// so there is no window where a sync pull could revert the fresh parent_id.
export async function moveFolderToParent(
  id: string,
  newParentId: string | null,
  options?: { skipSync?: boolean }
): Promise<void> {
  await folderOperations.moveFolder(id, newParentId);
  if (!options?.skipSync) pushFolderUpdate(id, { parent_id: newParentId });
}

// The storage layer writes order_index + `pending` in one batch (no window
// for a pull to revert a not-yet-pending row) and skips ids deleted or
// reparented remotely mid-gesture - push only what was actually written,
// so the server never gets a 404 PATCH or an index for a foreign group.
export async function reorderSiblings(
  parentId: string | null,
  orderedIds: string[]
): Promise<void> {
  const reordered = await folderOperations.reorderFolders(parentId, orderedIds);
  const written = new Set(reordered);
  orderedIds.forEach((folderId, index) => {
    if (written.has(folderId)) pushFolderUpdate(folderId, { order_index: index });
  });
}
