import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FolderEncrypted, NoteStoredLocal, TagEncrypted } from '@reborn/types';

// ── Integration test: restoring a JSON backup ──────────────────────────────
// Runs the REAL analyzeJsonBackup + apply() (prepare -> dry run -> write)
// against in-memory stores and an account-scoped fake cipher, the way
// internal-link-rewrite.integration.spec fakes the service layer (no
// IndexedDB / WebCrypto in vitest). What it pins:
//  - a backup of this account restores in place and is idempotent,
//  - the preview's numbers are the import's numbers,
//  - a backup of another account is added as new, every time,
//  - a note restored from the trash is taken out of the server's trash first.

const state = vi.hoisted(() => ({
  /** Which account's key is "loaded": ciphertext is tagged with it. */
  account: 'A',
  userId: '00000000-0000-4000-8000-00000000000a',
  /** What the auth store reports as the user id, when it is not the account id. */
  sessionUserId: null as string | null,
  notes: new Map<string, Record<string, unknown>>(),
  folders: new Map<string, Record<string, unknown>>(),
  tags: new Map<string, Record<string, unknown>>(),
  noteTags: new Map<string, Set<string>>(),
  /** Every store write, in order. */
  saves: [] as string[],
  pulls: 0,
  pushes: 0,
  untrashed: [] as string[],
  /** What the mocked folder / tag services and the title index report. */
  folderTree: [] as Array<Record<string, unknown>>,
  tagList: [] as Array<{ id: string; name: string }>,
  indexEntries: [] as Array<{ id: string; title: string; folderId: string | undefined }>
}));

vi.mock('$app/environment', () => ({ browser: true }));

vi.mock('$lib/stores/auth.store', async () => {
  const { readable } = await import('svelte/store');
  return {
    CREDENTIALS_KEY: 'reborn_auth_credentials',
    authStore: readable(null, (set) => {
      set({
        isAuthenticated: true,
        hasE2E: true,
        userId: state.sessionUserId ?? state.userId
      } as never);
    })
  };
});

vi.mock('@reborn/storage', () => {
  const table = (rows: Map<string, Record<string, unknown>>, name: string) => ({
    get: async (id: string) => rows.get(id) ?? null,
    getAll: async () => [...rows.values()],
    count: async () => rows.size,
    save: async (row: Record<string, unknown>) => {
      rows.set(row.id as string, { ...row });
      state.saves.push(`${name}:${row.id as string}`);
    }
  });
  return {
    noteStore: {
      ...table(state.notes, 'note'),
      // The metadata projection: every field but the content blob.
      getAllMeta: async () =>
        [...state.notes.values()].map((row) => {
          const meta = { ...row };
          delete meta.content_encrypted;
          return meta;
        })
    },
    folderStore: table(state.folders, 'folder'),
    tagStore: table(state.tags, 'tag'),
    noteTagStore: { save: async () => {} },
    noteTagOperations: {
      addTagToNote: async (noteId: string, tagId: string) => {
        if (!state.noteTags.has(noteId)) state.noteTags.set(noteId, new Set());
        state.noteTags.get(noteId)!.add(tagId);
      },
      removeTagFromNote: async (noteId: string, tagId: string) => {
        state.noteTags.get(noteId)?.delete(tagId);
      }
    },
    noteTagQueries: {
      getTagsForNote: async (noteId: string) => [...(state.noteTags.get(noteId) ?? [])]
    }
  };
});

vi.mock('@reborn/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reborn/crypto')>();
  // Account-scoped fake cipher: another account's ciphertext throws on
  // decrypt, like AES-GCM under the wrong master key.
  const wrap = (plain: string) => `${state.account}::${encodeURIComponent(plain)}`;
  const unwrap = (ciphertext: string) => {
    const prefix = `${state.account}::`;
    if (typeof ciphertext !== 'string' || !ciphertext.startsWith(prefix)) {
      throw new Error('decrypt failed: wrong key');
    }
    return decodeURIComponent(ciphertext.slice(prefix.length));
  };
  return {
    ...actual,
    cryptoManager: {
      isInitialized: () => true,
      encryptText: async (plain: string) => wrap(plain),
      decryptText: async (ciphertext: string) => unwrap(ciphertext),
      encryptObject: async (value: unknown) => wrap(JSON.stringify(value)),
      decryptObject: async (ciphertext: string) => JSON.parse(unwrap(ciphertext))
    },
    // Password envelope stand-in: readable with the right password only.
    encryptWithPassword: async (text: string, password: string) => ({
      salt: 'salt',
      iv: 'iv',
      data: JSON.stringify({ password, text })
    }),
    decryptWithPasswordOrPhrase: async (envelope: { data: string }, password: string) => {
      const inner = JSON.parse(envelope.data) as { password: string; text: string };
      if (inner.password !== password) throw new Error('wrong password');
      return inner.text;
    }
  };
});

vi.mock('./note.service', () => ({}));

vi.mock('./folder.service', () => ({
  getFolderTree: async () => state.folderTree
}));

vi.mock('./tag.service', () => ({
  getAllTags: async () => state.tagList
}));

vi.mock('./notes-sync.service', () => ({
  pullFromServer: async () => {
    state.pulls++;
    return true;
  },
  pushNote: () => {},
  pushPendingItems: async () => {
    state.pushes++;
  },
  pushNoteUntrashBeforeContent: (id: string) => {
    state.untrashed.push(id);
  }
}));

vi.mock('./note-index.svelte', () => ({
  noteIndex: {
    get count() {
      return state.indexEntries.length;
    },
    entries: () => state.indexEntries,
    build: async () => {},
    rebuild: async () => {},
    update: () => {}
  }
}));

import { analyzeJsonBackup, buildEncryptedBackup } from './export-import.service';
import { countBackupChanges } from '@reborn/utils';

const PASSWORD = 'correct horse battery staple';
const T0 = '2026-12-01T08:00:00.000Z';
const LATER = '2026-12-20T08:00:00.000Z';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FOLDER_WORK = id(1);
const FOLDER_SUB = id(2);
const TAG = id(10);
const NOTE_A = id(100);
const NOTE_B = id(101);
const NOTE_C = id(102);

const enc = (plain: string) => `${state.account}::${encodeURIComponent(plain)}`;
const dec = (ciphertext: unknown) => {
  const text = String(ciphertext);
  return decodeURIComponent(text.slice(text.indexOf('::') + 2));
};

function seedFolder(fid: string, name: string, parent_id?: string): void {
  const row: FolderEncrypted = {
    id: fid,
    user_id: state.userId,
    parent_id,
    name_encrypted: enc(name),
    order_index: 0,
    is_archived: false,
    created_at: T0,
    updated_at: T0,
    sync_status: 'synced',
    sync_version: 1
  };
  state.folders.set(fid, row as unknown as Record<string, unknown>);
}

function seedTag(tid: string, name: string): void {
  const row: TagEncrypted = {
    id: tid,
    user_id: state.userId,
    name_encrypted: enc(name),
    created_at: T0,
    updated_at: T0,
    sync_status: 'synced',
    sync_version: 1
  };
  state.tags.set(tid, row as unknown as Record<string, unknown>);
}

function seedNote(
  nid: string,
  title: string,
  content: string,
  extra: { folder_id?: string; tags?: string[] } = {}
): void {
  const row: NoteStoredLocal = {
    id: nid,
    user_id: state.userId,
    folder_id: extra.folder_id,
    title_encrypted: enc(title),
    content_encrypted: enc(content),
    metadata_encrypted: enc(
      JSON.stringify({ is_pinned: false, is_starred: false, tags: extra.tags ?? [] })
    ),
    is_archived: false,
    is_pinned: false,
    is_starred: false,
    created_at: T0,
    updated_at: T0,
    sync_status: 'synced',
    sync_version: 3
  };
  state.notes.set(nid, row as unknown as Record<string, unknown>);
  if (extra.tags?.length) state.noteTags.set(nid, new Set(extra.tags));
}

/** Two folders, one tag, three notes - then a portable backup of it all. */
async function seedAccountAndBackUp(): Promise<string> {
  seedFolder(FOLDER_WORK, 'Work');
  seedFolder(FOLDER_SUB, 'Projects', FOLDER_WORK);
  seedTag(TAG, 'urgent');
  seedNote(NOTE_A, 'Plan', 'the plan', { folder_id: FOLDER_WORK, tags: [TAG] });
  seedNote(NOTE_B, 'Ideas', 'some ideas', { folder_id: FOLDER_SUB });
  seedNote(NOTE_C, 'Inbox', 'loose note');
  const { blob } = await buildEncryptedBackup(PASSWORD);
  return blob.text();
}

const note = (nid: string) => state.notes.get(nid) as unknown as NoteStoredLocal | undefined;

function editNote(nid: string, change: Partial<NoteStoredLocal>): void {
  state.notes.set(nid, { ...state.notes.get(nid)!, ...change } as Record<string, unknown>);
}

/** Switch to a different account on an empty device. */
function switchToAccountB(): void {
  state.account = 'B';
  state.userId = '00000000-0000-4000-8000-00000000000b';
  state.notes.clear();
  state.folders.clear();
  state.tags.clear();
  state.noteTags.clear();
}

beforeEach(() => {
  state.account = 'A';
  state.userId = '00000000-0000-4000-8000-00000000000a';
  state.sessionUserId = null;
  state.notes.clear();
  state.folders.clear();
  state.tags.clear();
  state.noteTags.clear();
  state.saves.length = 0;
  state.pulls = 0;
  state.pushes = 0;
  state.untrashed.length = 0;
  state.folderTree = [];
  state.tagList = [];
  state.indexEntries = [];
});

describe('restoring a backup of this account', () => {
  it('importing it over the same data changes nothing', async () => {
    const raw = await seedAccountAndBackUp();
    state.saves.length = 0;

    const plan = await analyzeJsonBackup(raw, PASSWORD);

    expect(plan.ownership).toBe('same');
    expect(countBackupChanges(plan.counts.keep)).toBe(0);
    expect(plan.counts.keep.unchanged).toBe(6);
    expect(plan.counts.keep.newerLocal).toBe(0);
    expect(plan.invalid).toBe(0);
    // The preview writes nothing.
    expect(state.saves).toEqual([]);

    const result = await plan.apply();

    expect(state.saves).toEqual([]);
    expect(result).toMatchObject({ notes: 0, folders: 0, tags: 0, skipped: 6, errors: [] });
  });

  it('brings back only what was deleted, and a second import is a no-op', async () => {
    const raw = await seedAccountAndBackUp();
    // One note deleted for good, one moved to the trash (which bumps its time).
    state.notes.delete(NOTE_A);
    editNote(NOTE_B, { is_archived: true, updated_at: LATER });
    state.saves.length = 0;

    const plan = await analyzeJsonBackup(raw, PASSWORD);

    expect(plan.ownership).toBe('same');
    expect(plan.counts.keep.added).toEqual({ notes: 1, folders: 0, tags: 0 });
    expect(plan.counts.keep.restoredFromTrash).toBe(1);
    expect(plan.counts.keep.unchanged).toBe(4);
    expect(state.saves).toEqual([]);

    const result = await plan.apply();

    // Exactly the two notes were written - same ids, nothing else touched.
    expect(state.saves.sort()).toEqual([`note:${NOTE_A}`, `note:${NOTE_B}`].sort());
    expect(result.notes).toBe(2);
    expect(result.restoredFromTrash).toBe(1);
    expect(result.skipped).toBe(4);
    expect(state.notes.size).toBe(3);
    expect(dec(note(NOTE_A)!.title_encrypted)).toBe('Plan');
    expect(note(NOTE_A)!.folder_id).toBe(FOLDER_WORK);
    expect([...state.noteTags.get(NOTE_A)!]).toEqual([TAG]);
    expect(note(NOTE_B)!.is_archived).toBe(false);
    expect(note(NOTE_A)!.sync_status).toBe('pending');

    // The numbers of the preview are the numbers of the import.
    expect(result.notes + result.folders + result.tags + result.relinkedToFolder).toBe(
      countBackupChanges(plan.counts.keep)
    );

    // Second import of the same file: nothing to do, nothing written.
    state.saves.length = 0;
    const again = await analyzeJsonBackup(raw, PASSWORD);
    expect(countBackupChanges(again.counts.keep)).toBe(0);
    expect(again.counts.keep.newerLocal).toBe(0);
    await again.apply();
    expect(state.saves).toEqual([]);
    expect(state.notes.size).toBe(3);
  });

  it('counts a note that comes back next to one written again under the same title', async () => {
    const raw = await seedAccountAndBackUp();
    // "Plan" deleted for good and written again (or re-created by folder sync
    // from its file); "Inbox" deleted for good only.
    state.notes.delete(NOTE_A);
    state.notes.delete(NOTE_C);
    const planAgain = id(300);
    seedNote(planAgain, 'plan', 'written again', { folder_id: FOLDER_WORK });
    state.indexEntries = [
      { id: planAgain, title: 'plan', folderId: FOLDER_WORK },
      { id: NOTE_B, title: 'Ideas', folderId: FOLDER_SUB },
      // A namesake in another folder is not a duplicate of the root note.
      { id: id(301), title: 'Inbox', folderId: FOLDER_SUB }
    ];
    state.saves.length = 0;

    const plan = await analyzeJsonBackup(raw, PASSWORD);

    expect(plan.ownership).toBe('same');
    expect(plan.counts.keep.added).toEqual({ notes: 2, folders: 0, tags: 0 });
    expect(plan.collisions).toEqual({ notes: 1 });
    // The preview writes nothing.
    expect(state.saves).toEqual([]);

    await plan.apply();

    // Both stay: the same title does not mean the same text.
    expect(dec(note(NOTE_A)!.title_encrypted)).toBe('Plan');
    expect(dec(note(planAgain)!.title_encrypted)).toBe('plan');
  });

  it('counts no duplicates when nothing comes back next to a namesake', async () => {
    const raw = await seedAccountAndBackUp();
    state.notes.delete(NOTE_A);
    state.indexEntries = [
      { id: NOTE_B, title: 'Ideas', folderId: FOLDER_SUB },
      { id: NOTE_C, title: 'Inbox', folderId: undefined }
    ];

    const plan = await analyzeJsonBackup(raw, PASSWORD);

    expect(plan.counts.keep.added.notes).toBe(1);
    expect(plan.collisions).toEqual({ notes: 0 });
  });

  it('works in a session opened through re/task, whose stored id is a placeholder', async () => {
    // Both apps share the stored credentials on one origin. re/task writes the
    // constant 'currentUser' as their `id` and keeps the account id in
    // `user_profile.id`; re/notes reads `id`. Every row of the backup used to
    // fail the UUID check on `user_id` and the preview said "damaged: all".
    const raw = await seedAccountAndBackUp();
    state.notes.delete(NOTE_A);
    state.saves.length = 0;
    state.sessionUserId = 'currentUser';
    vi.stubGlobal('localStorage', {
      getItem: (key: string) =>
        key === 'reborn_auth_credentials'
          ? JSON.stringify({ id: 'currentUser', user_profile: { id: state.userId, username: 'a' } })
          : null
    });
    try {
      const plan = await analyzeJsonBackup(raw, PASSWORD);

      expect(plan.invalid).toBe(0);
      expect(plan.ownership).toBe('same');
      expect(plan.counts.keep.added).toEqual({ notes: 1, folders: 0, tags: 0 });

      const result = await plan.apply();

      expect(result.errors).toEqual([]);
      expect(state.saves).toEqual([`note:${NOTE_A}`]);
      // The row carries the account id, not the placeholder.
      expect(note(NOTE_A)!.user_id).toBe(state.userId);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('takes a restored note out of the server trash before its content is pushed', async () => {
    const raw = await seedAccountAndBackUp();
    // In the trash here and on the server (sync_version 3 = the server has it).
    editNote(NOTE_B, { is_archived: true, updated_at: LATER });
    // In the trash here only: never reached the server.
    editNote(NOTE_C, { is_archived: true, updated_at: LATER, sync_version: 0 });

    const plan = await analyzeJsonBackup(raw, PASSWORD);
    expect(state.untrashed).toEqual([]);
    await plan.apply();

    expect(state.untrashed).toEqual([NOTE_B]);
    expect(state.pushes).toBe(1);
    expect(note(NOTE_B)!.is_archived).toBe(false);
    expect(note(NOTE_C)!.is_archived).toBe(false);
  });

  it('keeps an edit made after the backup, and says how many there are', async () => {
    const raw = await seedAccountAndBackUp();
    editNote(NOTE_A, { content_encrypted: enc('the plan, improved'), updated_at: LATER });
    state.saves.length = 0;

    const plan = await analyzeJsonBackup(raw, PASSWORD);

    expect(plan.counts.keep.newerLocal).toBe(1);
    expect(plan.counts.keep.keptNewer).toBe(1);
    expect(countBackupChanges(plan.counts.keep)).toBe(0);
    // The other answer, computed in the same pass:
    expect(plan.counts.restore.replaced).toBe(1);
    expect(countBackupChanges(plan.counts.restore)).toBe(1);

    await plan.apply();

    expect(state.saves).toEqual([]);
    expect(dec(note(NOTE_A)!.content_encrypted)).toBe('the plan, improved');
  });

  it('restores the backup version of such an edit when asked to', async () => {
    const raw = await seedAccountAndBackUp();
    editNote(NOTE_A, { content_encrypted: enc('the plan, ruined'), updated_at: LATER });
    state.noteTags.set(NOTE_A, new Set()); // the tag was removed after the backup too
    state.saves.length = 0;

    const plan = await analyzeJsonBackup(raw, PASSWORD);
    const result = await plan.apply({ newerLocal: 'restore' });

    expect(state.saves).toEqual([`note:${NOTE_A}`]);
    expect(result.notes).toBe(plan.counts.restore.replaced);
    expect(dec(note(NOTE_A)!.content_encrypted)).toBe('the plan');
    expect([...state.noteTags.get(NOTE_A)!]).toEqual([TAG]);

    // What was just restored is not "newer" on the next import.
    const again = await analyzeJsonBackup(raw, PASSWORD);
    expect(again.counts.keep.newerLocal).toBe(0);
    expect(countBackupChanges(again.counts.restore)).toBe(0);
  });

  it('a note edited and then trashed comes back with its newer text', async () => {
    const raw = await seedAccountAndBackUp();
    editNote(NOTE_A, {
      content_encrypted: enc('edited before it was trashed'),
      is_archived: true,
      updated_at: LATER
    });

    const plan = await analyzeJsonBackup(raw, PASSWORD);
    expect(plan.counts.keep.restoredFromTrash).toBe(1);
    expect(plan.counts.keep.newerLocal).toBe(1);
    await plan.apply();

    expect(note(NOTE_A)!.is_archived).toBe(false);
    expect(dec(note(NOTE_A)!.content_encrypted)).toBe('edited before it was trashed');
    expect(state.untrashed).toEqual([NOTE_A]);
  });

  it('a touched note with the same text is not an edit', async () => {
    const raw = await seedAccountAndBackUp();
    // Same text re-encrypted (a new IV) and a newer timestamp: what the import
    // itself leaves behind on every item it restores.
    editNote(NOTE_C, { content_encrypted: enc('loose note'), updated_at: LATER });

    const plan = await analyzeJsonBackup(raw, PASSWORD);

    expect(plan.counts.keep.newerLocal).toBe(0);
    expect(plan.counts.keep.unchanged).toBe(6);
  });

  it('a deleted folder returns and its notes go back into it', async () => {
    const raw = await seedAccountAndBackUp();
    // Deleting a folder removes it and clears the link on its notes.
    state.folders.delete(FOLDER_SUB);
    editNote(NOTE_B, { folder_id: undefined, updated_at: LATER });

    const plan = await analyzeJsonBackup(raw, PASSWORD);
    expect(plan.counts.keep.added.folders).toBe(1);
    expect(plan.counts.keep.relinked).toBe(1);
    const result = await plan.apply();

    expect(result.folders).toBe(1);
    expect(result.relinkedToFolder).toBe(1);
    expect(state.folders.has(FOLDER_SUB)).toBe(true);
    expect(note(NOTE_B)!.folder_id).toBe(FOLDER_SUB);
    // Only the link was restored; the text is the device's.
    expect(dec(note(NOTE_B)!.content_encrypted)).toBe('some ideas');
  });

  it('is recognised on an empty device too: ids are kept, nothing is doubled later', async () => {
    const raw = await seedAccountAndBackUp();
    // A new device of the same account, before its first pull brought data.
    state.notes.clear();
    state.folders.clear();
    state.tags.clear();
    state.noteTags.clear();

    const plan = await analyzeJsonBackup(raw, PASSWORD);

    expect(plan.ownership).toBe('same');
    expect(plan.counts.keep.added).toEqual({ notes: 3, folders: 2, tags: 1 });
    await plan.apply();
    expect([...state.notes.keys()].sort()).toEqual([NOTE_A, NOTE_B, NOTE_C]);
    expect([...state.folders.keys()].sort()).toEqual([FOLDER_WORK, FOLDER_SUB]);
  });

  it('a backup made before the probe existed is recognised by a shared id', async () => {
    const raw = await seedAccountAndBackUp();
    const envelope = JSON.parse(raw);
    const inner = JSON.parse(envelope.data);
    const payload = JSON.parse(inner.text);
    delete payload.account_probe;
    envelope.data = JSON.stringify({ ...inner, text: JSON.stringify(payload) });
    state.notes.delete(NOTE_A);

    const plan = await analyzeJsonBackup(JSON.stringify(envelope), PASSWORD);

    expect(plan.ownership).toBe('same');
    expect(plan.counts.keep.added.notes).toBe(1);
    await plan.apply();
    expect(state.notes.has(NOTE_A)).toBe(true);
    expect(state.notes.size).toBe(3);
  });

  it('brings the device up to date with the account before comparing', async () => {
    const raw = await seedAccountAndBackUp();
    expect(state.pulls).toBe(0);
    await analyzeJsonBackup(raw, PASSWORD);
    expect(state.pulls).toBe(1);
  });

  it('restores an account-key (version 1) backup in place too', async () => {
    await seedAccountAndBackUp();
    const raw = JSON.stringify({
      version: 1,
      data: {
        notes: [...state.notes.values()],
        folders: [...state.folders.values()],
        tags: [...state.tags.values()]
      }
    });
    state.notes.delete(NOTE_C);
    state.saves.length = 0;

    const plan = await analyzeJsonBackup(raw);

    expect(plan.ownership).toBe('same');
    expect(plan.counts.keep.added.notes).toBe(1);
    expect(plan.counts.keep.unchanged).toBe(5);
    await plan.apply();
    expect(state.saves).toEqual([`note:${NOTE_C}`]);
  });

  it('rejects a wrong password before anything else happens', async () => {
    const raw = await seedAccountAndBackUp();
    vi.doMock('$lib/stores/i18n.store', async () => {
      const { readable } = await import('svelte/store');
      return { t: readable((key: string) => key) };
    });
    await expect(analyzeJsonBackup(raw, 'not the password')).rejects.toThrow(
      'settings_page.export_import.import_invalid_password'
    );
    expect(state.pulls).toBe(0);
  });
});

describe('importing a backup of another account', () => {
  it('adds everything under new ids and says so; a second import adds it all again', async () => {
    const raw = await seedAccountAndBackUp();
    switchToAccountB();

    const plan = await analyzeJsonBackup(raw, PASSWORD);

    expect(plan.ownership).toBe('foreign');
    expect(plan.counts.keep.added).toEqual({ notes: 3, folders: 2, tags: 1 });
    expect(plan.merged).toEqual({ folders: 0, tags: 0 });
    expect(plan.collisions).toEqual({ notes: 0 });

    await plan.apply();

    expect(state.notes.size).toBe(3);
    // None of the source account's ids is reused (the server would refuse them).
    for (const sourceId of [NOTE_A, NOTE_B, NOTE_C]) expect(state.notes.has(sourceId)).toBe(false);
    for (const sourceId of [FOLDER_WORK, FOLDER_SUB]) {
      expect(state.folders.has(sourceId)).toBe(false);
    }
    // Readable with account B's key, owned by B.
    const titles = [...state.notes.values()].map((row) => dec(row.title_encrypted)).sort();
    expect(titles).toEqual(['Ideas', 'Inbox', 'Plan']);
    expect([...state.notes.values()].every((row) => row.user_id === state.userId)).toBe(true);
    expect(
      [...state.notes.values()].every((row) => String(row.title_encrypted).startsWith('B::'))
    ).toBe(true);

    // The same file again is still foreign: it is added once more.
    const again = await analyzeJsonBackup(raw, PASSWORD);
    expect(again.ownership).toBe('foreign');
    await again.apply();
    expect(state.notes.size).toBe(6);
  });

  it('merges folders and tags by name and counts the notes that will be doubled', async () => {
    const raw = await seedAccountAndBackUp();
    switchToAccountB();
    // Account B already has a "work" folder with a note called "plan", and a tag "URGENT".
    const bWork = id(900);
    const bTag = id(901);
    const bNote = id(902);
    seedFolder(bWork, 'work');
    seedTag(bTag, 'URGENT');
    seedNote(bNote, 'plan', 'B has its own plan', { folder_id: bWork });
    state.folderTree = [{ id: bWork, name: 'work', parent_id: undefined, children: [] }];
    state.tagList = [{ id: bTag, name: 'URGENT' }];
    state.indexEntries = [{ id: bNote, title: 'plan', folderId: bWork }];
    state.saves.length = 0;

    const plan = await analyzeJsonBackup(raw, PASSWORD);

    expect(plan.ownership).toBe('foreign');
    expect(plan.merged).toEqual({ folders: 1, tags: 1 });
    // "Projects" is new; "Work" and "urgent" are merged and not written.
    expect(plan.counts.keep.added).toEqual({ notes: 3, folders: 1, tags: 0 });
    // "Plan" lands next to B's "plan" in the merged folder.
    expect(plan.collisions).toEqual({ notes: 1 });

    await plan.apply();

    // B's folder and tag are untouched (name and case stay local).
    expect(state.saves.some((entry) => entry === `folder:${bWork}`)).toBe(false);
    expect(state.saves.some((entry) => entry === `tag:${bTag}`)).toBe(false);
    expect(dec(state.folders.get(bWork)!.name_encrypted)).toBe('work');
    // The imported "Plan" sits in B's folder with B's tag; B's own note is intact.
    const imported = [...state.notes.values()].find((row) => dec(row.title_encrypted) === 'Plan')!;
    expect(imported.folder_id).toBe(bWork);
    expect([...state.noteTags.get(imported.id as string)!]).toEqual([bTag]);
    expect(dec(note(bNote)!.content_encrypted)).toBe('B has its own plan');
    expect(state.notes.size).toBe(4);
    // The new subfolder hangs under the existing folder.
    const projects = [...state.folders.values()].find(
      (row) => dec(row.name_encrypted) === 'Projects'
    )!;
    expect(projects.parent_id).toBe(bWork);
  });

  it('refuses an account-key backup of another account', async () => {
    await seedAccountAndBackUp();
    const raw = JSON.stringify({
      version: 1,
      data: {
        notes: [...state.notes.values()],
        folders: [...state.folders.values()],
        tags: [...state.tags.values()]
      }
    });
    switchToAccountB();
    vi.doMock('$lib/stores/i18n.store', async () => {
      const { readable } = await import('svelte/store');
      return { t: readable((key: string) => key) };
    });

    await expect(analyzeJsonBackup(raw)).rejects.toThrow(
      'settings_page.export_import.import_cross_account_error'
    );
    expect(state.notes.size).toBe(0);
  });
});
