import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NoteHistoryEntry, NoteStoredLocal } from '@reborn/types';

/**
 * Regression: versions with "no changes" in a note's history (2026-12-12).
 *
 * Reported by Michał on a folder-synced note: two versions from the same
 * minute, both showing "No changes" when opened. Cause: the duplicate check
 * compared ciphertext, but AES-GCM with a fresh IV turns the same text into new
 * ciphertext on every save. An edit undone before the save (typed, then
 * deleted) re-encrypted the unchanged text, and the next snapshot stored it as
 * a new version. Reproduced on localprod.
 *
 * The mocked cipher below is non-deterministic like the real one: the same
 * text never gets the same ciphertext twice.
 */

const notes = new Map<string, NoteStoredLocal>();
let history: NoteHistoryEntry[] = [];
let encryptCount = 0;
let online = true;

vi.mock('@reborn/crypto', () => ({
  cryptoManager: {
    isInitialized: () => true,
    encryptText: async (value: string) => `iv${++encryptCount}:${value}`,
    decryptText: async (stored: string) => {
      if (stored.startsWith('bad:')) throw new Error('OperationError');
      return stored.slice(stored.indexOf(':') + 1);
    },
    encryptObject: async (value: unknown) => `obj:${JSON.stringify(value)}`,
    decryptObject: async (stored: string) => JSON.parse(stored.slice(4))
  }
}));

vi.mock('@reborn/storage', () => ({
  noteStore: {
    get: async (id: string) => notes.get(id) ?? null,
    save: async (row: NoteStoredLocal) => {
      notes.set(row.id, row);
    }
  },
  noteQueries: {},
  noteOperations: {},
  noteTagStore: { getAll: async () => [] },
  noteTagQueries: { getTagsForNote: async () => [] },
  noteHistoryStore: {
    save: async (entry: NoteHistoryEntry) => {
      history.push(entry);
    }
  },
  noteHistoryQueries: {
    // Newest first, like the real query.
    getForNote: async (noteId: string) =>
      history
        .filter((v) => v.note_id === noteId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
  },
  noteHistoryOperations: {
    saveVersion: async (entry: Omit<NoteHistoryEntry, 'id'>) => {
      const id = `v-${history.length + 1}-${entry.created_at}`;
      history.push({ ...entry, id } as NoteHistoryEntry);
      return id;
    },
    pruneVersions: async () => {},
    deleteVersion: async (id: string) => {
      const removed = history.find((v) => v.id === id);
      history = history.filter((v) => v.id !== id);
      return removed;
    }
  }
}));

vi.mock('$lib/stores/auth.store', async () => {
  const { writable } = await import('svelte/store');
  return { authStore: writable({ userId: 'user-1', isAuthenticated: true }) };
});
vi.mock('$lib/stores/connectivity.store', () => ({ checkOnline: () => online }));
vi.mock('$lib/services/note-index.svelte', () => ({
  noteIndex: { update: vi.fn(), patch: vi.fn(), remove: vi.fn(), get: () => undefined }
}));
vi.mock('$lib/services/note-link-graph.svelte', () => ({
  noteLinkGraph: { onNoteSaved: vi.fn(), onNoteRemoved: vi.fn(), clear: vi.fn() }
}));
vi.mock('$lib/services/note-nav-history.svelte', () => ({
  noteNavHistory: { remove: vi.fn(), clear: vi.fn() }
}));

const sync = vi.hoisted(() => ({
  pushNote: vi.fn(),
  pushNoteUpdate: vi.fn(),
  pushNoteMutation: vi.fn(),
  pushNoteDelete: vi.fn(),
  pushNoteRestore: vi.fn(),
  pushNoteVersion: vi.fn(),
  pullNoteVersionsForNote: vi.fn(async () => {}),
  historyDeletesNeedServer: vi.fn(() => true),
  deleteNoteVersionOnServer: vi.fn(async () => {}),
  clearNoteVersionsOnServer: vi.fn(async () => {}),
  clearAllVersionsOnServer: vi.fn(async () => {})
}));
vi.mock('./notes-sync.service', () => sync);

const { updateNote, saveVersionSnapshot, saveBaselineSnapshot, removeDuplicateVersions } =
  await import('./note.service');

const NOTE = 'note-1';

function seedNote(title: string, content: string): void {
  notes.set(NOTE, {
    id: NOTE,
    user_id: 'user-1',
    title_encrypted: `iv${++encryptCount}:${title}`,
    content_encrypted: `iv${++encryptCount}:${content}`,
    created_at: '2026-12-08T18:00:00.000Z',
    updated_at: '2026-12-08T18:55:00.000Z',
    sync_status: 'synced',
    sync_version: 1
  } as NoteStoredLocal);
}

function seedVersion(createdAt: string, title: string, content: string): void {
  history.push({
    id: `seed-${createdAt}`,
    note_id: NOTE,
    title_encrypted: title.startsWith('bad:') ? title : `iv${++encryptCount}:${title}`,
    content_encrypted: content.startsWith('bad:') ? content : `iv${++encryptCount}:${content}`,
    sync_status: 'synced',
    created_at: createdAt
  } as NoteHistoryEntry);
}

const times = () => history.map((v) => v.created_at).sort();

beforeEach(() => {
  notes.clear();
  history = [];
  online = true;
  vi.clearAllMocks();
});

describe('updateNote - the same text is not saved again', () => {
  it('leaves the stored note, its time and the sync queue alone', async () => {
    seedNote('Runbook', 'Steps');
    const before = notes.get(NOTE)!;

    await updateNote(NOTE, 'Runbook', 'Steps');

    expect(notes.get(NOTE)).toBe(before);
    expect(sync.pushNoteMutation).not.toHaveBeenCalled();
  });

  it('still saves a real change', async () => {
    seedNote('Runbook', 'Steps');
    await updateNote(NOTE, 'Runbook', 'Steps, edited');
    expect(notes.get(NOTE)!.content_encrypted).toMatch(/:Steps, edited$/);
    expect(sync.pushNoteMutation).toHaveBeenCalledTimes(1);
  });
});

describe('saveVersionSnapshot - compares text, not ciphertext', () => {
  it('skips a snapshot of the same text under new ciphertext', async () => {
    seedNote('Runbook', 'Steps');
    await saveVersionSnapshot(NOTE);
    // The same text re-encrypted, as an undone edit used to leave it.
    const row = notes.get(NOTE)!;
    notes.set(NOTE, {
      ...row,
      content_encrypted: `iv${++encryptCount}:Steps`,
      updated_at: '2026-12-08T18:57:00.000Z'
    });

    await saveVersionSnapshot(NOTE);

    expect(history).toHaveLength(1);
  });

  it('keeps a version that only renamed the note', async () => {
    seedNote('Runbook', 'Steps');
    await saveVersionSnapshot(NOTE);
    await updateNote(NOTE, 'Runbook v2', 'Steps');
    await saveVersionSnapshot(NOTE);
    expect(history).toHaveLength(2);
  });
});

describe('saveBaselineSnapshot - the same text is already a version', () => {
  it('does not add the pre-edit state when the newest version holds its text', async () => {
    seedVersion('2026-12-08T18:55:00.000Z', 'Runbook', 'Steps');
    seedNote('Runbook', 'Steps');
    await saveBaselineSnapshot(NOTE);
    expect(history).toHaveLength(1);
  });
});

describe('removeDuplicateVersions - versions already stored by older builds', () => {
  it('deletes each version that repeats the one before it and keeps the oldest of a run', async () => {
    seedVersion('2026-12-06T07:51:00.000Z', 'Runbook', 'One');
    seedVersion('2026-12-08T18:55:00.000Z', 'Runbook', 'Two');
    seedVersion('2026-12-08T18:57:00.000Z', 'Runbook', 'Two');
    seedVersion('2026-12-08T18:57:30.000Z', 'Runbook', 'Two');
    seedVersion('2026-12-09T11:46:00.000Z', 'Runbook', 'Three');

    const removed = await removeDuplicateVersions(NOTE);

    expect(removed).toBe(2);
    expect(times()).toEqual([
      '2026-12-06T07:51:00.000Z',
      '2026-12-08T18:55:00.000Z',
      '2026-12-09T11:46:00.000Z'
    ]);
    expect(sync.deleteNoteVersionOnServer).toHaveBeenCalledTimes(2);
  });

  it('keeps versions that differ in the title only, and a return to an older text', async () => {
    seedVersion('2026-12-08T18:55:00.000Z', 'Runbook', 'Two');
    seedVersion('2026-12-08T18:56:00.000Z', 'Runbook v2', 'Two');
    seedVersion('2026-12-08T18:57:00.000Z', 'Runbook v2', 'Three');
    seedVersion('2026-12-08T18:58:00.000Z', 'Runbook v2', 'Two');

    expect(await removeDuplicateVersions(NOTE)).toBe(0);
    expect(history).toHaveLength(4);
  });

  it('never deletes or compares a version that cannot be decrypted', async () => {
    seedVersion('2026-12-08T18:55:00.000Z', 'bad:x', 'bad:y');
    seedVersion('2026-12-08T18:56:00.000Z', 'bad:x', 'bad:z');
    seedVersion('2026-12-08T18:57:00.000Z', 'Runbook', 'Two');

    expect(await removeDuplicateVersions(NOTE)).toBe(0);
    expect(history).toHaveLength(3);
  });

  it('does nothing offline (the server copy would come back)', async () => {
    online = false;
    seedVersion('2026-12-08T18:55:00.000Z', 'Runbook', 'Two');
    seedVersion('2026-12-08T18:57:00.000Z', 'Runbook', 'Two');

    expect(await removeDuplicateVersions(NOTE)).toBe(0);
    expect(history).toHaveLength(2);
    expect(sync.deleteNoteVersionOnServer).not.toHaveBeenCalled();
  });

  it('puts the version back and stops when the server delete fails', async () => {
    sync.deleteNoteVersionOnServer.mockRejectedValueOnce(new Error('500'));
    seedVersion('2026-12-08T18:55:00.000Z', 'Runbook', 'Two');
    seedVersion('2026-12-08T18:57:00.000Z', 'Runbook', 'Two');
    seedVersion('2026-12-08T18:58:00.000Z', 'Runbook', 'Two');

    expect(await removeDuplicateVersions(NOTE)).toBe(0);
    expect(history).toHaveLength(3);
    expect(sync.deleteNoteVersionOnServer).toHaveBeenCalledTimes(1);
  });
});
