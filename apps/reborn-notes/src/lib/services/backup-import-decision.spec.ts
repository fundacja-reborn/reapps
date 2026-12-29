import { describe, it, expect } from 'vitest';
import {
  compareTimestamps,
  countBackupChanges,
  countTitleCollisions,
  decideBackupEntity,
  emptyBackupImportCounts,
  needsContentComparison,
  sameFolderContent,
  sameNoteContent,
  sameTagContent,
  tallyBackupDecision,
  writesBackupVersion,
  type BackupDecisionContext,
  type BackupEntityState
} from './backup-import-decision';

const OLD = '2026-12-01T10:00:00.000Z';
const MID = '2026-12-10T10:00:00.000Z';
const NEW = '2026-12-20T10:00:00.000Z';

const keep = (extra: Partial<BackupDecisionContext> = {}): BackupDecisionContext => ({
  newerLocal: 'keep',
  ...extra
});
const restore = (extra: Partial<BackupDecisionContext> = {}): BackupDecisionContext => ({
  newerLocal: 'restore',
  ...extra
});

const state = (updated_at: string, extra: Partial<BackupEntityState> = {}): BackupEntityState => ({
  updated_at,
  ...extra
});

describe('compareTimestamps', () => {
  it('orders instants, not spellings', () => {
    expect(compareTimestamps(OLD, NEW)).toBeLessThan(0);
    expect(compareTimestamps(NEW, OLD)).toBeGreaterThan(0);
    expect(compareTimestamps('2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00Z')).toBe(0);
    expect(compareTimestamps('2026-12-01T11:00:00+01:00', '2026-12-01T10:00:00Z')).toBe(0);
  });

  it('falls back to the text when a value is not a date', () => {
    expect(compareTimestamps('a', 'b')).toBeLessThan(0);
    expect(compareTimestamps('b', 'b')).toBe(0);
  });
});

describe('needsContentComparison', () => {
  it('is false for a missing device copy and for the same version', () => {
    expect(needsContentComparison(null, state(MID))).toBe(false);
    expect(needsContentComparison(undefined, state(MID))).toBe(false);
    expect(needsContentComparison(state(MID), state(MID))).toBe(false);
  });

  it('is true whenever the two versions differ in time, either way', () => {
    expect(needsContentComparison(state(NEW), state(MID))).toBe(true);
    expect(needsContentComparison(state(OLD), state(MID))).toBe(true);
  });
});

describe('decideBackupEntity - restoring a backup of the same account', () => {
  it('adds what is not on the device', () => {
    expect(decideBackupEntity(null, state(MID), keep())).toEqual({
      action: 'add',
      newerLocal: false
    });
    expect(decideBackupEntity(undefined, state(MID), restore()).action).toBe('add');
  });

  it('leaves the same version alone - importing the same file twice changes nothing', () => {
    expect(decideBackupEntity(state(MID), state(MID), keep())).toEqual({
      action: 'unchanged',
      newerLocal: false
    });
    // The same version reads the same by definition, whatever the caller says.
    expect(
      decideBackupEntity(state(MID), state(MID), restore({ contentDiffers: true })).action
    ).toBe('unchanged');
  });

  it('updates a device copy that is older and different', () => {
    expect(decideBackupEntity(state(OLD), state(MID), keep({ contentDiffers: true }))).toEqual({
      action: 'update',
      newerLocal: false
    });
  });

  it('leaves an older copy with the same content alone (same version, pulled on another device)', () => {
    expect(decideBackupEntity(state(OLD), state(MID), keep({ contentDiffers: false })).action).toBe(
      'unchanged'
    );
  });

  it('an older note whose only difference is the folder takes the folder of the backup', () => {
    expect(
      decideBackupEntity(
        state(OLD, { folder_id: 'a' }),
        state(MID, { folder_id: 'b' }),
        keep({ contentDiffers: false })
      ).action
    ).toBe('update');
  });

  it('a newer copy with the same content is unchanged (touched, re-imported, not edited)', () => {
    // The import stamps restored items with the current time, so after a
    // restore they are all "newer" than the file they came from.
    expect(decideBackupEntity(state(NEW), state(MID), keep({ contentDiffers: false }))).toEqual({
      action: 'unchanged',
      newerLocal: false
    });
    expect(
      decideBackupEntity(state(NEW), state(MID), restore({ contentDiffers: false })).action
    ).toBe('unchanged');
  });

  it('keeps a newer and different copy by default', () => {
    expect(decideBackupEntity(state(NEW), state(MID), keep({ contentDiffers: true }))).toEqual({
      action: 'keep',
      newerLocal: true
    });
  });

  it('replaces a newer and different copy when the user asks for the backup versions', () => {
    expect(decideBackupEntity(state(NEW), state(MID), restore({ contentDiffers: true }))).toEqual({
      action: 'replace',
      newerLocal: true
    });
  });

  it('a newer note moved to another folder counts as different', () => {
    const existing = state(NEW, { folder_id: 'elsewhere' });
    const incoming = state(MID, { folder_id: 'original' });
    // The original folder is still there (not part of what this import brings
    // back), so this is a deliberate move.
    const ctx = { contentDiffers: false, restoredOrCreatedFolderIds: new Set<string>() };
    expect(decideBackupEntity(existing, incoming, keep(ctx))).toEqual({
      action: 'keep',
      newerLocal: true
    });
    expect(decideBackupEntity(existing, incoming, restore(ctx)).action).toBe('replace');
  });
});

describe('decideBackupEntity - the trash', () => {
  const trashed = (updated_at: string, extra: Partial<BackupEntityState> = {}) =>
    state(updated_at, { is_archived: true, ...extra });

  it('restores an item that is in the trash here and active in the backup', () => {
    // Trashing bumps the timestamp, so the trashed copy is "newer" - the
    // backup still decides about the trash.
    expect(decideBackupEntity(trashed(NEW), state(MID), keep({ contentDiffers: false }))).toEqual({
      action: 'restore',
      newerLocal: false
    });
    expect(
      decideBackupEntity(trashed(OLD), state(MID), keep({ contentDiffers: true })).action
    ).toBe('restore');
    expect(decideBackupEntity(trashed(MID), state(MID), keep()).action).toBe('restore');
  });

  it('treats a missing or null trash flag in the backup as active', () => {
    expect(
      decideBackupEntity(trashed(NEW), state(MID, { is_archived: undefined }), keep()).action
    ).toBe('restore');
    expect(decideBackupEntity(trashed(NEW), state(MID, { is_archived: null }), keep()).action).toBe(
      'restore'
    );
  });

  it('takes a trashed note out of the trash with its newer text when that text was edited after the backup', () => {
    // Edited at noon, trashed in the evening, backup from the morning: the
    // note comes back as it was when it was trashed.
    expect(decideBackupEntity(trashed(NEW), state(MID), keep({ contentDiffers: true }))).toEqual({
      action: 'untrash',
      newerLocal: true
    });
  });

  it('gives the backup text to such a note when the user asks for the backup versions', () => {
    expect(decideBackupEntity(trashed(NEW), state(MID), restore({ contentDiffers: true }))).toEqual(
      {
        action: 'restore',
        newerLocal: true
      }
    );
  });

  it('never moves an active item into the trash', () => {
    // Local active, backup trashed: no decision ever restores the trash flag
    // (the write keeps the item active); here the content rule applies alone.
    expect(
      decideBackupEntity(state(NEW), trashed(MID), keep({ contentDiffers: false })).action
    ).toBe('unchanged');
    expect(decideBackupEntity(state(MID), trashed(MID), keep()).action).toBe('unchanged');
    expect(
      decideBackupEntity(state(OLD), trashed(MID), keep({ contentDiffers: false })).action
    ).toBe('unchanged');
  });

  it('both in the trash: only the content rule applies', () => {
    expect(decideBackupEntity(trashed(MID), trashed(MID), keep()).action).toBe('unchanged');
    expect(
      decideBackupEntity(trashed(OLD), trashed(MID), keep({ contentDiffers: true })).action
    ).toBe('update');
  });

  it('a device copy without the trash flag is not in the trash', () => {
    expect(
      decideBackupEntity(state(MID, { is_archived: undefined }), state(MID), keep()).action
    ).toBe('unchanged');
  });
});

describe('decideBackupEntity - re-linking a note to a folder that returns', () => {
  const returning = new Set(['folder-A']);

  it('re-links a newer note that sits at the root because its folder was deleted', () => {
    // deleteFolder clears folder_id on every child and bumps updated_at.
    expect(
      decideBackupEntity(
        state(NEW, { folder_id: undefined }),
        state(MID, { folder_id: 'folder-A' }),
        keep({ contentDiffers: false, restoredOrCreatedFolderIds: returning })
      )
    ).toEqual({ action: 'relink', newerLocal: false });
  });

  it('re-links the same version too (folder deleted on another device, timestamp untouched)', () => {
    expect(
      decideBackupEntity(
        state(MID, { folder_id: null }),
        state(MID, { folder_id: 'folder-A' }),
        keep({ restoredOrCreatedFolderIds: returning })
      ).action
    ).toBe('relink');
  });

  it('keeps the newer text of a re-linked note and counts it among the newer ones', () => {
    expect(
      decideBackupEntity(
        state(NEW, { folder_id: undefined }),
        state(MID, { folder_id: 'folder-A' }),
        keep({ contentDiffers: true, restoredOrCreatedFolderIds: returning })
      )
    ).toEqual({ action: 'relink', newerLocal: true });
  });

  it('replaces such a note instead when the user asks for the backup versions', () => {
    expect(
      decideBackupEntity(
        state(NEW, { folder_id: undefined }),
        state(MID, { folder_id: 'folder-A' }),
        restore({ contentDiffers: true, restoredOrCreatedFolderIds: returning })
      ).action
    ).toBe('replace');
  });

  it('with the backup versions requested, a note that only lost its folder is still just re-linked', () => {
    expect(
      decideBackupEntity(
        state(NEW, { folder_id: undefined }),
        state(MID, { folder_id: 'folder-A' }),
        restore({ contentDiffers: false, restoredOrCreatedFolderIds: returning })
      )
    ).toEqual({ action: 'relink', newerLocal: false });
  });

  it('does nothing when the folder already matches', () => {
    expect(
      decideBackupEntity(
        state(NEW, { folder_id: 'folder-A' }),
        state(MID, { folder_id: 'folder-A' }),
        keep({ contentDiffers: false, restoredOrCreatedFolderIds: returning })
      ).action
    ).toBe('unchanged');
  });

  it('does not re-link into a folder that is not coming back (a deliberate move into a living folder)', () => {
    expect(
      decideBackupEntity(
        state(NEW, { folder_id: 'folder-B' }),
        state(MID, { folder_id: 'folder-A' }),
        keep({ contentDiffers: false, restoredOrCreatedFolderIds: new Set(['folder-other']) })
      ).action
    ).toBe('keep');
  });

  it('has no anchor to re-link to when the backup note has no folder', () => {
    expect(
      decideBackupEntity(
        state(NEW, { folder_id: 'folder-B' }),
        state(MID, { folder_id: undefined }),
        keep({ contentDiffers: false, restoredOrCreatedFolderIds: returning })
      ).action
    ).toBe('keep');
  });

  it('leaves re-linking to the full restore when the note is in the trash', () => {
    expect(
      decideBackupEntity(
        state(NEW, { folder_id: undefined, is_archived: true }),
        state(MID, { folder_id: 'folder-A' }),
        keep({ contentDiffers: false, restoredOrCreatedFolderIds: returning })
      ).action
    ).toBe('restore');
  });

  it('a brand new note is added, not re-linked', () => {
    expect(
      decideBackupEntity(
        null,
        state(MID, { folder_id: 'folder-A' }),
        keep({ restoredOrCreatedFolderIds: returning })
      ).action
    ).toBe('add');
  });
});

describe('tallying and totals', () => {
  it('counts each decision in its bucket and the newer group apart', () => {
    const counts = emptyBackupImportCounts();
    tallyBackupDecision(counts, 'notes', { action: 'add', newerLocal: false });
    tallyBackupDecision(counts, 'folders', { action: 'add', newerLocal: false });
    tallyBackupDecision(counts, 'tags', { action: 'add', newerLocal: false });
    tallyBackupDecision(counts, 'notes', { action: 'update', newerLocal: false });
    tallyBackupDecision(counts, 'notes', { action: 'restore', newerLocal: false });
    tallyBackupDecision(counts, 'notes', { action: 'untrash', newerLocal: true });
    tallyBackupDecision(counts, 'notes', { action: 'relink', newerLocal: false });
    tallyBackupDecision(counts, 'notes', { action: 'replace', newerLocal: true });
    tallyBackupDecision(counts, 'notes', { action: 'keep', newerLocal: true });
    tallyBackupDecision(counts, 'notes', { action: 'unchanged', newerLocal: false });

    expect(counts).toEqual({
      added: { notes: 1, folders: 1, tags: 1 },
      updated: 1,
      restoredFromTrash: 2,
      relinked: 1,
      replaced: 1,
      keptNewer: 1,
      unchanged: 1,
      newerLocal: 3
    });
    // Everything that writes: 3 added + updated + 2 from the trash + relinked + replaced.
    expect(countBackupChanges(counts)).toBe(8);
  });

  it('an import that only keeps and leaves alone changes nothing', () => {
    const counts = emptyBackupImportCounts();
    tallyBackupDecision(counts, 'notes', { action: 'keep', newerLocal: true });
    tallyBackupDecision(counts, 'notes', { action: 'unchanged', newerLocal: false });
    expect(countBackupChanges(counts)).toBe(0);
  });

  it('writesBackupVersion names the actions that save the backup version', () => {
    expect(
      ['add', 'update', 'restore', 'replace'].every((a) => writesBackupVersion(a as never))
    ).toBe(true);
    expect(
      ['untrash', 'relink', 'keep', 'unchanged'].some((a) => writesBackupVersion(a as never))
    ).toBe(false);
  });
});

describe('countTitleCollisions (foreign backup)', () => {
  const taken = new Map<string, Set<string>>([
    ['root', new Set(['inbox'])],
    ['work', new Set(['plan'])]
  ]);
  const isTitleTaken = (folderId: string | undefined, title: string) =>
    taken.get(folderId ?? 'root')?.has(title.toLowerCase()) === true;

  it('counts notes that land next to a note of the same title', () => {
    const notes = [
      { title: 'Plan' }, // into the existing folder "work": collides
      { title: 'INBOX' }, // at the root: collides (case-insensitive)
      { title: 'Plan' }, // into a folder this import creates: cannot collide
      { title: 'Fresh' } // at the root: free
    ];
    const targets: (string | undefined | null)[] = ['work', undefined, null, undefined];
    expect(countTitleCollisions(notes, (i) => targets[i], isTitleTaken)).toBe(2);
  });

  it('does not count notes that arrive in the trash', () => {
    expect(
      countTitleCollisions([{ title: 'Plan', is_archived: true }], () => 'work', isTitleTaken)
    ).toBe(0);
  });
});

describe('content comparators', () => {
  const note = {
    title: 'Title',
    content: 'body',
    is_pinned: false,
    is_starred: true,
    tags: ['a', 'b'],
    color: 'red',
    periodic: { kind: 'daily', anchor: '2026-12-29' }
  };

  it('a note equals itself whatever the order of tags and metadata keys', () => {
    expect(
      sameNoteContent(note, {
        ...note,
        tags: ['b', 'a'],
        periodic: { anchor: '2026-12-29', kind: 'daily' }
      })
    ).toBe(true);
  });

  it('missing flags and collections read as off / empty', () => {
    expect(
      sameNoteContent(
        { title: 'T', content: 'c' },
        { title: 'T', content: 'c', is_pinned: false, is_starred: false, tags: [] }
      )
    ).toBe(true);
  });

  it('an empty title is the same as its exported form', () => {
    expect(sameNoteContent({ title: '', content: 'c' }, { title: 'Untitled', content: 'c' })).toBe(
      true
    );
  });

  it.each([
    ['title', { title: 'Other' }],
    ['content', { content: 'body!' }],
    ['pin', { is_pinned: true }],
    ['star', { is_starred: false }],
    ['tags', { tags: ['a'] }],
    ['color', { color: 'blue' }],
    ['archive marker', { archived_at: '2026-12-01T00:00:00.000Z' }],
    ['periodic', { periodic: { kind: 'weekly', anchor: '2026-12-29' } }]
  ])('a different %s is a different note', (_label, change) => {
    expect(sameNoteContent(note, { ...note, ...change })).toBe(false);
  });

  it('folders compare name, place, order and appearance', () => {
    const folder = { name: 'Work', parent_id: 'p', order_index: 2, color: 'red', icon: 'star' };
    expect(sameFolderContent(folder, { ...folder })).toBe(true);
    expect(
      sameFolderContent({ name: '' }, { name: 'Untitled', parent_id: null, order_index: 0 })
    ).toBe(true);
    expect(sameFolderContent(folder, { ...folder, name: 'work' })).toBe(false);
    expect(sameFolderContent(folder, { ...folder, parent_id: undefined })).toBe(false);
    expect(sameFolderContent(folder, { ...folder, order_index: 3 })).toBe(false);
    expect(sameFolderContent(folder, { ...folder, color: 'blue' })).toBe(false);
    expect(sameFolderContent(folder, { ...folder, icon: undefined })).toBe(false);
    expect(sameFolderContent(folder, { ...folder, archived_at: '2026-12-01T00:00:00.000Z' })).toBe(
      false
    );
  });

  it('tags compare name and color', () => {
    expect(
      sameTagContent({ name: 'todo', color: '#ff0000' }, { name: 'todo', color: '#ff0000' })
    ).toBe(true);
    expect(sameTagContent({ name: '' }, { name: 'tag' })).toBe(true);
    expect(sameTagContent({ name: 'todo' }, { name: 'Todo' })).toBe(false);
    expect(sameTagContent({ name: 'todo', color: '#ff0000' }, { name: 'todo' })).toBe(false);
  });
});
