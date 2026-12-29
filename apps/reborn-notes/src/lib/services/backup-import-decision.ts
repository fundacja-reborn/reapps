/**
 * What importing a backup does to one entity, decided without touching
 * anything: the preview (dry run) and the actual write both ask this module, so
 * the numbers shown before the import are the numbers of the import.
 *
 * Pure and dependency-free on purpose (no stores, no crypto): the caller reads
 * the device copy, compares the content where that is needed, and passes the
 * facts in.
 *
 * The rules, for a backup of the importing account (ids kept):
 *
 * | Device copy                                   | Result                          |
 * |-----------------------------------------------|---------------------------------|
 * | missing                                       | added                           |
 * | in the trash, backup has it active            | restored from the trash         |
 * | same version, or same content                 | unchanged                       |
 * | older than the backup                         | updated                         |
 * | newer than the backup and different           | kept - or replaced, user's call |
 * | note newer, but its folder returns in this run | re-linked to that folder        |
 *
 * A foreign backup arrives under fresh ids, so every entity is simply "added".
 */

/** What to do with an entity that is newer on the device than in the backup. */
export type NewerLocalPolicy = 'keep' | 'restore';

export type BackupAction =
  /** Not on this device: saved as it is in the backup. */
  | 'add'
  /** The device copy is older: replaced with the backup version. */
  | 'update'
  /** In the trash here, active in the backup: back among the active ones, as in the backup. */
  | 'restore'
  /**
   * In the trash here, active in the backup, and the trashed copy holds newer
   * content: taken out of the trash, content left as it is on the device.
   */
  | 'untrash'
  /** Note is newer here, but the folder it had in the backup comes back: only the folder link is restored. */
  | 'relink'
  /** Newer and different on the device, and the user asked for the backup version. */
  | 'replace'
  /** Newer and different on the device: left alone. */
  | 'keep'
  /** Same version or same content: nothing to do. */
  | 'unchanged';

export interface BackupDecision {
  action: BackupAction;
  /**
   * The device copy is newer than the backup and its content differs. These
   * are the entities the "keep newer / restore the backup versions" choice is
   * about, whichever way that choice went.
   */
  newerLocal: boolean;
}

/** The fields a decision reads. `folder_id` matters for notes only. */
export interface BackupEntityState {
  updated_at: string;
  /** Historical name of the trash flag (see guideline 36). */
  is_archived?: boolean | null;
  folder_id?: string | null;
}

export interface BackupDecisionContext {
  /**
   * Whether the device copy reads differently from the backup version (text,
   * title, metadata - see the `same*Content` comparators below). Needed
   * whenever {@link needsContentComparison} says so; ignored otherwise.
   *
   * Two things are deliberately not part of it. The trash flag: the import
   * decides about it by its own rule. And a note's folder link: the decision
   * reads it from the two states, because a folder that returns with the
   * import is handled by re-linking the note, not by replacing it.
   */
  contentDiffers?: boolean;
  /**
   * Notes only: folders this import adds, updates or takes out of the trash.
   * A backup `folder_id` in this set can be re-linked without overriding a
   * deliberate move into a folder that was there all along.
   */
  restoredOrCreatedFolderIds?: ReadonlySet<string>;
  newerLocal: NewerLocalPolicy;
}

/**
 * Compare two `updated_at` values. Both sides are ISO strings in practice;
 * parsing guards against two spellings of the same instant (`.000Z` vs `Z`).
 */
export function compareTimestamps(a: string, b: string): number {
  const pa = Date.parse(a);
  const pb = Date.parse(b);
  if (Number.isFinite(pa) && Number.isFinite(pb)) return pa - pb;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * True when the decision depends on whether the content differs, so the caller
 * has to decrypt and compare. Never for a missing device copy or an identical
 * version - which is every entity in the common case of restoring a backup on
 * the device that made it.
 */
export function needsContentComparison(
  existing: BackupEntityState | null | undefined,
  incoming: BackupEntityState
): boolean {
  if (!existing) return false;
  return compareTimestamps(existing.updated_at, incoming.updated_at) !== 0;
}

export function decideBackupEntity(
  existing: BackupEntityState | null | undefined,
  incoming: BackupEntityState,
  ctx: BackupDecisionContext
): BackupDecision {
  if (!existing) return { action: 'add', newerLocal: false };

  const order = compareTimestamps(existing.updated_at, incoming.updated_at);
  const newer = order > 0;
  // The same version reads the same by definition.
  const contentDiffers = order !== 0 && ctx.contentDiffers === true;
  const folderDiffers = (existing.folder_id ?? null) !== (incoming.folder_id ?? null);

  // The backup decides about the trash in one direction only: an item that is
  // in the trash here and active in the backup comes back. (The other way
  // round the import never moves anything into the trash.)
  const restoring = existing.is_archived === true && (incoming.is_archived ?? false) === false;
  if (restoring) {
    const newerContent = newer && contentDiffers;
    if (newerContent && ctx.newerLocal === 'keep') return { action: 'untrash', newerLocal: true };
    return { action: 'restore', newerLocal: newerContent };
  }

  if (order < 0) {
    // Older here. An identical copy with an older timestamp (the same version
    // as another device pulled it) is left alone instead of being rewritten.
    return contentDiffers || folderDiffers
      ? { action: 'update', newerLocal: false }
      : { action: 'unchanged', newerLocal: false };
  }

  // Same version or newer here. A folder link that differs only because the
  // folder was deleted (and returns with this import) is repaired by
  // re-linking; it does not make the note "different". This covers the same
  // version too: a folder deleted on another device clears the link on the
  // server without touching the note's timestamp.
  const relinkApplies =
    folderDiffers &&
    !!incoming.folder_id &&
    ctx.restoredOrCreatedFolderIds?.has(incoming.folder_id) === true;
  const different = contentDiffers || (newer && folderDiffers && !relinkApplies);

  if (different && ctx.newerLocal === 'restore') return { action: 'replace', newerLocal: true };
  if (relinkApplies) return { action: 'relink', newerLocal: contentDiffers };
  if (different) return { action: 'keep', newerLocal: true };
  return { action: 'unchanged', newerLocal: false };
}

/** True for the actions that write the backup version of the entity. */
export function writesBackupVersion(action: BackupAction): boolean {
  return action === 'add' || action === 'update' || action === 'restore' || action === 'replace';
}

/** Totals of one import, as the preview shows them and the import reports them. */
export interface BackupImportCounts {
  /** New on this device, per kind (the wording differs per kind for a foreign backup). */
  added: { notes: number; folders: number; tags: number };
  /** Older here, replaced with the backup version. */
  updated: number;
  /** Taken out of the trash. */
  restoredFromTrash: number;
  /** Notes put back into a folder that returned. */
  relinked: number;
  /** Newer here and different, replaced because the user asked for the backup versions. */
  replaced: number;
  /** Newer here and different, left alone. */
  keptNewer: number;
  /** Same version or same content. */
  unchanged: number;
  /** Newer here and different, whatever happens to them: the size of the group the choice is about. */
  newerLocal: number;
}

export function emptyBackupImportCounts(): BackupImportCounts {
  return {
    added: { notes: 0, folders: 0, tags: 0 },
    updated: 0,
    restoredFromTrash: 0,
    relinked: 0,
    replaced: 0,
    keptNewer: 0,
    unchanged: 0,
    newerLocal: 0
  };
}

export type BackupEntityKind = 'notes' | 'folders' | 'tags';

export function tallyBackupDecision(
  counts: BackupImportCounts,
  kind: BackupEntityKind,
  decision: BackupDecision
): void {
  switch (decision.action) {
    case 'add':
      counts.added[kind]++;
      break;
    case 'update':
      counts.updated++;
      break;
    case 'restore':
    case 'untrash':
      counts.restoredFromTrash++;
      break;
    case 'relink':
      counts.relinked++;
      break;
    case 'replace':
      counts.replaced++;
      break;
    case 'keep':
      counts.keptNewer++;
      break;
    case 'unchanged':
      counts.unchanged++;
      break;
  }
  if (decision.newerLocal) counts.newerLocal++;
}

/** Number of entities the import would write. Zero means "you already have everything". */
export function countBackupChanges(counts: BackupImportCounts): number {
  return (
    counts.added.notes +
    counts.added.folders +
    counts.added.tags +
    counts.updated +
    counts.restoredFromTrash +
    counts.relinked +
    counts.replaced
  );
}

/**
 * Notes of a foreign backup that already have a namesake on the account: same
 * title (case-insensitive) in the same folder. They are added anyway - the same
 * title does not mean the same text - so these are the duplicates the user will
 * see, and the preview says how many.
 *
 * Only a note that lands in an existing folder (one the backup folder was
 * merged into) or at the root can collide; a folder created by this import is
 * empty. Trashed backup notes are not counted: they arrive in the trash.
 *
 * `targetFolderOf` returns the existing folder's id, `undefined` for the root,
 * and `null` for a folder that this import creates.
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
