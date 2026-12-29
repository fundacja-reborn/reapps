/**
 * What importing a backup does to one entity, decided without touching
 * anything: the preview (dry run) and the actual write both ask this module, so
 * the numbers shown before the import are the numbers of the import.
 *
 * Shared by re/notes and re/task: one table of rules for both apps. Pure and
 * dependency-free on purpose (no stores, no crypto): the app reads the device
 * copy, compares the content where that is needed, and passes the facts in.
 *
 * The rules, for a backup of the importing account (ids kept):
 *
 * | Device copy                                        | Result                          |
 * |----------------------------------------------------|---------------------------------|
 * | missing                                            | added                           |
 * | in the trash, backup has it active                 | restored from the trash         |
 * | same version, or same content                      | unchanged                       |
 * | older than the backup                              | updated                         |
 * | newer than the backup and different                | kept - or replaced, user's call |
 * | newer, but its container returns in this run       | put back into that container    |
 *
 * "Container" is what holds an entity and can be deleted and brought back on
 * its own: the folder of a note, the list of a task.
 *
 * A foreign backup arrives under fresh ids, so every entity is simply "added".
 */

/** Where a backup comes from, as far as the import is concerned. */
export type BackupOwnership = 'same' | 'foreign';

/**
 * Decide whether a backup belongs to the importing account.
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
  /** Newer here, but the container it had in the backup comes back: only that link is restored. */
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

/** The fields a decision reads. */
export interface BackupEntityState {
  updated_at: string;
  /** In the trash (re/notes: `is_archived`; re/task: `deleted_at` is set). */
  trashed?: boolean | null;
  /** The entity's container: a note's folder, a task's list. Leave out where there is none. */
  container_id?: string | null;
}

export interface BackupDecisionContext {
  /**
   * Whether the device copy reads differently from the backup version (text,
   * title, metadata). Needed whenever {@link needsContentComparison} says so;
   * ignored otherwise.
   *
   * Two things are deliberately not part of it. The trash flag: the import
   * decides about it by its own rule. And the container link: the decision
   * reads it from the two states, because a container that returns with the
   * import is handled by re-linking the entity, not by replacing it.
   */
  contentDiffers?: boolean;
  /**
   * Containers this import adds, updates or takes out of the trash. A backup
   * `container_id` in this set can be re-linked without overriding a
   * deliberate move into a container that was there all along.
   */
  restoredContainerIds?: ReadonlySet<string>;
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
  existing: Pick<BackupEntityState, 'updated_at'> | null | undefined,
  incoming: Pick<BackupEntityState, 'updated_at'>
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
  const containerDiffers = (existing.container_id ?? null) !== (incoming.container_id ?? null);

  // The backup decides about the trash in one direction only: an item that is
  // in the trash here and active in the backup comes back. (The other way
  // round the import never moves anything into the trash.)
  const restoring = existing.trashed === true && (incoming.trashed ?? false) === false;
  if (restoring) {
    const newerContent = newer && contentDiffers;
    if (newerContent && ctx.newerLocal === 'keep') return { action: 'untrash', newerLocal: true };
    return { action: 'restore', newerLocal: newerContent };
  }

  if (order < 0) {
    // Older here. An identical copy with an older timestamp (the same version
    // as another device pulled it) is left alone instead of being rewritten.
    return contentDiffers || containerDiffers
      ? { action: 'update', newerLocal: false }
      : { action: 'unchanged', newerLocal: false };
  }

  // Same version or newer here. A container link that differs only because the
  // container was deleted (and returns with this import) is repaired by
  // re-linking; it does not make the entity "different". This covers the same
  // version too: a folder deleted on another device clears the link on the
  // server without touching the note's timestamp.
  const relinkApplies =
    containerDiffers &&
    !!incoming.container_id &&
    ctx.restoredContainerIds?.has(incoming.container_id) === true;
  const different = contentDiffers || (newer && containerDiffers && !relinkApplies);

  if (different && ctx.newerLocal === 'restore') return { action: 'replace', newerLocal: true };
  if (relinkApplies) return { action: 'relink', newerLocal: contentDiffers };
  if (different) return { action: 'keep', newerLocal: true };
  return { action: 'unchanged', newerLocal: false };
}

/** True for the actions that write the backup version of the entity. */
export function writesBackupVersion(action: BackupAction): boolean {
  return action === 'add' || action === 'update' || action === 'restore' || action === 'replace';
}

/**
 * Totals of one import, as the preview shows them and the import reports them.
 * `K` names the app's kinds of entity (notes / folders / tags, lists / tasks /
 * subtasks).
 */
export interface BackupImportCounts<K extends string = string> {
  /** New on this device, per kind (the wording differs per kind for a foreign backup). */
  added: Record<K, number>;
  /** Older here, replaced with the backup version. */
  updated: number;
  /** Taken out of the trash. */
  restoredFromTrash: number;
  /** Put back into a container that returned. */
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

export function emptyBackupImportCounts<K extends string>(
  kinds: readonly K[]
): BackupImportCounts<K> {
  const added = {} as Record<K, number>;
  for (const kind of kinds) added[kind] = 0;
  return {
    added,
    updated: 0,
    restoredFromTrash: 0,
    relinked: 0,
    replaced: 0,
    keptNewer: 0,
    unchanged: 0,
    newerLocal: 0
  };
}

export function tallyBackupDecision<K extends string>(
  counts: BackupImportCounts<K>,
  kind: K,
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

/** Number of entities added, over all kinds. */
export function countBackupAdded(counts: BackupImportCounts): number {
  let total = 0;
  for (const value of Object.values(counts.added)) total += value;
  return total;
}

/** Number of entities the import would write. Zero means "you already have everything". */
export function countBackupChanges(counts: BackupImportCounts): number {
  return (
    countBackupAdded(counts) +
    counts.updated +
    counts.restoredFromTrash +
    counts.relinked +
    counts.replaced
  );
}
