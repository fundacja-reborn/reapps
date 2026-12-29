/**
 * Pure helpers for importing a portable (password-encrypted) reborn-task
 * backup: whose backup it is, and - for another account's backup - the new ids
 * and the lists it can share with the importing account. Kept in a light module
 * (types only), so they can be unit-tested without pulling the full import
 * service (IndexedDB stores, cryptoManager, sync queue). Mirrors `reborn-notes`
 * `portable-backup-utils.ts`.
 *
 * Zero Knowledge: this touches only plaintext IDs, foreign keys and names that
 * are already decrypted in memory; no keys, no server contact.
 */
import type { ListDecrypted, TaskDecrypted, Subtask } from '@reborn/types';

export interface PortableExportData {
  lists: ListDecrypted[];
  tasks: TaskDecrypted[];
  subtasks: Subtask[];
}

/**
 * The text behind `account_probe` of a portable backup: encrypted with the
 * account key and stored inside the password-encrypted payload. Carries no user
 * data.
 */
export const ACCOUNT_PROBE_PLAINTEXT = 'reborn-task-backup';

/**
 * True when `probe` decrypts with the loaded account key to the fixed probe
 * text, i.e. the backup was written by this account (or, without an account,
 * by this device's profile). A missing probe (older backup), another account's
 * probe and a damaged one all read as `false`.
 */
export async function isAccountProbeReadable(
  decryptText: (ciphertext: string) => Promise<string>,
  probe: unknown
): Promise<boolean> {
  if (typeof probe !== 'string' || probe.length === 0) return false;
  try {
    return (await decryptText(probe)) === ACCOUNT_PROBE_PLAINTEXT;
  } catch {
    return false;
  }
}

/**
 * Default ID generator: the global Web Crypto `randomUUID`. Injectable so tests
 * stay deterministic and independent of the runtime crypto global.
 */
function defaultNewId(): string {
  return globalThis.crypto.randomUUID();
}

/** A list of the importing account that a backup list of the same name goes into. */
export interface MergeTargetList {
  id: string;
  name: string;
}

export interface RemapOptions {
  newId?: () => string;
  /**
   * The account's lists, by decrypted name. A backup list whose name matches
   * one of them (case-insensitive) is not added: its tasks go into the existing
   * list, which keeps its own name, colour and icon. Leave out trashed lists.
   */
  mergeInto?: readonly MergeTargetList[];
  /**
   * The account already has a default list. The app needs exactly one, so no
   * list of the backup arrives as "default".
   */
  hasDefaultList?: boolean;
}

export interface RemappedPortableData extends PortableExportData {
  /** Backup lists that went into an existing list of the same name. */
  merged: { lists: number };
  /**
   * For every backup task: the existing list it lands in, or `null` when its
   * list is one this import adds. Index-aligned with `tasks`.
   */
  targetExistingListIds: (string | null)[];
}

const nameKey = (name: string) => name.trim().toLocaleLowerCase();

/**
 * Regenerate every entity ID for a foreign (another account's) backup and remap
 * the foreign-key chains (`task.task_list_id` -> list, `task.parent_task_id` ->
 * task, `subtask.task_id` -> task) onto the new IDs.
 *
 * Why new ids: the server owns each `id` under the account that first created
 * it. Pushing an imported record that reuses the source account's id collides -
 * the tasklist/task create hits a primary-key unique violation (and the
 * ownership-guarded notes routes 403) so the record never syncs and shows as
 * rejected. Fresh IDs make a foreign import additive: genuinely new rows owned
 * by the importing account. (A backup of the importing account itself keeps its
 * ids and is restored in place - see `data-import.service.ts`.)
 *
 * Lists are the one thing a foreign backup shares with the account: a backup
 * list named like an existing one is merged into it (`mergeInto`), so a second
 * account does not end up with two "Shopping" lists. Tasks and subtasks are
 * always new - the same title does not mean the same task.
 *
 * Dangling references are handled conservatively: an optional `parent_task_id`
 * whose task is absent from the backup is dropped (the task becomes a root);
 * required refs (`task_list_id`, `subtask.task_id`) fall back to the original id
 * - a complete export always carries the referenced row, so the fallback is only
 * a defensive last resort, never expected to fire.
 */
export function remapPortableIds(
  data: PortableExportData,
  options: RemapOptions = {}
): RemappedPortableData {
  const newId = options.newId ?? defaultNewId;

  const existingByName = new Map<string, string>();
  for (const target of options.mergeInto ?? []) {
    const key = nameKey(target.name);
    // Two existing lists of one name: the first one takes the merge.
    if (key && !existingByName.has(key)) existingByName.set(key, target.id);
  }

  // Pre-assign IDs so foreign keys resolve in a single pass regardless of
  // declaration order (a child task may precede its parent in the array).
  const listIdMap = new Map<string, string>();
  const mergedListIds = new Set<string>();
  for (const l of data.lists) {
    const existingId = existingByName.get(nameKey(l.name));
    if (existingId) {
      listIdMap.set(l.id, existingId);
      mergedListIds.add(l.id);
    } else {
      listIdMap.set(l.id, newId());
    }
  }
  const taskIdMap = new Map<string, string>();
  for (const t of data.tasks) taskIdMap.set(t.id, newId());

  const lists = data.lists
    .filter((l) => !mergedListIds.has(l.id))
    .map((l) => ({
      ...l,
      id: listIdMap.get(l.id)!,
      ...(options.hasDefaultList ? { is_default: false } : {})
    }));

  const targetExistingListIds: (string | null)[] = [];
  const tasks = data.tasks.map((t) => {
    const remapped: TaskDecrypted = {
      ...t,
      id: taskIdMap.get(t.id)!,
      task_list_id: listIdMap.get(t.task_list_id) ?? t.task_list_id
    };
    if (t.parent_task_id) {
      // Remap to the parent's new id, or drop (root task) if the parent is not
      // part of this backup - keeping the old id would dangle on the new account.
      // `undefined` is the client-side "no parent" marker (see TaskDecrypted).
      remapped.parent_task_id = taskIdMap.get(t.parent_task_id) ?? undefined;
    }
    targetExistingListIds.push(mergedListIds.has(t.task_list_id) ? remapped.task_list_id : null);
    return remapped;
  });

  const subtasks = data.subtasks.map((s) => ({
    ...s,
    id: newId(),
    task_id: taskIdMap.get(s.task_id) ?? s.task_id
  }));

  return { lists, tasks, subtasks, merged: { lists: mergedListIds.size }, targetExistingListIds };
}

/**
 * Tasks of a foreign backup that already have a namesake on the account: same
 * title (case-insensitive) on the same list. They are added anyway - the same
 * title does not mean the same task - so these are the duplicates the user will
 * see, and the preview says how many.
 *
 * Only a task that lands on an existing list (one its backup list was merged
 * into) can collide; a list created by this import is empty. Templates of
 * recurring tasks are not counted: they are never shown.
 */
export function countTaskTitleCollisions(
  tasks: ReadonlyArray<Pick<TaskDecrypted, 'title' | 'is_template'>>,
  targetExistingListIds: ReadonlyArray<string | null>,
  isTitleTaken: (listId: string, title: string) => boolean
): number {
  let collisions = 0;
  tasks.forEach((task, index) => {
    if (task.is_template) return;
    const listId = targetExistingListIds[index];
    if (!listId) return;
    if (isTitleTaken(listId, task.title)) collisions++;
  });
  return collisions;
}
