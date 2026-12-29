import { describe, it, expect } from 'vitest';
import type { ListDecrypted, TaskDecrypted, Subtask } from '@reborn/types';
import {
  ACCOUNT_PROBE_PLAINTEXT,
  countTaskTitleCollisions,
  isAccountProbeReadable,
  remapPortableIds,
  type PortableExportData
} from './portable-import-utils';

/**
 * Deterministic, collision-free ID generator injected into `remapPortableIds`
 * so assertions are predictable and independent of `globalThis.crypto`. The
 * function mints list IDs first, then task IDs, then subtask IDs.
 */
function seqIds(prefix = 'new'): () => string {
  let i = 0;
  return () => `${prefix}-${++i}`;
}

const list = (id: string, over: Partial<ListDecrypted> = {}): ListDecrypted => ({
  id,
  name: `List ${id}`,
  order_index: 0,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  ...over
});

const task = (
  id: string,
  task_list_id: string,
  over: Partial<TaskDecrypted> = {}
): TaskDecrypted => ({
  id,
  task_list_id,
  title: `Task ${id}`,
  is_completed: false,
  is_starred: false,
  is_template: false,
  position: 0,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  ...over
});

const subtask = (id: string, task_id: string, over: Partial<Subtask> = {}): Subtask => ({
  id,
  task_id,
  title: `Sub ${id}`,
  is_completed: false,
  position: 0,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  ...over
});

describe('remapPortableIds (reborn-task portable cross-account import)', () => {
  it('regenerates every ID and remaps the list/task/subtask FK chain, preserving other fields', () => {
    const data: PortableExportData = {
      lists: [list('L1')],
      tasks: [
        task('T1', 'L1', { title: 'Parent task' }),
        task('T2', 'L1', { parent_task_id: 'T1', title: 'Child task' })
      ],
      subtasks: [subtask('S1', 'T1')]
    };

    const out = remapPortableIds(data, { newId: seqIds() });

    // No source ID survives anywhere - reusing one would collide with the source
    // account's rows on the server (PK unique violation / 403 on push).
    const sourceIds = new Set(['L1', 'T1', 'T2', 'S1']);
    const allIds = [
      ...out.lists.map((l) => l.id),
      ...out.tasks.map((t) => t.id),
      ...out.subtasks.map((s) => s.id)
    ];
    for (const id of allIds) expect(sourceIds.has(id)).toBe(false);
    expect(new Set(allIds).size).toBe(allIds.length); // all unique

    const newListId = out.lists[0].id;
    const parent = out.tasks.find((t) => t.title === 'Parent task')!;
    const child = out.tasks.find((t) => t.title === 'Child task')!;

    // task.task_list_id -> list's new id; task.parent_task_id -> parent's new id;
    // subtask.task_id -> its task's new id.
    expect(parent.task_list_id).toBe(newListId);
    expect(child.task_list_id).toBe(newListId);
    expect(child.parent_task_id).toBe(parent.id);
    expect(out.subtasks[0].task_id).toBe(parent.id);

    // Non-ID fields are carried through untouched.
    expect(out.lists[0].name).toBe('List L1');
    expect(parent.position).toBe(0);
    expect(out.subtasks[0].title).toBe('Sub S1');
  });

  it('drops a dangling parent_task_id (parent absent from the backup)', () => {
    const data: PortableExportData = {
      lists: [list('L1')],
      tasks: [task('T2', 'L1', { parent_task_id: 'ghost' })],
      subtasks: []
    };
    const out = remapPortableIds(data, { newId: seqIds() });
    expect(out.tasks[0].parent_task_id).toBeUndefined();
  });

  it('does not mutate the input payload', () => {
    const data: PortableExportData = {
      lists: [list('L1')],
      tasks: [task('T1', 'L1')],
      subtasks: [subtask('S1', 'T1')]
    };
    remapPortableIds(data, { newId: seqIds() });
    expect(data.lists[0].id).toBe('L1');
    expect(data.tasks[0].id).toBe('T1');
    expect(data.tasks[0].task_list_id).toBe('L1');
    expect(data.subtasks[0].id).toBe('S1');
  });
});

describe('remapPortableIds - lists shared with the importing account', () => {
  const data: PortableExportData = {
    lists: [list('L1', { name: 'Shopping', is_default: true }), list('L2', { name: 'Trip' })],
    tasks: [task('T1', 'L1', { title: 'Milk' }), task('T2', 'L2', { title: 'Tickets' })],
    subtasks: [subtask('S1', 'T1')]
  };

  it('puts the tasks of a list named like an existing one into that list', () => {
    const out = remapPortableIds(data, {
      newId: seqIds(),
      mergeInto: [{ id: 'mine-shopping', name: ' shopping ' }]
    });

    // "Shopping" is not added: the account's own list keeps its name and looks.
    expect(out.lists.map((l) => l.name)).toEqual(['Trip']);
    expect(out.merged).toEqual({ lists: 1 });
    const milk = out.tasks.find((t) => t.title === 'Milk')!;
    const tickets = out.tasks.find((t) => t.title === 'Tickets')!;
    expect(milk.task_list_id).toBe('mine-shopping');
    expect(tickets.task_list_id).toBe(out.lists[0].id);
    // Tasks and subtasks are new either way.
    expect(milk.id).not.toBe('T1');
    expect(out.subtasks[0].id).not.toBe('S1');
    expect(out.subtasks[0].task_id).toBe(milk.id);
    // Which backup tasks land on an existing list (and can meet a namesake).
    expect(out.targetExistingListIds).toEqual(['mine-shopping', null]);
  });

  it('merges nothing without a list of that name', () => {
    const out = remapPortableIds(data, {
      newId: seqIds(),
      mergeInto: [{ id: 'mine-work', name: 'Work' }]
    });
    expect(out.lists).toHaveLength(2);
    expect(out.merged).toEqual({ lists: 0 });
    expect(out.targetExistingListIds).toEqual([null, null]);
  });

  it('takes the first of two existing lists with one name', () => {
    const out = remapPortableIds(data, {
      newId: seqIds(),
      mergeInto: [
        { id: 'first', name: 'Shopping' },
        { id: 'second', name: 'SHOPPING' }
      ]
    });
    expect(out.tasks.find((t) => t.title === 'Milk')!.task_list_id).toBe('first');
  });

  it('adds no second default list to an account that has one', () => {
    const kept = remapPortableIds(data, { newId: seqIds() });
    expect(kept.lists.find((l) => l.name === 'Shopping')!.is_default).toBe(true);

    const demoted = remapPortableIds(data, { newId: seqIds(), hasDefaultList: true });
    expect(demoted.lists.every((l) => l.is_default === false)).toBe(true);
  });
});

describe('countTaskTitleCollisions (foreign backup)', () => {
  const taken = new Map<string, Set<string>>([['mine-shopping', new Set(['milk'])]]);
  const isTitleTaken = (listId: string, title: string) =>
    taken.get(listId)?.has(title.toLocaleLowerCase()) === true;

  it('counts tasks that land on an existing list next to a task of the same title', () => {
    const tasks = [
      { title: 'MILK', is_template: false }, // existing list: collides (case-insensitive)
      { title: 'Bread', is_template: false }, // existing list: free
      { title: 'Milk', is_template: false } // a list this import adds: cannot collide
    ];
    expect(
      countTaskTitleCollisions(tasks, ['mine-shopping', 'mine-shopping', null], isTitleTaken)
    ).toBe(1);
  });

  it('does not count templates of recurring tasks', () => {
    expect(
      countTaskTitleCollisions([{ title: 'Milk', is_template: true }], ['mine-shopping'], isTitleTaken)
    ).toBe(0);
  });
});

describe('account probe', () => {
  // Account-scoped fake cipher: another account's ciphertext throws, like AES-GCM.
  const cipher = (account: string) => ({
    encrypt: async (plain: string) => `${account}::${plain}`,
    decrypt: async (ciphertext: string) => {
      if (!ciphertext.startsWith(`${account}::`)) throw new Error('wrong key');
      return ciphertext.slice(account.length + 2);
    }
  });
  const A = cipher('A');
  const B = cipher('B');

  it('is readable with the key that wrote it and with no other', async () => {
    const probe = await A.encrypt(ACCOUNT_PROBE_PLAINTEXT);
    expect(await isAccountProbeReadable(A.decrypt, probe)).toBe(true);
    expect(await isAccountProbeReadable(B.decrypt, probe)).toBe(false);
  });

  it('reads a missing, damaged or foreign probe as "not this account"', async () => {
    expect(await isAccountProbeReadable(A.decrypt, undefined)).toBe(false);
    expect(await isAccountProbeReadable(A.decrypt, '')).toBe(false);
    expect(await isAccountProbeReadable(A.decrypt, 42)).toBe(false);
    // Decrypts, but is not the probe text.
    expect(await isAccountProbeReadable(A.decrypt, await A.encrypt('something else'))).toBe(false);
  });

  it('carries no user data', () => {
    expect(ACCOUNT_PROBE_PLAINTEXT).toBe('reborn-task-backup');
  });
});
