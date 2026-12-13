/**
 * Note service for Reborn Notes.
 *
 * Wraps @reborn/storage note operations with E2E encryption via CryptoManager.
 * Notes are always encrypted with the user's master key - E2E must be unlocked before use.
 */
import {
  noteStore,
  noteQueries,
  noteOperations,
  noteTagStore,
  noteTagQueries,
  noteHistoryStore,
  noteHistoryQueries,
  noteHistoryOperations
} from '@reborn/storage';
import { MAX_NOTE_VERSIONS, type NoteStoredLocal, type NoteMetaLocal, type NoteDecrypted, type NoteHistoryEntry, type NoteHistoryDecrypted, type NoteSensitiveMetadata, type PeriodicNoteMetadata } from '@reborn/types';
import { cryptoManager } from '@reborn/crypto';
import { createLogger } from '@reborn/utils';
import { get } from 'svelte/store';
import { authStore } from '$lib/stores/auth.store';
import { checkOnline } from '$lib/stores/connectivity.store';
import { noteIndex } from '$lib/services/note-index.svelte';
import { noteLinkGraph } from '$lib/services/note-link-graph.svelte';
import { noteNavHistory } from '$lib/services/note-nav-history.svelte';
import {
  pushNote,
  pushNoteUpdate,
  pushNoteMutation,
  pushNoteDelete,
  pushNoteRestore,
  pushNoteVersion,
  pullNoteVersionsForNote,
  historyDeletesNeedServer,
  deleteNoteVersionOnServer,
  clearNoteVersionsOnServer,
  clearAllVersionsOnServer
} from './notes-sync.service';
import { createUndecryptableRowCache, decodeTextField } from './undecryptable-rows';
import {
  decodeNoteMetadata,
  encodeNoteMetadata,
  isValidNoteColor,
  readNoteColor,
  withNoteColor
} from './note-metadata';
import { newArchivedAt, readArchivedAt, withArchivedAt } from './archive-marker';

const logger = createLogger('Note-Service');

export type SortBy = 'updated_at' | 'created_at' | 'title';

// ── User identity ─────────────────────────────────────────────────

function getUserId(): string {
  const state = get(authStore);
  return state.userId!;
}

// ── Codec ─────────────────────────────────────────────────────────

async function encodeText(text: string): Promise<string> {
  if (!cryptoManager.isInitialized()) {
    throw new Error('[E2E] encodeText called without master key loaded');
  }
  return cryptoManager.encryptText(text);
}

/** A stored title + content pair: a note row or one of its versions. */
type StoredText = Pick<NoteHistoryEntry, 'title_encrypted' | 'content_encrypted'>;

/**
 * Decrypt a stored title + content pair. `null` when either field cannot be
 * decrypted: such a pair never counts as the same text as another one (both
 * would read as empty).
 */
async function decodeStoredText(
  entry: StoredText
): Promise<{ title: string; content: string } | null> {
  const title = await decodeTextField(entry.title_encrypted, 'note title');
  const content = await decodeTextField(entry.content_encrypted, 'note content');
  if (title === null || content === null) return null;
  return { title, content };
}

/**
 * Do two stored pairs hold the same title and text? Ciphertext alone cannot
 * say: AES-GCM with a fresh IV turns the same text into new ciphertext on
 * every save, so equal ciphertext proves equal text, but different ciphertext
 * proves nothing.
 */
async function storesSameText(a: StoredText, b: StoredText): Promise<boolean> {
  if (a.title_encrypted === b.title_encrypted && a.content_encrypted === b.content_encrypted) {
    return true;
  }
  const [left, right] = await Promise.all([decodeStoredText(a), decodeStoredText(b)]);
  return (
    left !== null && right !== null && left.title === right.title && left.content === right.content
  );
}

// Session cache of rows that already failed to decrypt - see
// undecryptable-rows.ts for the shared pattern (guideline 63, #15). Shared by
// BOTH decode paths (full toDecrypted and the title-only NoteIndex path), so a
// row marked by either one is served from the cache by the other.
const undecryptableRows = createUndecryptableRowCache();

// A note's ciphertext IS its value - unlike folders/tags there is no
// rename-repair, so the UI renders the placeholder inert (opening the editor
// and saving would overwrite the ciphertext with an empty body) and only
// offers deletion.
function toUndecryptable(enc: NoteStoredLocal): NoteDecrypted {
  return {
    id: enc.id,
    folder_id: enc.folder_id,
    title: '',
    content: '',
    is_pinned: enc.is_pinned,
    is_starred: enc.is_starred,
    is_trashed: enc.is_archived,
    created_at: enc.created_at,
    updated_at: enc.updated_at,
    decrypt_failed: true
  };
}

async function toDecrypted(enc: NoteStoredLocal): Promise<NoteDecrypted> {
  if (undecryptableRows.has(enc.id, enc.updated_at)) return toUndecryptable(enc);
  const title = await decodeTextField(enc.title_encrypted, 'note title');
  const content = await decodeTextField(enc.content_encrypted, 'note content');
  if (title === null || content === null) {
    undecryptableRows.mark(enc.id, enc.updated_at);
    return toUndecryptable(enc);
  }
  undecryptableRows.clear(enc.id);
  return {
    id: enc.id,
    folder_id: enc.folder_id,
    title,
    content,
    // Shadow indexes (available directly on NoteStoredLocal)
    is_pinned: enc.is_pinned,
    is_starred: enc.is_starred,
    is_trashed: enc.is_archived,
    created_at: enc.created_at,
    updated_at: enc.updated_at
  };
}

/** Decrypt only the title - used by NoteIndex cache. Accepts the metadata-only
 *  projection (`NoteMetaLocal`), so index builds never read content blobs;
 *  full `NoteStoredLocal` records are assignable and work too. */
export async function decryptTitleOnly(enc: NoteMetaLocal): Promise<{
  id: string;
  title: string;
  folderId: string | undefined;
  isPinned: boolean;
  isStarred: boolean;
  isTrashed: boolean;
  createdAt: string;
  updatedAt: string;
  decryptFailed: boolean;
  color: string | undefined;
  archivedAt: string | undefined;
}> {
  // Cache-hit also covers content-only corruption found by toDecrypted: the
  // index entry then flags the row even though its title alone would decode.
  // The reverse gap (content corrupt, title fine, index built first) closes
  // the moment the full decode runs. Deliberately no clear() on success -
  // a title-only decode cannot prove the content is healthy.
  let title: string | null = '';
  let decryptFailed = true;
  let color: string | undefined;
  let archivedAt: string | undefined;
  if (!undecryptableRows.has(enc.id, enc.updated_at)) {
    // The color mark and the archive marker live only in the encrypted
    // metadata bundle; they are decoded here, next to the title, and held in
    // the RAM index - never stored in plaintext locally (the Encryption Guard
    // treats `color` and `archived_at` as sensitive fields). An undecryptable
    // bundle just means no mark and "not archived" (the note stays visible).
    const [decodedTitle, meta] = await Promise.all([
      decodeTextField(enc.title_encrypted, 'note title'),
      enc.metadata_encrypted
        ? decodeNoteMetadata(cryptoManager, enc.metadata_encrypted)
        : Promise.resolve(null)
    ]);
    title = decodedTitle;
    if (title === null) undecryptableRows.mark(enc.id, enc.updated_at);
    else {
      decryptFailed = false;
      color = readNoteColor(meta);
      archivedAt = readArchivedAt(meta);
    }
  }
  return {
    id: enc.id,
    title: title ?? '',
    folderId: enc.folder_id,
    // Shadow indexes (available directly on NoteStoredLocal)
    isPinned: enc.is_pinned ?? false,
    isStarred: enc.is_starred ?? false,
    isTrashed: enc.is_archived ?? false,
    createdAt: enc.created_at,
    updatedAt: enc.updated_at,
    decryptFailed,
    color,
    archivedAt
  };
}

export function sortNotes(notes: NoteDecrypted[], sortBy: SortBy = 'updated_at'): NoteDecrypted[] {
  const sorted = [...notes].sort((a, b) => {
    if (sortBy === 'title') {
      return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    }
    const aTime = new Date(sortBy === 'created_at' ? a.created_at : a.updated_at).getTime();
    const bTime = new Date(sortBy === 'created_at' ? b.created_at : b.updated_at).getTime();
    return bTime - aTime;
  });
  // Pinned notes always first
  return [...sorted.filter((n) => n.is_pinned), ...sorted.filter((n) => !n.is_pinned)];
}

function sortByUpdated(notes: NoteDecrypted[]): NoteDecrypted[] {
  return sortNotes(notes, 'updated_at');
}

/** Filter notes by search query (title + content substring match). */
export function filterNotes(notes: NoteDecrypted[], query: string): NoteDecrypted[] {
  if (!query.trim()) return notes;
  const q = query.toLowerCase();
  return notes.filter(
    (n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q)
  );
}

/** Filter notes by title only (default search - fast, no content scan). */
export function filterNotesByTitle(notes: NoteDecrypted[], query: string): NoteDecrypted[] {
  if (!query.trim()) return notes;
  const q = query.toLowerCase();
  return notes.filter((n) => n.title.toLowerCase().includes(q));
}

/** Attach tag IDs to notes in bulk (avoids N+1 queries). */
async function attachTagIds(notes: NoteDecrypted[]): Promise<NoteDecrypted[]> {
  if (notes.length === 0) return notes;
  const allRelations = await noteTagStore.getAll();
  const tagMap = new Map<string, string[]>();
  for (const rel of allRelations) {
    const arr = tagMap.get(rel.note_id) ?? [];
    arr.push(rel.tag_id);
    tagMap.set(rel.note_id, arr);
  }
  return notes.map((note) => ({ ...note, tags: tagMap.get(note.id) ?? [] }));
}

// ── Public API ───────────────────────────────────────────────────

/** All active (non-trashed) notes, sorted by last updated. */
export async function getAllNotes(): Promise<NoteDecrypted[]> {
  const notes = await noteQueries.getActive();
  const decrypted = await Promise.all(notes.map(toDecrypted));
  return attachTagIds(sortByUpdated(decrypted));
}

/**
 * Notes in a specific folder (null = root/unorganized notes, undefined = all notes).
 */
export async function getNotesByFolder(
  folderId: string | null | undefined
): Promise<NoteDecrypted[]> {
  let notes: NoteStoredLocal[];
  if (folderId === undefined) {
    notes = await noteQueries.getActive();
  } else {
    notes = await noteQueries.byFolder(folderId);
  }
  const decrypted = await Promise.all(notes.map(toDecrypted));
  return attachTagIds(sortByUpdated(decrypted));
}

/**
 * Active notes belonging to any of the given folders (subtree search).
 * Empty array → empty result.
 */
export async function getNotesByFolders(folderIds: string[]): Promise<NoteDecrypted[]> {
  if (folderIds.length === 0) return [];
  const notes = await noteQueries.byFolders(folderIds);
  const decrypted = await Promise.all(notes.map(toDecrypted));
  return attachTagIds(sortByUpdated(decrypted));
}

/** Notes that have a specific tag, sorted by last updated. */
export async function getNotesByTag(tagId: string): Promise<NoteDecrypted[]> {
  const noteIds = await noteTagQueries.getNotesForTag(tagId);
  const noteEncryptedList = await Promise.all(noteIds.map((id) => noteStore.get(id)));
  const active = noteEncryptedList.filter((n): n is NoteStoredLocal => n != null && !n.is_archived);
  const decrypted = await Promise.all(active.map(toDecrypted));
  return attachTagIds(sortByUpdated(decrypted));
}

/** Get a single note by ID. */
export async function getNote(id: string): Promise<NoteDecrypted | null> {
  const enc = await noteStore.get(id);
  if (!enc || enc.is_archived) return null;
  return toDecrypted(enc);
}

/**
 * Whether a note can be reopened: it is stored on this device, not in the Trash
 * and not a pristine ephemeral New Note (#349 - the boot sweep in hooks.client
 * deletes those, possibly right after this check). Reads the stored row only (no
 * decryption), straight from IndexedDB rather than the note index, which is
 * still rebuilding right after an unlock. Used to reopen the last open note.
 */
export async function isNoteOpenable(id: string): Promise<boolean> {
  const enc = await noteStore.get(id);
  return enc != null && !enc.is_archived && !enc.is_ephemeral;
}

/** Get a single note by ID, including notes in the trash. */
export async function getNoteIncludingTrashed(id: string): Promise<NoteDecrypted | null> {
  const enc = await noteStore.get(id);
  if (!enc) return null;
  return toDecrypted(enc);
}

/**
 * Create a new note. Returns the new note ID.
 *
 * `options.createdAt` / `options.updatedAt` let importers preserve original
 * timestamps from a source file (e.g. Obsidian `created:` / `modified:`
 * frontmatter). Both default to `now` when omitted, preserving legacy
 * behavior for existing callsites.
 */
export async function createNote(
  title: string,
  content = '',
  folderId?: string,
  options?: {
    createdAt?: string;
    updatedAt?: string;
    skipSync?: boolean;
    /**
     * Pre-assign the note id instead of minting a fresh one. The folder
     * importer resolves every file's target id up-front (so inter-note links
     * can be rewritten before the content is written), then creates each note
     * with the id it pre-assigned. Must be a UUID. Defaults to a fresh
     * `crypto.randomUUID()`.
     */
    id?: string;
    /**
     * Tag this note as belonging to a Periodic Notes series (Daily/Weekly/Monthly).
     * Stored inside `metadata_encrypted` so the server never sees the kind/anchor
     * - this is how the Periodic feature matches existing notes for a given period
     * regardless of locale-dependent title formatting.
     */
    periodic?: PeriodicNoteMetadata;
    /**
     * Create a pristine "ephemeral" new note (#349): saved locally with a real
     * id (so the editor can open it) but its push is deferred until the user's
     * first deliberate action. Implies `skipSync` - the row is flagged
     * `is_ephemeral` so the sync sweep skips it and the server never sees it
     * until promoted. Used only by the New Note button.
     */
    ephemeral?: boolean;
  }
): Promise<string> {
  const now = new Date().toISOString();
  const createdAt = options?.createdAt ?? now;
  const updatedAt = options?.updatedAt ?? now;
  const id = options?.id ?? crypto.randomUUID();
  const ephemeral = options?.ephemeral === true;
  const metadata: NoteSensitiveMetadata = {
    is_pinned: false,
    is_starred: false,
    tags: []
  };
  if (options?.periodic) metadata.periodic = options.periodic;
  const metadataEncrypted = await encodeNoteMetadata(cryptoManager, metadata);
  const note: NoteStoredLocal = {
    id,
    user_id: getUserId(),
    folder_id: folderId,
    title_encrypted: await encodeText(title.trim() || 'Untitled'),
    content_encrypted: await encodeText(content),
    metadata_encrypted: metadataEncrypted,
    is_archived: false,
    // Shadow indexes (local-only)
    is_pinned: false,
    is_starred: false,
    sync_version: 0,
    sync_status: 'pending',
    created_at: createdAt,
    updated_at: updatedAt,
    // Local-only: defer the push for a pristine new note until first action (#349).
    ...(ephemeral ? { is_ephemeral: true } : {})
  };
  await noteStore.save(note);
  // An ephemeral note is never pushed at create time - the deferred push fires
  // on the first deliberate action (see pushNoteMutation), not here.
  if (!options?.skipSync && !ephemeral) {
    pushNote(note);
  }
  noteIndex.update(id, {
    title: title.trim() || 'Untitled',
    folderId: folderId,
    isPinned: false,
    isStarred: false,
    isTrashed: false,
    createdAt,
    updatedAt,
    tagIds: []
  });
  noteLinkGraph.onNoteSaved(id, content);
  return id;
}

/**
 * Update note title and/or content. Does NOT create version history - use saveVersionSnapshot().
 *
 * `options.updatedAt` lets importers preserve the source file's modified
 * timestamp (e.g. Obsidian frontmatter) when overwriting an existing note.
 * `options.skipSync` defers the network push to the caller - used by batch
 * importers that bulk-push at the end to avoid per-file race conditions.
 */
export async function updateNote(
  id: string,
  title: string,
  content: string,
  options?: { updatedAt?: string; skipSync?: boolean }
): Promise<void> {
  const existing = await noteStore.get(id);
  if (!existing) throw new Error('Note not found');
  // The same title and text as stored: nothing to save. An edit that was
  // undone before the save (typed, then deleted) used to re-encrypt the same
  // text, move the note to the top of the list, push it, and - as the fresh IV
  // makes new ciphertext - leave a version with no changes in its history.
  const stored = await decodeStoredText(existing);
  if (stored && stored.title === title && stored.content === content) return;
  // First edit promotes a pristine ephemeral note: clear the flag so the push
  // goes out as a POST (create), not a PATCH that would 404 (#349).
  const wasEphemeral = existing.is_ephemeral === true;
  const updatedAt = options?.updatedAt ?? new Date().toISOString();
  const updated: NoteStoredLocal = {
    ...existing,
    title_encrypted: await encodeText(title),
    content_encrypted: await encodeText(content),
    updated_at: updatedAt,
    sync_status: 'pending',
    ...(wasEphemeral ? { is_ephemeral: false } : {})
  };
  await noteStore.save(updated);
  if (!options?.skipSync) {
    pushNoteMutation(updated, wasEphemeral, {
      title_encrypted: updated.title_encrypted,
      content_encrypted: updated.content_encrypted
    });
  }
  noteIndex.patch(id, {
    title,
    updatedAt
  });
  noteLinkGraph.onNoteSaved(id, content);
}

/** Rename note title only. */
export async function renameNote(id: string, title: string): Promise<void> {
  const existing = await noteStore.get(id);
  if (!existing) throw new Error('Note not found');
  const wasEphemeral = existing.is_ephemeral === true;
  const now = new Date().toISOString();
  const title_encrypted = await encodeText(title.trim() || 'Untitled');
  const updated: NoteStoredLocal = {
    ...existing,
    title_encrypted,
    updated_at: now,
    sync_status: 'pending',
    ...(wasEphemeral ? { is_ephemeral: false } : {})
  };
  await noteStore.save(updated);
  pushNoteMutation(updated, wasEphemeral, { title_encrypted });
  noteIndex.patch(id, {
    title: title.trim() || 'Untitled',
    updatedAt: now
  });
}

/** Soft-delete a note (move it to the trash). */
export async function deleteNote(id: string): Promise<void> {
  const existing = await noteStore.get(id);
  // A pristine ephemeral note never reached the server and holds nothing the
  // user touched - hard-delete it with zero server contact instead of moving it
  // to Trash, so it leaves no trace anywhere. #349
  if (existing?.is_ephemeral) {
    await discardEphemeralNote(id);
    return;
  }
  await noteOperations.moveToTrash(id);

  // Update cache: mark as trashed
  noteIndex.patch(id, {
    isTrashed: true,
    updatedAt: new Date().toISOString()
  });

  // Note never reached the server - skip the DELETE and mark synced locally.
  // Gate on sync_version === 0 (the authoritative "on the server yet?" signal
  // used across the sync layer), NOT sync_status: a note that IS on the server
  // but currently 'pending' (an unpushed edit) must still be soft-DELETE'd,
  // otherwise the server keeps it active and the next pull's trash-state reconcile
  // (rule 11.e) restores it straight back out of trash. See guideline 36.
  if (!existing || (existing.sync_version ?? 0) === 0) {
    const trashed = await noteStore.get(id);
    if (trashed) await noteStore.save({ ...trashed, sync_status: 'synced' });
    return;
  }

  // Mark pending so pushPendingItems can retry if the push fails.
  const trashed = await noteStore.get(id);
  if (trashed) await noteStore.save({ ...trashed, sync_status: 'pending' });

  // If the note carried an unpushed edit (it was 'pending' before this delete),
  // PATCH the latest content BEFORE the soft-delete: DELETE sends no ciphertext,
  // so without this the trashed server copy keeps its pre-edit content and the
  // next pull adopts that, silently dropping the edit. serializePerEntity keeps
  // the DELETE ordered after the PATCH (rule 11.a / 11.g pattern). See guideline 36.
  if (existing.sync_status === 'pending') {
    pushNoteUpdate(id, {
      title_encrypted: existing.title_encrypted,
      content_encrypted: existing.content_encrypted,
      folder_id: existing.folder_id ?? null,
      metadata_encrypted: existing.metadata_encrypted ?? undefined
    });
  }
  pushNoteDelete(id);
}

/** Move a note to a different folder (null = root/unorganized). */
export async function moveNoteToFolder(id: string, folderId: string | null): Promise<void> {
  await noteOperations.moveToFolder(id, folderId);
  const current = await noteStore.get(id);
  const wasEphemeral = current?.is_ephemeral === true;
  if (current) {
    await noteStore.save({
      ...current,
      sync_status: 'pending',
      ...(wasEphemeral ? { is_ephemeral: false } : {})
    });
  }
  if (current && wasEphemeral) {
    // Moving a pristine new note is a deliberate "keep it" action: promote it
    // via POST (a PATCH would 404 - the server has no row yet). #349
    pushNoteMutation(
      { ...current, sync_status: 'pending', is_ephemeral: false },
      true,
      { folder_id: folderId }
    );
  } else {
    // Send null (not undefined) so the server's `'folder_id' in data` check fires
    // and Prisma actually clears the column when moving to root.
    pushNoteUpdate(id, { folder_id: folderId });
  }
  noteIndex.patch(id, { folderId: folderId ?? undefined });
}

/**
 * Decrypt metadata bundle for a note, falling back to defaults if absent or
 * corrupted. Used by callsites that need to read/modify a single metadata
 * field without losing the others. Returns `null` if the note doesn't exist.
 */
export async function readNoteMetadata(id: string): Promise<NoteSensitiveMetadata | null> {
  const existing = await noteStore.get(id);
  if (!existing) return null;
  return (await decodeNoteMetadata(cryptoManager, existing.metadata_encrypted)) ?? {};
}

/**
 * Stamp `periodic` (kind + anchor) onto an existing note's metadata. Preserves
 * any other metadata fields (pinned/starred/tags). Used by the Periodic Notes
 * lazy backfill to adopt legacy notes that were created before metadata-based
 * matching existed.
 *
 * No-op if the note's metadata already has a matching `periodic` entry.
 */
export async function setNotePeriodicMetadata(
  id: string,
  periodic: PeriodicNoteMetadata
): Promise<void> {
  const existing = await noteStore.get(id);
  if (!existing) return;

  let meta: NoteSensitiveMetadata = {};
  if (existing.metadata_encrypted) {
    try {
      meta = await cryptoManager.decryptObject<NoteSensitiveMetadata>(existing.metadata_encrypted);
    } catch {
      meta = {};
    }
  }
  if (meta.periodic?.kind === periodic.kind && meta.periodic.anchor === periodic.anchor) {
    return;
  }
  meta.periodic = periodic;
  const wasEphemeral = existing.is_ephemeral === true;
  const metadataEncrypted = await encodeNoteMetadata(cryptoManager, meta);
  const updated: NoteStoredLocal = {
    ...existing,
    metadata_encrypted: metadataEncrypted,
    sync_status: 'pending',
    ...(wasEphemeral ? { is_ephemeral: false } : {})
  };
  await noteStore.save(updated);
  pushNoteMutation(updated, wasEphemeral, { metadata_encrypted: metadataEncrypted });
}

/** Toggle pin status. */
export async function togglePin(id: string): Promise<void> {
  const existing = await noteStore.get(id);
  if (!existing) return;
  const wasEphemeral = existing.is_ephemeral === true;
  const newPinned = !existing.is_pinned;

  // Update metadata_encrypted with new pin status
  let meta: NoteSensitiveMetadata = { is_pinned: newPinned, is_starred: existing.is_starred };
  try {
    if (existing.metadata_encrypted) {
      meta = await cryptoManager.decryptObject<NoteSensitiveMetadata>(existing.metadata_encrypted);
      meta.is_pinned = newPinned;
    }
  } catch { /* use default */ }
  const metadataEncrypted = await encodeNoteMetadata(cryptoManager, meta);

  const updated: NoteStoredLocal = {
    ...existing,
    is_pinned: newPinned,
    metadata_encrypted: metadataEncrypted,
    updated_at: new Date().toISOString(),
    sync_status: 'pending',
    ...(wasEphemeral ? { is_ephemeral: false } : {})
  };
  await noteStore.save(updated);
  // Pinning is a deliberate "keep it" action - promotes a pristine note (#349).
  pushNoteMutation(updated, wasEphemeral, { metadata_encrypted: metadataEncrypted });
  noteIndex.patch(id, { isPinned: newPinned });
}

/** Toggle star status. */
export async function toggleStar(id: string): Promise<void> {
  const existing = await noteStore.get(id);
  if (!existing) return;
  const wasEphemeral = existing.is_ephemeral === true;
  const newStarred = !existing.is_starred;

  // Update metadata_encrypted with new star status
  let meta: NoteSensitiveMetadata = { is_starred: newStarred, is_pinned: existing.is_pinned };
  try {
    if (existing.metadata_encrypted) {
      meta = await cryptoManager.decryptObject<NoteSensitiveMetadata>(existing.metadata_encrypted);
      meta.is_starred = newStarred;
    }
  } catch { /* use default */ }
  const metadataEncrypted = await encodeNoteMetadata(cryptoManager, meta);

  const updated: NoteStoredLocal = {
    ...existing,
    is_starred: newStarred,
    metadata_encrypted: metadataEncrypted,
    updated_at: new Date().toISOString(),
    sync_status: 'pending',
    ...(wasEphemeral ? { is_ephemeral: false } : {})
  };
  await noteStore.save(updated);
  // Starring is a deliberate "keep it" action - promotes a pristine note (#349).
  pushNoteMutation(updated, wasEphemeral, { metadata_encrypted: metadataEncrypted });
  noteIndex.patch(id, { isStarred: newStarred });
}

/**
 * Set the color mark of a note (`undefined` clears it). The color is a key
 * from the closed palette and lives only inside the encrypted metadata
 * bundle, which is re-encoded padded, so the server sees one more metadata
 * update of the usual length - not which color. Every other bundle field
 * (pin, star, tags, periodic stamp, unknown fields from newer versions) is
 * kept. Like pin/star it bumps `updated_at` and promotes a pristine new note
 * (#349).
 *
 * Returns false when nothing changed (no such note, or it already has that
 * color) - no write, no push.
 */
export async function setNoteColor(id: string, color: string | undefined): Promise<boolean> {
  if (!isValidNoteColor(color)) throw new Error('Invalid note color');
  const existing = await noteStore.get(id);
  if (!existing) return false;

  const decoded = await decodeNoteMetadata(cryptoManager, existing.metadata_encrypted);
  if (decoded && decoded.color === color) return false;
  // Undecryptable bundle (key epoch / corruption): rebuild it from what this
  // device knows - the pin/star shadow flags and the local tag relations - as
  // the tag and pin/star writers do.
  const meta: NoteSensitiveMetadata = decoded ?? {
    is_pinned: existing.is_pinned ?? false,
    is_starred: existing.is_starred ?? false,
    tags: await noteTagQueries.getTagsForNote(id)
  };
  const metadataEncrypted = await encodeNoteMetadata(cryptoManager, withNoteColor(meta, color));

  const wasEphemeral = existing.is_ephemeral === true;
  const updated: NoteStoredLocal = {
    ...existing,
    metadata_encrypted: metadataEncrypted,
    updated_at: new Date().toISOString(),
    sync_status: 'pending',
    ...(wasEphemeral ? { is_ephemeral: false } : {})
  };
  await noteStore.save(updated);
  pushNoteMutation(updated, wasEphemeral, { metadata_encrypted: metadataEncrypted });
  // Like pin/star: the index keeps its updatedAt until the next rebuild, so the
  // row does not jump while the color dialog is still open over the list.
  noteIndex.patch(id, { color });
  return true;
}

// ── Archive ──────────────────────────────────────────────────────

/**
 * Archive a note or take it out of the archive. Sets / removes the
 * `archived_at` marker inside the encrypted metadata bundle - the note keeps
 * its folder, tags, pin and star, so restoring puts it back exactly where it
 * was. Zero Knowledge: the bundle is re-encoded padded to the same length, so
 * the server sees one more metadata update and nothing else (no plain flag,
 * no folder change). Like pin/star it promotes a pristine new note (#349).
 *
 * This is the note's OWN marker. A note inside an archived folder is in the
 * archive regardless of it (see utils/archive-scope.ts).
 *
 * Returns false when nothing changed (no such note, or it is already in the
 * requested state) - no write, no push.
 */
export async function setNoteArchived(id: string, archived: boolean): Promise<boolean> {
  const existing = await noteStore.get(id);
  if (!existing) return false;

  const decoded = await decodeNoteMetadata(cryptoManager, existing.metadata_encrypted);
  if (decoded && (readArchivedAt(decoded) !== undefined) === archived) return false;
  // Undecryptable bundle: rebuild it from what this device knows, as the
  // color, tag and pin/star writers do. Nothing to restore in that case.
  if (!decoded && !archived) return false;
  const meta: NoteSensitiveMetadata = decoded ?? {
    is_pinned: existing.is_pinned ?? false,
    is_starred: existing.is_starred ?? false,
    tags: await noteTagQueries.getTagsForNote(id)
  };
  const archivedAt = archived ? newArchivedAt() : undefined;
  const metadataEncrypted = await encodeNoteMetadata(
    cryptoManager,
    withArchivedAt(meta, archivedAt)
  );

  const wasEphemeral = existing.is_ephemeral === true;
  const updated: NoteStoredLocal = {
    ...existing,
    metadata_encrypted: metadataEncrypted,
    updated_at: new Date().toISOString(),
    sync_status: 'pending',
    ...(wasEphemeral ? { is_ephemeral: false } : {})
  };
  await noteStore.save(updated);
  pushNoteMutation(updated, wasEphemeral, { metadata_encrypted: metadataEncrypted });
  // Like pin/star/color: the index keeps its updatedAt until the next rebuild.
  noteIndex.patch(id, { archivedAt });
  return true;
}

// ── Trash (Kosz) ─────────────────────────────────────────────────

/** Get all trashed notes, newest first. */
export async function getTrashedNotes(): Promise<NoteDecrypted[]> {
  const notes = await noteQueries.getTrashed();
  const decrypted = await Promise.all(notes.map(toDecrypted));
  return decrypted.sort(
    (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
  );
}

/** Restore a note from trash. */
export async function restoreNote(id: string): Promise<void> {
  await noteOperations.restoreFromTrash(id);
  const current = await noteStore.get(id);
  if (current) await noteStore.save({ ...current, sync_status: 'pending' });
  // Update cache: mark as not trashed
  noteIndex.patch(id, { isTrashed: false });
  pushNoteRestore(id);
}

/** Permanently delete a note and all its history. */
export async function permanentlyDeleteNote(id: string): Promise<void> {
  await noteHistoryOperations.deleteAllForNote(id);
  await noteStore.delete(id);
  noteIndex.remove(id);
  noteLinkGraph.onNoteRemoved(id);
  noteNavHistory.remove(id);
  pushNoteDelete(id, true);
}

/**
 * Hard-delete a pristine ephemeral note's local row with zero server contact (#349).
 *
 * Unlike permanentlyDeleteNote, this never calls pushNoteDelete: an ephemeral
 * note was deferred and never POSTed, so the server has no row to delete -
 * issuing a DELETE would be a pointless (and 404-prone) round-trip that defeats
 * the whole point (the server must never learn the note existed). Cleans the
 * in-memory index, link graph, nav history, and any local version-history rows.
 */
export async function discardEphemeralNote(id: string): Promise<void> {
  await noteHistoryOperations.deleteAllForNote(id);
  await noteStore.delete(id);
  noteIndex.remove(id);
  noteLinkGraph.onNoteRemoved(id);
  noteNavHistory.remove(id);
}

/**
 * Discard the note iff it is still a pristine ephemeral row (#349). Returns true
 * when it was discarded, false when the note is absent or already promoted (any
 * deliberate action clears the flag). The caller is responsible for first
 * confirming the editor has no unsaved changes for this note.
 */
export async function discardIfEphemeral(id: string): Promise<boolean> {
  const existing = await noteStore.get(id);
  if (!existing?.is_ephemeral) return false;
  await discardEphemeralNote(id);
  return true;
}

/**
 * Startup sweep: hard-delete any leftover pristine ephemeral notes (#349).
 *
 * These are New Note rows the user created but never touched in a prior session,
 * then closed the tab / reloaded before the in-session discard could run. The
 * `is_ephemeral` flag is cleared atomically with the first edit's save, so a row
 * still carrying it provably never received an edit - safe to drop without
 * decrypting. Never reached the server, so no DELETE is sent. Returns the count
 * removed.
 */
export async function cleanEphemeralNotes(): Promise<number> {
  // Metadata-only sweep: the is_ephemeral flag lives on the meta row, so this
  // startup pass never deserializes content blobs (DB v14 split).
  const all = await noteStore.getAllMeta();
  const ephemeral = all.filter((n) => n.is_ephemeral === true);
  if (ephemeral.length === 0) return 0;
  for (const n of ephemeral) {
    await discardEphemeralNote(n.id);
  }
  logger.info(`Cleaned ${ephemeral.length} leftover ephemeral note(s)`);
  return ephemeral.length;
}

/** Permanently delete all notes in trash (and their history). */
export async function emptyTrash(): Promise<number> {
  const trashed = await noteQueries.getTrashed();
  if (trashed.length === 0) return 0;

  // Delete version history for every trashed note
  await Promise.all(trashed.map((n) => noteHistoryOperations.deleteAllForNote(n.id)));

  // Batch-delete from IndexedDB
  await noteStore.deleteMany(trashed.map((n) => n.id));

  // Remove from index cache
  for (const n of trashed) {
    noteIndex.remove(n.id);
    noteLinkGraph.onNoteRemoved(n.id);
    noteNavHistory.remove(n.id);
  }

  // Push permanent deletes to server (fire-and-forget). Gate on sync_version > 0
  // (the authoritative "reached the server" signal, same as pushPendingItems'
  // trashed-note retry), NOT sync_status: a trashed note whose soft-delete is still
  // 'pending' IS on the server, and skipping its permanent DELETE would leave the
  // server row while the local row was just hard-deleted above - the next pull
  // then re-adopts it and the note resurrects in trash. A never-synced note
  // (sync_version === 0) has nothing to delete remotely. See guideline 36.
  for (const n of trashed) {
    if ((n.sync_version ?? 0) > 0) {
      pushNoteDelete(n.id, true);
    }
  }

  return trashed.length;
}

/** Remove trashed notes older than `daysOld` days permanently. */
export async function cleanTrash(daysOld = 30): Promise<number> {
  return noteOperations.cleanTrashed(daysOld);
}

// ── Version History ───────────────────────────────────────────────

/**
 * Serialize version-history writes per note. `saveVersionSnapshot` /
 * `saveBaselineSnapshot` are read-then-write (getForNote → compare → saveVersion)
 * and fire from many concurrent triggers: the first-edit baseline, leave/flush,
 * the history panel opening, the 30-min checkpoint. Without serialization two
 * concurrent calls both pass the identical-content dedup (neither has written
 * yet) and persist twin versions. A per-note promise chain makes each call see
 * the previous one's write before running its own dedup.
 */
const versionWriteChains = new Map<string, Promise<unknown>>();
function serializeVersionWrite<T>(noteId: string, run: () => Promise<T>): Promise<T> {
  const prev = versionWriteChains.get(noteId) ?? Promise.resolve();
  // Run after `prev` settles regardless of its outcome (both handlers = run).
  const result = prev.then(run, run);
  // Tail keeps ordering but swallows errors so one failure can't poison the
  // chain; drop the map entry once this is the settled tail (no unbounded growth).
  const tail = result.catch(() => undefined).finally(() => {
    if (versionWriteChains.get(noteId) === tail) versionWriteChains.delete(noteId);
  });
  versionWriteChains.set(noteId, tail);
  return result;
}

/**
 * Save a version snapshot for a note (copies ciphertext from IndexedDB - zero re-encryption).
 * Skips if note content is identical to the latest version. Prunes to MAX_NOTE_VERSIONS.
 */
export async function saveVersionSnapshot(noteId: string): Promise<void> {
  return serializeVersionWrite(noteId, async () => {
    const existing = await noteStore.get(noteId);
    if (!existing) return;

    // Compare with latest version - skip if the same title and text (avoid
    // duplicate snapshots). By decrypted text, not ciphertext: see storesSameText.
    const latest = await noteHistoryQueries.getForNote(noteId);
    if (latest.length > 0 && (await storesSameText(latest[0], existing))) {
      return; // No change since last snapshot
    }

    const versionId = await noteHistoryOperations.saveVersion({
      note_id: noteId,
      title_encrypted: existing.title_encrypted,
      content_encrypted: existing.content_encrypted,
      sync_status: 'pending',
      created_at: existing.updated_at
    });
    await noteHistoryOperations.pruneVersions(noteId, MAX_NOTE_VERSIONS);

    // Push to server (fire-and-forget)
    pushNoteVersion({
      id: versionId,
      note_id: noteId,
      title_encrypted: existing.title_encrypted,
      content_encrypted: existing.content_encrypted,
      sync_status: 'pending',
      created_at: existing.updated_at
    });
  });
}

/**
 * Snapshot a note's PRE-EDIT (pristine) state as a version, on the first edit of
 * an editing session - and, for the same reason, right before an import
 * (folder sync, "overwrite" import) replaces a note's text with a file's.
 * Unlike `saveVersionSnapshot`, it reconciles with the server FIRST.
 *
 * Why: version history is lazy (no longer pulled during sync - guideline 36), so
 * on a cold start the LOCAL history store is empty even for a note that already
 * has versions on the server. Writing a baseline against an empty local history
 * would duplicate the pre-edit state - which is already a server version from a
 * previous session - and that twin surfaces the moment the panel pulls server
 * history. So we pull the note's server versions first, then skip if any version
 * already holds this exact pre-edit ciphertext. A never-versioned note still
 * gets its baseline (nothing on the server to dedup against - this is the case
 * the original bug lost); an already-versioned note writes nothing (its pre-edit
 * state is already recoverable from the server).
 *
 * Reads the stored entry UP FRONT, so the later debounced save that overwrites
 * IndexedDB can't change what we capture. ZK: copies existing ciphertext (no
 * re-encryption) to the same versions endpoint as every other snapshot.
 */
export async function saveBaselineSnapshot(noteId: string): Promise<void> {
  // Capture the pristine entry before anything awaits - the debounced save runs
  // later, so IndexedDB still holds the pre-edit state at this point.
  const entry = await noteStore.get(noteId);
  if (!entry) return;

  // A never-promoted ephemeral note (#349) has no server row yet - the debounced
  // first-edit save creates it later (pushNoteMutation → POST /api/notes). Both
  // the server-history pull (syncNoteVersionsFromServer) and the version push
  // target /api/notes/{id}/versions, which 404s until the parent note exists, so
  // capturing a baseline here only churns doomed requests. It is pointless anyway:
  // the pristine state of a brand-new blank note is empty. The edited state still
  // gets versioned by the later checkpoint/leave snapshot, once the note is on the
  // server. See guideline 36 (version-push ordering).
  if (entry.is_ephemeral) return;

  return serializeVersionWrite(noteId, async () => {
    // Materialize server history before deciding (best-effort, online-only).
    // Without this, a cold-start local miss makes us duplicate a server version.
    await syncNoteVersionsFromServer(noteId);

    const versions = await noteHistoryQueries.getForNote(noteId);
    const alreadyVersioned =
      versions.some(
        (v) =>
          v.title_encrypted === entry.title_encrypted &&
          v.content_encrypted === entry.content_encrypted
      ) ||
      // The same text re-encrypted (fresh IV) is not a new state either.
      (versions.length > 0 && (await storesSameText(versions[0], entry)));
    if (alreadyVersioned) return; // pre-edit state is already in history

    const versionId = await noteHistoryOperations.saveVersion({
      note_id: noteId,
      title_encrypted: entry.title_encrypted,
      content_encrypted: entry.content_encrypted,
      sync_status: 'pending',
      created_at: entry.updated_at
    });
    await noteHistoryOperations.pruneVersions(noteId, MAX_NOTE_VERSIONS);

    pushNoteVersion({
      id: versionId,
      note_id: noteId,
      title_encrypted: entry.title_encrypted,
      content_encrypted: entry.content_encrypted,
      sync_status: 'pending',
      created_at: entry.updated_at
    });
  });
}

/** Get version history for a note - raw encrypted entries (newest first). */
export async function getNoteHistory(noteId: string): Promise<NoteHistoryEntry[]> {
  return noteHistoryQueries.getForNote(noteId);
}

/**
 * Best-effort: pull this note's server-side version history into local IndexedDB.
 *
 * Called on demand when the history panel opens - versions are no longer
 * backfilled during sync (that bulk cold-start cost is gone; see guideline 36).
 * Online-only and fully graceful: offline or any failure leaves the local
 * history untouched, so the panel still renders whatever snapshots exist locally.
 *
 * Merge safety: server entries carry their own id, so saveMany upserts them by id
 * (a synced local snapshot becomes sync_status:'synced') while a not-yet-pushed
 * local PENDING snapshot (its own UUID, unknown to the server) is never clobbered.
 * pruneVersions then bounds the merged set to the newest MAX_NOTE_VERSIONS - the
 * current snapshot has the newest created_at, so it survives.
 *
 * ZK: same ciphertext from the same endpoint as the old backfill, decrypted
 * client-side by getNoteHistoryDecrypted - no change to the server-visibility model.
 */
export async function syncNoteVersionsFromServer(noteId: string): Promise<void> {
  if (!checkOnline()) return;
  try {
    await pullNoteVersionsForNote(noteId);
    await noteHistoryOperations.pruneVersions(noteId, MAX_NOTE_VERSIONS);
  } catch (err) {
    logger.debug('On-demand version history sync failed - falling back to local history', err);
  }
}

/** Get version history decrypted on-demand (for UI display). */
export async function getNoteHistoryDecrypted(noteId: string): Promise<NoteHistoryDecrypted[]> {
  const entries = await noteHistoryQueries.getForNote(noteId);
  return Promise.all(
    entries.map(async (e) => ({
      id: e.id,
      note_id: e.note_id,
      // Version rows have no decrypt_failed surface (panel rows are ephemeral
      // UI) - an undecryptable snapshot degrades to empty fields as before.
      title: (await decodeTextField(e.title_encrypted, 'note version title')) ?? '',
      content: (await decodeTextField(e.content_encrypted, 'note version content')) ?? '',
      created_at: e.created_at
    }))
  );
}

// ── Deleting version history (#521) ───────────────────────────────
//
// Order: local first, then the server, and put the local rows back if the
// server call fails. Local first, because a version POST still in flight then
// finds its row gone and deletes the version on the server itself
// (markVersionSyncedOrReap) - with the server first, a POST landing right after
// our DELETE could re-create the version. Rollback keeps the panel honest: a
// failed delete leaves the list as it was, matching the server.
//
// A signed-in user must be online: versions have no pending-delete queue, so a
// delete that only happened locally would come back on the next history pull.
// Other devices drop their copies on their own next pull (pullNoteVersionsForNote
// removes synced rows the server no longer has). Guideline 39.

/** Thrown when a signed-in user tries to delete history while offline. */
export class HistoryDeleteOfflineError extends Error {
  constructor() {
    super('Deleting version history needs a connection');
    this.name = 'HistoryDeleteOfflineError';
  }
}

function assertCanDeleteHistory(): void {
  if (historyDeletesNeedServer() && !checkOnline()) throw new HistoryDeleteOfflineError();
}

/** Delete one version of a note, on this device and on the server. */
export async function deleteNoteVersion(noteId: string, versionId: string): Promise<void> {
  assertCanDeleteHistory();
  return serializeVersionWrite(noteId, async () => {
    const removed = await noteHistoryOperations.deleteVersion(versionId);
    try {
      await deleteNoteVersionOnServer(noteId, versionId);
    } catch (err) {
      if (removed) await noteHistoryStore.save(removed);
      throw err;
    }
  });
}

/**
 * Delete versions that repeat the version before them: same title and same
 * text. Older builds made them, as they compared ciphertext only (see
 * storesSameText); they say "no changes" when opened and take slots that the
 * MAX_NOTE_VERSIONS limit would keep for real older versions.
 *
 * In a run of equal versions the oldest one stays: its time says since when
 * the note has had that text. A version that cannot be decrypted is never
 * deleted and never compared. Silent and best effort, run when the history
 * panel opens: offline for a signed-in user it does nothing (the server copy
 * would come back on the next pull), and a failed server delete puts that
 * version back and stops. Returns how many versions it deleted.
 */
export async function removeDuplicateVersions(noteId: string): Promise<number> {
  if (historyDeletesNeedServer() && !checkOnline()) return 0;
  return serializeVersionWrite(noteId, async () => {
    const versions = await noteHistoryQueries.getForNote(noteId); // newest first
    let deleted = 0;
    let previous: { title: string; content: string } | null = null;
    for (let i = versions.length - 1; i >= 0; i--) {
      const version = versions[i];
      const text = await decodeStoredText(version);
      const repeatsPrevious =
        text !== null &&
        previous !== null &&
        text.title === previous.title &&
        text.content === previous.content;
      if (!repeatsPrevious) {
        previous = text;
        continue;
      }
      const removed = await noteHistoryOperations.deleteVersion(version.id);
      try {
        await deleteNoteVersionOnServer(noteId, version.id);
        deleted++;
      } catch (err) {
        if (removed) await noteHistoryStore.save(removed);
        logger.warn(`Removing a duplicate version failed (${noteId})`, err);
        break;
      }
    }
    return deleted;
  });
}

/**
 * Clear a note's version history, keeping `keepVersionId` (the panel passes its
 * current version, so the list still shows the note's present state).
 */
export async function clearNoteHistory(noteId: string, keepVersionId?: string): Promise<void> {
  assertCanDeleteHistory();
  return serializeVersionWrite(noteId, async () => {
    const removed = await noteHistoryOperations.clearForNote(noteId, keepVersionId);
    try {
      await clearNoteVersionsOnServer(noteId, keepVersionId);
    } catch (err) {
      if (removed.length > 0) await noteHistoryStore.saveMany(removed);
      throw err;
    }
  });
}

/**
 * Clear the version history of every note (Settings > Data). No local rollback:
 * on a server failure the history comes back from the server note by note, the
 * next time its panel opens. Unsent (pending) versions are gone either way, as
 * the user asked.
 */
export async function clearAllNoteHistory(): Promise<void> {
  assertCanDeleteHistory();
  await noteHistoryOperations.clearAll();
  await clearAllVersionsOnServer();
}

/** Restore a specific version - overwrites current note content. */
export async function restoreNoteVersion(
  noteId: string,
  entry: NoteHistoryDecrypted
): Promise<void> {
  await updateNote(noteId, entry.title, entry.content);
}

// ── Encryption X-Ray ──────────────────────────────────────────────

/** Read raw encrypted note from IndexedDB without decrypting (for X-Ray visualization). */
export async function getRawEncryptedNote(
  id: string
): Promise<{
  title_encrypted: string;
  content_encrypted: string;
  metadata_encrypted?: string;
} | null> {
  const enc = await noteStore.get(id);
  if (!enc) return null;
  return {
    title_encrypted: enc.title_encrypted,
    content_encrypted: enc.content_encrypted,
    metadata_encrypted: enc.metadata_encrypted
  };
}
