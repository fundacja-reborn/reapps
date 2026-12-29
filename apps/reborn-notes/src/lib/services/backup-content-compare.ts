/**
 * The notes-specific half of a backup import's decisions: does a note, folder
 * or tag on this device read the same as its version in the backup, and how
 * many notes the import adds next to a note with the same title.
 *
 * The rules themselves (what happens to an entity once this is known) are
 * shared with re/task and live in `@reborn/utils` (`decideBackupEntity`).
 * Pure: decrypted values in, verdict out.
 */

/**
 * Notes an import adds that already have a namesake on the account: same title
 * (case-insensitive) in the same folder. They are added anyway - the same
 * title does not mean the same text - so these are the duplicates the user will
 * see, and the preview says how many. Used for every note of a foreign backup
 * and for the notes a backup of this account adds back.
 *
 * Only a note that lands in an existing folder (for a foreign backup: one the
 * backup folder was merged into) or at the root can collide; a folder created
 * by this import is empty. Trashed backup notes are not counted: they arrive
 * in the trash.
 *
 * `targetFolderOf` returns the existing folder's id, `undefined` for the root,
 * and `null` for a note that is left out of the count (its folder is created
 * by this import, or its title could not be read).
 */
export function countTitleCollisions(
  notes: ReadonlyArray<{ title: string; is_archived?: boolean }>,
  targetFolderOf: (index: number) => string | undefined | null,
  isTitleTaken: (folderId: string | undefined, title: string) => boolean
): number {
  let collisions = 0;
  notes.forEach((note, index) => {
    if (note.is_archived) return;
    const folderId = targetFolderOf(index);
    if (folderId === null) return;
    if (isTitleTaken(folderId, note.title)) collisions++;
  });
  return collisions;
}

// ── Content comparison (decrypted values in, verdict out) ────────────────────

/** A note as the backup carries it, for telling "edited since" from "same text". */
export interface ComparableNote {
  title: string;
  content: string;
  is_pinned?: boolean;
  is_starred?: boolean;
  tags?: readonly string[];
  color?: string;
  archived_at?: string;
  periodic?: unknown;
}

export interface ComparableFolder {
  name: string;
  parent_id?: string | null;
  order_index?: number;
  color?: string;
  icon?: string;
  archived_at?: string;
}

export interface ComparableTag {
  name: string;
  color?: string;
}

/** Stable text of a small JSON value: object keys sorted, so key order is not a difference. */
function stableJson(value: unknown): string {
  if (value === undefined) return '';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sameSet(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const sa = new Set(a ?? []);
  const sb = new Set(b ?? []);
  if (sa.size !== sb.size) return false;
  for (const v of sa) if (!sb.has(v)) return false;
  return true;
}

/**
 * The export writes "Untitled" for an empty title (and "tag" for an empty tag
 * name), so an empty one on the device and its exported form are the same.
 */
function sameName(a: string, b: string, fallback: string): boolean {
  return (a || fallback) === (b || fallback);
}

/** True when two notes read the same: text, title and everything the metadata bundle holds. */
export function sameNoteContent(a: ComparableNote, b: ComparableNote): boolean {
  return (
    sameName(a.title, b.title, 'Untitled') &&
    a.content === b.content &&
    (a.is_pinned ?? false) === (b.is_pinned ?? false) &&
    (a.is_starred ?? false) === (b.is_starred ?? false) &&
    sameSet(a.tags, b.tags) &&
    (a.color ?? '') === (b.color ?? '') &&
    (a.archived_at ?? '') === (b.archived_at ?? '') &&
    stableJson(a.periodic) === stableJson(b.periodic)
  );
}

/** True when two folders are the same: name, place in the tree, order and appearance. */
export function sameFolderContent(a: ComparableFolder, b: ComparableFolder): boolean {
  return (
    sameName(a.name, b.name, 'Untitled') &&
    (a.parent_id ?? null) === (b.parent_id ?? null) &&
    (a.order_index ?? 0) === (b.order_index ?? 0) &&
    (a.color ?? '') === (b.color ?? '') &&
    (a.icon ?? '') === (b.icon ?? '') &&
    (a.archived_at ?? '') === (b.archived_at ?? '')
  );
}

export function sameTagContent(a: ComparableTag, b: ComparableTag): boolean {
  return sameName(a.name, b.name, 'tag') && (a.color ?? '') === (b.color ?? '');
}
