/**
 * Notes on the server that this device cannot store (guideline 36, "Unreadable
 * notes").
 *
 * A note whose encrypted metadata fails to decrypt while the account key is
 * loaded and reads the account's other notes was written under another key
 * (e.g. a note made in local-only mode and pushed before the cross-key guard of
 * audit 012 S6) or is damaged. A row the Encryption Guard rejects is in the same
 * place. No device of the account can store such a note, and retrying never
 * helps: until 2026-12 the pull held its delta watermark at the row, so every
 * sync re-downloaded every note newer than it, forever and without a word.
 *
 * The pull now records the note here and moves the watermark on; the sync
 * footer lists it with what is known about it and a way to delete it from the
 * server. A later server write to the note comes back through the delta and is
 * tried again.
 *
 * Device-local, per account, in localStorage. Only what the server already
 * holds: the plaintext fields of the row (id, dates, folder id, trash state),
 * the body size estimated from its ciphertext, and the title ciphertext, which
 * the footer tries to decrypt again (a note damaged in its metadata only still
 * shows its title). Nothing decrypted is stored. Cleared together with the delta
 * watermark (sign-out, cross-key wipe), so the full pull that follows checks
 * every note again.
 */
import { writable } from 'svelte/store';

export interface UnreadableNote {
  id: string;
  /** Server `updated_at` of the row that could not be stored. */
  updated_at: string;
  /** Server `created_at`. */
  created_at: string;
  /** Plaintext folder FK; the footer resolves the name if the folder is readable. */
  folder_id: string | null;
  /** In the trash on the server (`deleted_at` or the legacy `is_archived`). */
  in_trash: boolean;
  /** Body size in bytes, estimated from the ciphertext; null when it cannot be told. */
  content_bytes: number | null;
  /** Title ciphertext, tried again at display time; null when absent or too long to keep. */
  title_encrypted: string | null;
}

/** The server row fields an entry is built from (a subset of the pull's row). */
export interface UnreadableServerRow {
  id: string;
  updated_at: string;
  created_at: string;
  folder_id?: string | null;
  is_archived?: boolean;
  deleted_at?: string | null;
  title_encrypted?: string | null;
  content_encrypted?: string | null;
}

/** Titles are short; a longer ciphertext is not kept (localStorage is small). */
const MAX_KEPT_TITLE_CIPHERTEXT = 2048;
/** AES-GCM appends a 16-byte authentication tag to the ciphertext. */
const GCM_TAG_BYTES = 16;

/**
 * Plaintext size of an `iv:ciphertext` text field: base64 length to bytes,
 * minus the GCM tag. CryptoManager encrypts text as raw UTF-8, so this is the
 * body's size in bytes. Null when the value does not have that shape.
 */
export function estimatePlaintextBytes(ciphertext: string | null | undefined): number | null {
  if (!ciphertext) return null;
  const parts = ciphertext.split(':');
  if (parts.length !== 2 || !parts[1]) return null;
  const b64 = parts[1];
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const bytes = Math.floor((b64.length * 3) / 4) - padding - GCM_TAG_BYTES;
  return bytes >= 0 ? bytes : null;
}

/** Build the recorded entry for a server row that cannot be stored. */
export function toUnreadableNote(row: UnreadableServerRow): UnreadableNote {
  const title = row.title_encrypted ?? null;
  return {
    id: row.id,
    updated_at: row.updated_at,
    created_at: row.created_at,
    folder_id: row.folder_id ?? null,
    in_trash: !!row.deleted_at || !!row.is_archived,
    content_bytes: estimatePlaintextBytes(row.content_encrypted),
    title_encrypted: title && title.length <= MAX_KEPT_TITLE_CIPHERTEXT ? title : null
  };
}

/**
 * The note's title, if the loaded key reads it (damage limited to the
 * metadata); null otherwise. Never throws.
 */
export async function readableTitle(
  note: Pick<UnreadableNote, 'title_encrypted'>,
  decryptText: (ciphertext: string) => Promise<string>
): Promise<string | null> {
  if (!note.title_encrypted) return null;
  try {
    const title = (await decryptText(note.title_encrypted)).trim();
    return title || null;
  } catch {
    return null;
  }
}

export interface UnreadableNotesChange {
  /** Rows of this pull that could not be stored for good. */
  unreadable: readonly UnreadableNote[];
  /** Ids stored this pull, or deleted on purpose: no longer unreadable. */
  resolved: readonly string[];
  /**
   * Every note id the account has on the server (reconcile pulls only). An
   * entry missing from it was deleted elsewhere and is dropped.
   */
  serverIds?: ReadonlySet<string> | null;
}

const STORAGE_PREFIX = 'notes_unreadable_';

/** The signed-in account's unreadable notes, oldest first. Read by the sync footer. */
export const unreadableNotes = writable<UnreadableNote[]>([]);

/**
 * Apply one pull's outcome to the recorded list. Pure: resolved ids leave,
 * new failures join (a repeat replaces the older entry), and on a reconcile
 * pull entries the server no longer has are dropped.
 */
export function mergeUnreadableNotes(
  current: readonly UnreadableNote[],
  change: UnreadableNotesChange
): UnreadableNote[] {
  const byId = new Map(current.map((n) => [n.id, n]));
  for (const id of change.resolved) byId.delete(id);
  for (const n of change.unreadable) byId.set(n.id, { ...n });
  if (change.serverIds) {
    for (const id of [...byId.keys()]) {
      if (!change.serverIds.has(id)) byId.delete(id);
    }
  }
  return [...byId.values()].sort(
    (a, b) => a.updated_at.localeCompare(b.updated_at) || a.id.localeCompare(b.id)
  );
}

/**
 * Are the rows whose metadata the loaded key rejected unreadable for good?
 * Yes only when the same key reads MORE rows of the same server page than it
 * rejects: then the key is this account's key and the rejected rows were
 * written under another one (or are damaged). A device holding a wrong key
 * rejects most of the page, so this says no and the caller keeps retrying,
 * as before - it never offers to delete the account's good notes.
 *
 * Rows that decrypted while the page was written count first; rows the page
 * skipped (already stored here) are sampled until the decrypted ones outnumber
 * the rejected ones, within a small budget. A page holding only the rejected
 * rows says no: retrying such a page costs a row or two, and the next change
 * to any note brings a row to compare with.
 */
export async function loadedKeyReadsPage(args: {
  rejectedIds: ReadonlySet<string>;
  decryptedIds: ReadonlySet<string>;
  rows: ReadonlyArray<{ id: string; metadata_encrypted?: string | null }>;
  decrypt: (ciphertext: string) => Promise<unknown>;
}): Promise<boolean> {
  const { rejectedIds, decryptedIds, rows, decrypt } = args;
  let readable = decryptedIds.size;
  let rejected = rejectedIds.size;
  if (rejected === 0) return false;
  let budget = rejected + 3;
  for (const row of rows) {
    if (readable > rejected || budget === 0) break;
    if (!row.metadata_encrypted || rejectedIds.has(row.id) || decryptedIds.has(row.id)) continue;
    budget--;
    try {
      await decrypt(row.metadata_encrypted);
      readable++;
    } catch {
      rejected++;
    }
  }
  return readable > rejected;
}

/**
 * A stored entry, normalised. Only `id` and `updated_at` are required: missing
 * details fall back to "unknown" instead of dropping the entry.
 */
function toEntry(value: unknown): UnreadableNote | null {
  if (typeof value !== 'object' || value === null) return null;
  const e = value as Record<string, unknown>;
  if (typeof e.id !== 'string' || typeof e.updated_at !== 'string') return null;
  return {
    id: e.id,
    updated_at: e.updated_at,
    created_at: typeof e.created_at === 'string' ? e.created_at : e.updated_at,
    folder_id: typeof e.folder_id === 'string' ? e.folder_id : null,
    in_trash: e.in_trash === true,
    content_bytes:
      typeof e.content_bytes === 'number' && Number.isFinite(e.content_bytes) && e.content_bytes >= 0
        ? e.content_bytes
        : null,
    title_encrypted: typeof e.title_encrypted === 'string' ? e.title_encrypted : null
  };
}

function read(userId: string): UnreadableNote[] {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + userId);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(toEntry).filter((n): n is UnreadableNote => n !== null);
  } catch {
    return [];
  }
}

function write(userId: string, list: readonly UnreadableNote[]): void {
  try {
    if (list.length === 0) localStorage.removeItem(STORAGE_PREFIX + userId);
    else localStorage.setItem(STORAGE_PREFIX + userId, JSON.stringify(list));
  } catch {
    /* private mode / quota - the next pull records the note again */
  }
}

/** Publish the account's recorded list (start of every notes pull). */
export function loadUnreadableNotes(userId: string): void {
  unreadableNotes.set(read(userId));
}

/** Record a pull's outcome for the account and publish the new list. */
export function applyUnreadableNotesChange(userId: string, change: UnreadableNotesChange): void {
  const current = read(userId);
  const next = mergeUnreadableNotes(current, change);
  if (JSON.stringify(next) !== JSON.stringify(current)) write(userId, next);
  unreadableNotes.set(next);
}

/** Forget every account's list. Runs wherever the delta watermark is cleared. */
export function clearUnreadableNotes(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(STORAGE_PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
  unreadableNotes.set([]);
}
