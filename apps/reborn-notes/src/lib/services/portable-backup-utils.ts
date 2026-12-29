/**
 * Pure transforms for the portable encrypted backup (envelope version 3,
 * "plaintext-inside"). Kept in a light module - importing only types and a pure
 * sibling util (note-link rewriting) - so the crypto round-trip can be
 * unit-tested without pulling the full export/import service (stores, JSZip,
 * DOMPurify, ...). Mirrors the split used by `backup-import-decision.ts`.
 *
 * The crypto is injected via {@link PortableCrypto} (satisfied by
 * `cryptoManager`) so tests can simulate two distinct accounts - the whole
 * point of the feature is that a backup decrypted with account A's key
 * re-encrypts cleanly under account B's key.
 *
 * Zero Knowledge: plaintext exists only transiently in memory here, between the
 * account-key decrypt (export) and the password/account-key encrypt (import).
 */
import type {
  NoteStoredLocal,
  NoteSensitiveMetadata,
  PeriodicNoteMetadata,
  FolderEncrypted,
  TagEncrypted
} from '@reborn/types';
import { remapNoteLinks } from './note-link-utils';
import {
  decodeFolderMetadata,
  encodeFolderMetadata,
  readFolderAppearance
} from './folder-metadata';
import { encodeNoteMetadata, readNoteColor } from './note-metadata';
import { readArchivedAt } from './archive-marker';
import { readTagColor } from './tag-color';

/** Minimal crypto surface needed by the transforms (a subset of cryptoManager). */
export interface PortableCrypto {
  encryptText(text: string): Promise<string>;
  decryptText(ciphertext: string): Promise<string>;
  encryptObject<T>(obj: T): Promise<string>;
  decryptObject<T>(ciphertext: string): Promise<T>;
}

/**
 * Decrypted, account-agnostic note for a portable backup. `user_id` is
 * intentionally omitted - ownership is assigned by the importing account.
 */
export interface PortableNote {
  id: string;
  folder_id?: string | null;
  title: string;
  content: string;
  is_archived?: boolean;
  is_pinned?: boolean;
  is_starred?: boolean;
  tags?: string[];
  periodic?: PeriodicNoteMetadata;
  /** Color mark key (palette key, not hex), from the note's metadata bundle. */
  color?: string;
  /**
   * Archive marker (ISO timestamp) from the note's metadata bundle. Not the
   * trash: that is `is_archived` above (historical name of the trash flag).
   */
  archived_at?: string;
  created_at: string;
  updated_at: string;
}

export interface PortableFolder {
  id: string;
  parent_id?: string | null;
  name: string;
  /** Appearance keys (palette color / icon), from the folder's metadata bundle. */
  color?: string;
  icon?: string;
  /** Archive marker (ISO timestamp) from the folder's metadata bundle. */
  archived_at?: string;
  order_index: number;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface PortableTag {
  id: string;
  name: string;
  color?: string;
  created_at: string;
  updated_at: string;
}

export interface PortablePayload {
  exported_at: string;
  app: 'reborn-notes';
  format: 'plaintext';
  /**
   * A fixed text encrypted with the exporting account's key (see
   * {@link ACCOUNT_PROBE_PLAINTEXT}). The importer tries to decrypt it with its
   * own key: success means the backup comes from this very account, so it is
   * restored in place (ids kept) instead of being added as a fresh copy.
   *
   * It is not an identifier: it sits inside the password-encrypted payload,
   * says nothing to anyone without the account key, and the server never sees
   * it. Absent from backups made before this field existed.
   */
  account_probe?: string;
  data: { notes: PortableNote[]; folders: PortableFolder[]; tags: PortableTag[] };
}

/** The text behind {@link PortablePayload.account_probe}. Carries no user data. */
export const ACCOUNT_PROBE_PLAINTEXT = 'reborn-notes-backup';

/**
 * True when `probe` decrypts with `crypto` to the fixed probe text, i.e. the
 * backup was written by the account whose key is loaded. A missing probe (older
 * backup), another account's probe and a damaged one all read as `false`.
 */
export async function isAccountProbeReadable(
  crypto: Pick<PortableCrypto, 'decryptText'>,
  probe: unknown
): Promise<boolean> {
  if (typeof probe !== 'string' || probe.length === 0) return false;
  try {
    return (await crypto.decryptText(probe)) === ACCOUNT_PROBE_PLAINTEXT;
  } catch {
    return false;
  }
}

/** Where a backup comes from, as far as the import is concerned. */
export type BackupOwnership = 'same' | 'foreign';

/**
 * Decide whether a portable backup belongs to the importing account.
 *
 * - A readable probe settles it: same account, whatever the device holds. This
 *   is what makes a restore on a new device (nothing pulled yet) keep ids
 *   instead of adding a copy that the first pull would then double.
 * - Without a readable probe (a backup older than the probe, or one made before
 *   a key change) an id shared with the device does: ids are random UUIDs, so
 *   two accounts never share one.
 * - Otherwise the backup is foreign and is added under new ids.
 */
export function resolveBackupOwnership(input: {
  probeReadable: boolean;
  backupIds: Iterable<string>;
  localIds: ReadonlySet<string>;
}): BackupOwnership {
  if (input.probeReadable) return 'same';
  for (const id of input.backupIds) {
    if (input.localIds.has(id)) return 'same';
  }
  return 'foreign';
}

/** Wire shape consumed by the shared import loops (NoteEncrypted/Folder/Tag-like). */
export interface PortableWireData {
  notes: Record<string, unknown>[];
  folders: Record<string, unknown>[];
  tags: Record<string, unknown>[];
}

/**
 * Best-effort decrypt of one ciphertext field, falling back to `fallback` on
 * any failure. Mirrors folder.service `decodeName`, which returns '' for a
 * locally-corrupt row rather than throwing - so a single bad record can't abort
 * the whole export.
 */
export async function decryptFieldOr(
  crypto: PortableCrypto,
  ciphertext: string | undefined,
  fallback: string
): Promise<string> {
  if (!ciphertext) return fallback;
  try {
    return await crypto.decryptText(ciphertext);
  } catch {
    return fallback;
  }
}

export async function noteToPortable(
  crypto: PortableCrypto,
  note: NoteStoredLocal
): Promise<PortableNote> {
  const title = await decryptFieldOr(crypto, note.title_encrypted, '');
  const content = await decryptFieldOr(crypto, note.content_encrypted, '');
  // is_pinned/is_starred/tags/periodic/color come from metadata_encrypted, the
  // single source of truth - the local shadow indexes are never trusted (Zero Knowledge).
  let is_pinned = false;
  let is_starred = false;
  let tags: string[] = [];
  let periodic: PeriodicNoteMetadata | undefined;
  let color: string | undefined;
  let archivedAt: string | undefined;
  if (note.metadata_encrypted) {
    try {
      const meta = await crypto.decryptObject<NoteSensitiveMetadata>(note.metadata_encrypted);
      is_pinned = meta.is_pinned ?? false;
      is_starred = meta.is_starred ?? false;
      tags = meta.tags ?? [];
      periodic = meta.periodic;
      color = readNoteColor(meta);
      archivedAt = readArchivedAt(meta);
    } catch {
      // Leave defaults - a row whose metadata can't be decrypted on its own
      // account is already broken locally; don't abort the export for it.
    }
  }
  return {
    id: note.id,
    folder_id: note.folder_id ?? undefined,
    title: title || 'Untitled',
    content,
    is_archived: note.is_archived ?? false,
    is_pinned,
    is_starred,
    tags,
    ...(periodic ? { periodic } : {}),
    ...(color ? { color } : {}),
    ...(archivedAt ? { archived_at: archivedAt } : {}),
    created_at: note.created_at,
    updated_at: note.updated_at
  };
}

export async function folderToPortable(
  crypto: PortableCrypto,
  folder: FolderEncrypted
): Promise<PortableFolder> {
  // An undecryptable bundle exports as "no appearance, not archived"
  // (null -> {}), like the note metadata above - one broken row must not
  // abort the export.
  const bundle = await decodeFolderMetadata(crypto, folder.metadata_encrypted);
  const appearance = readFolderAppearance(bundle);
  const archivedAt = readArchivedAt(bundle);
  return {
    id: folder.id,
    parent_id: folder.parent_id ?? undefined,
    name: (await decryptFieldOr(crypto, folder.name_encrypted, '')) || 'Untitled',
    ...appearance,
    ...(archivedAt ? { archived_at: archivedAt } : {}),
    order_index: folder.order_index,
    is_archived: folder.is_archived,
    created_at: folder.created_at,
    updated_at: folder.updated_at
  };
}

export async function tagToPortable(
  crypto: PortableCrypto,
  tag: TagEncrypted
): Promise<PortableTag> {
  const name = (await decryptFieldOr(crypto, tag.name_encrypted, '')) || 'tag';
  const color = readTagColor(
    tag.color_encrypted ? await decryptFieldOr(crypto, tag.color_encrypted, '') : ''
  );
  return {
    id: tag.id,
    name,
    ...(color ? { color } : {}),
    created_at: tag.created_at,
    updated_at: tag.updated_at
  };
}

/**
 * Build the plaintext payload for a portable export by decrypting every entity
 * with the current account key.
 */
export async function buildPortablePayload(
  crypto: PortableCrypto,
  notes: NoteStoredLocal[],
  folders: FolderEncrypted[],
  tags: TagEncrypted[],
  exportedAt: string
): Promise<PortablePayload> {
  const [portableNotes, portableFolders, portableTags] = await Promise.all([
    Promise.all(notes.map((n) => noteToPortable(crypto, n))),
    Promise.all(folders.map((f) => folderToPortable(crypto, f))),
    Promise.all(tags.map((t) => tagToPortable(crypto, t)))
  ]);
  return {
    exported_at: exportedAt,
    app: 'reborn-notes',
    format: 'plaintext',
    account_probe: await crypto.encryptText(ACCOUNT_PROBE_PLAINTEXT),
    data: { notes: portableNotes, folders: portableFolders, tags: portableTags }
  };
}

/**
 * Default ID generator for re-imported entities: the global Web Crypto
 * `randomUUID`. Referenced through `globalThis` because this module's transform
 * functions take a parameter named `crypto` (the injected {@link PortableCrypto})
 * which would otherwise shadow the global. Injectable so tests stay deterministic.
 */
function defaultNewId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * Folders and tags of the importing account that a foreign backup may be
 * merged into by name. The caller passes only what is visible and usable:
 * no trashed or archived folders, no rows whose name does not decrypt.
 */
export interface ForeignMergeTargets {
  folders: ReadonlyArray<{ id: string; name: string; parent_id?: string | null }>;
  tags: ReadonlyArray<{ id: string; name: string }>;
}

export interface ReencryptOptions {
  /**
   * The backup comes from the importing account: every entity keeps its id,
   * so the import restores in place instead of adding copies.
   */
  keepIds?: boolean;
  /**
   * Foreign backup only: folders and tags to merge into by name. Ignored with
   * `keepIds`.
   */
  mergeInto?: ForeignMergeTargets;
  /** Id generator, injectable so tests stay deterministic. */
  newId?: () => string;
}

/** Result of {@link reencryptPortablePayload}: the wire data plus what was mapped where. */
export interface ReencryptedPortableData extends PortableWireData {
  /**
   * Backup folders and tags that were mapped onto an existing folder / tag of
   * the same name. They are left out of `folders` / `tags`: the existing ones
   * are used as they are (name, case, color and icon stay local).
   */
  merged: { folders: number; tags: number };
  /** Backup id -> id used by the import (identity with `keepIds`). */
  idMaps: {
    folders: ReadonlyMap<string, string>;
    tags: ReadonlyMap<string, string>;
    notes: ReadonlyMap<string, string>;
  };
}

/** Case-insensitive key of a folder path (names from the root down). */
function folderPathKey(names: readonly string[]): string {
  return JSON.stringify(names.map((n) => n.toLowerCase()));
}

/**
 * Path key of every folder in `folders`, or `null` for a folder the caller
 * marks as unusable (itself or any ancestor) and for one caught in a parent
 * cycle. A parent that is not in the list counts as the root, which is what the
 * import does with a dangling `parent_id` too.
 */
function folderPathKeys<T extends { id: string; name: string; parent_id?: string | null }>(
  folders: readonly T[],
  usable: (folder: T) => boolean
): Map<string, string | null> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const keys = new Map<string, string | null>();
  for (const folder of folders) {
    const names: string[] = [];
    const seen = new Set<string>();
    let current: T | undefined = folder;
    let ok = true;
    while (current) {
      if (seen.has(current.id) || !usable(current)) {
        ok = false;
        break;
      }
      seen.add(current.id);
      names.unshift(current.name);
      current = current.parent_id ? byId.get(current.parent_id) : undefined;
    }
    keys.set(folder.id, ok ? folderPathKey(names) : null);
  }
  return keys;
}

/**
 * Re-encrypt a decrypted {@link PortablePayload} with the importing account's
 * key, producing the same `*_encrypted` wire shape the version 1/2 path yields.
 * The shared import loops then treat all formats identically - which is what
 * makes a v3 backup land readable on any account.
 *
 * **Backup from the importing account (`keepIds`).** Every id stays, so the
 * shared loops restore in place: what is missing comes back, what is older is
 * updated, the rest is left alone, and importing the same file twice changes
 * nothing. Foreign keys and `note:UUID` links need no rewriting.
 *
 * **Backup from another account.** Every note gets a **fresh id** and the
 * foreign keys (`folder.parent_id`, `note.folder_id`, the tag ids inside a
 * note's metadata bundle) follow. This is mandatory: the server rejects a
 * write to an `id` owned by another user with `403 Forbidden` (the ownership
 * guard in every `/api/{notes,folders,tags}` POST handler), so reusing the
 * source account's ids would make each pushed record bounce ("Rejected by
 * server") even though the local copy is perfectly readable. Folders and tags
 * are merged by name where `mergeInto` has a match: a backup folder whose path
 * of names (case-insensitive) is an existing folder's path takes that folder's
 * id, a backup tag takes the id of the tag with the same name, and neither is
 * written - notes simply land in the existing folder with the existing tag.
 * The rest get fresh ids. Notes are never merged: the same title does not mean
 * the same text. Dangling references (a `folder_id` or tag id whose target is
 * not part of the backup) are dropped rather than carried over as a
 * now-meaningless id.
 *
 * Because note ids change in the foreign case, the `note:UUID` links embedded
 * in each note's Markdown body are rewritten to the freshly-minted ids
 * ({@link remapNoteLinks}) so note-to-note links keep resolving. A link to a
 * note that is not part of the backup is left untouched - it would dangle
 * either way, and rewriting only what we can resolve avoids mangling the
 * surrounding Markdown.
 */
export async function reencryptPortablePayload(
  crypto: PortableCrypto,
  payload: PortablePayload,
  userId: string,
  options: ReencryptOptions = {}
): Promise<ReencryptedPortableData> {
  const data = payload?.data ?? { notes: [], folders: [], tags: [] };
  const keepIds = options.keepIds === true;
  const newId = options.newId ?? defaultNewId;
  const mergeInto = keepIds ? undefined : options.mergeInto;

  // Existing folders by path and tags by name, for the foreign merge. The
  // first match wins when the account itself has two with the same name.
  const existingFolderByPath = new Map<string, string>();
  const existingTagByName = new Map<string, string>();
  if (mergeInto) {
    const localKeys = folderPathKeys(mergeInto.folders, () => true);
    for (const f of mergeInto.folders) {
      const key = localKeys.get(f.id);
      if (key && !existingFolderByPath.has(key)) existingFolderByPath.set(key, f.id);
    }
    for (const t of mergeInto.tags) {
      const key = t.name.toLowerCase();
      if (!existingTagByName.has(key)) existingTagByName.set(key, t.id);
    }
  }
  // A backup folder is merged only when it and every folder above it are plain
  // active folders: merging a trashed or archived one into a visible folder
  // would quietly bring its notes back among the active ones.
  const backupFolderKeys = mergeInto
    ? folderPathKeys(
        (data.folders ?? []).map((f) => ({ ...f, name: f.name || 'Untitled' })),
        (f) => !f.is_archived && readArchivedAt(f) === undefined
      )
    : new Map<string, string | null>();

  // Pre-assign IDs for folders and tags so foreign keys resolve in a single
  // pass regardless of declaration order (a child folder may appear before its
  // parent).
  const mergedFolderIds = new Set<string>();
  const folderIdMap = new Map<string, string>();
  for (const f of data.folders ?? []) {
    if (keepIds) {
      folderIdMap.set(f.id, f.id);
      continue;
    }
    const key = backupFolderKeys.get(f.id);
    const existingId = key ? existingFolderByPath.get(key) : undefined;
    if (existingId) {
      folderIdMap.set(f.id, existingId);
      mergedFolderIds.add(f.id);
    } else {
      folderIdMap.set(f.id, newId());
    }
  }
  const mergedTagIds = new Set<string>();
  const tagIdMap = new Map<string, string>();
  for (const t of data.tags ?? []) {
    if (keepIds) {
      tagIdMap.set(t.id, t.id);
      continue;
    }
    const existingId = existingTagByName.get((t.name || 'tag').toLowerCase());
    if (existingId) {
      tagIdMap.set(t.id, existingId);
      mergedTagIds.add(t.id);
    } else {
      tagIdMap.set(t.id, newId());
    }
  }
  // Pre-assign note IDs too, so a `note:UUID` link can be remapped to its
  // target's new ID even when the linked note appears later in the array (or
  // links the other way). Minted after folders+tags to keep the assignment
  // order folders -> tags -> notes that the spec's deterministic generator and
  // the existing FK assertions rely on.
  const noteIdMap = new Map<string, string>();
  for (const n of data.notes ?? []) noteIdMap.set(n.id, keepIds ? n.id : newId());

  const folders = await Promise.all(
    (data.folders ?? [])
      .filter((f) => !mergedFolderIds.has(f.id))
      .map(async (f) => {
        // Same shape checks as on decrypt (strings, length caps); keys this
        // build does not know are kept and render as the default.
        const appearance = readFolderAppearance({ color: f.color, icon: f.icon });
        // The archive marker travels with the backup: without it, restoring a
        // backup would silently bring every archived folder back among the
        // active ones.
        const archivedAt = readArchivedAt(f);
        const hasBundle =
          appearance.color !== undefined || appearance.icon !== undefined || archivedAt !== undefined;
        return {
          id: folderIdMap.get(f.id)!,
          user_id: userId,
          parent_id: f.parent_id ? (folderIdMap.get(f.parent_id) ?? undefined) : undefined,
          name_encrypted: await crypto.encryptText(f.name || 'Untitled'),
          ...(hasBundle
            ? {
                metadata_encrypted: await encodeFolderMetadata(crypto, {
                  ...appearance,
                  ...(archivedAt ? { archived_at: archivedAt } : {})
                })
              }
            : {}),
          order_index: f.order_index ?? 0,
          is_archived: f.is_archived ?? false,
          created_at: f.created_at,
          updated_at: f.updated_at,
          sync_status: 'pending',
          sync_version: 0
        };
      })
  );

  const tags = await Promise.all(
    (data.tags ?? [])
      .filter((t) => !mergedTagIds.has(t.id))
      .map(async (t) => {
        // The payload is whatever the backup file holds: a color that is not
        // `#rrggbb` is dropped here, so it never gets encrypted and synced
        // (it would end up in a `style`, see tag-color.ts).
        const color = readTagColor(t.color);
        return {
          id: tagIdMap.get(t.id)!,
          user_id: userId,
          name_encrypted: await crypto.encryptText(t.name || 'tag'),
          ...(color ? { color_encrypted: await crypto.encryptText(color) } : {}),
          created_at: t.created_at,
          updated_at: t.updated_at,
          sync_status: 'pending',
          sync_version: 0
        };
      })
  );

  const notes = await Promise.all(
    (data.notes ?? []).map(async (n) => {
      // Remap tag references to the tag IDs used by this import; drop any whose
      // tag is not part of this backup (would point at nothing on the account).
      // Two backup tags merged into one existing tag must not list it twice.
      const remappedTags = [
        ...new Set(
          (n.tags ?? [])
            .map((tid) => tagIdMap.get(tid))
            .filter((tid): tid is string => Boolean(tid))
        )
      ];
      const metadata: NoteSensitiveMetadata = {
        is_pinned: n.is_pinned ?? false,
        is_starred: n.is_starred ?? false,
        tags: remappedTags
      };
      if (n.periodic) metadata.periodic = n.periodic;
      const color = readNoteColor(n);
      if (color) metadata.color = color;
      const archivedAt = readArchivedAt(n);
      if (archivedAt) metadata.archived_at = archivedAt;
      return {
        id: noteIdMap.get(n.id)!,
        user_id: userId,
        folder_id: n.folder_id ? (folderIdMap.get(n.folder_id) ?? undefined) : undefined,
        title_encrypted: await crypto.encryptText(n.title || 'Untitled'),
        content_encrypted: await crypto.encryptText(remapNoteLinks(n.content ?? '', noteIdMap)),
        metadata_encrypted: await encodeNoteMetadata(crypto, metadata),
        is_archived: n.is_archived ?? false,
        created_at: n.created_at,
        updated_at: n.updated_at,
        sync_status: 'pending',
        sync_version: 0
      };
    })
  );

  return {
    notes,
    folders,
    tags,
    merged: { folders: mergedFolderIds.size, tags: mergedTagIds.size },
    idMaps: { folders: folderIdMap, tags: tagIdMap, notes: noteIdMap }
  };
}
