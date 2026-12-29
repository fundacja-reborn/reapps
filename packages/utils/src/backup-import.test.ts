import { describe, it, expect } from 'vitest';
import {
  compareTimestamps,
  countBackupAdded,
  countBackupChanges,
  decideBackupEntity,
  emptyBackupImportCounts,
  needsContentComparison,
  resolveBackupOwnership,
  tallyBackupDecision,
  writesBackupVersion,
  type BackupDecisionContext,
  type BackupEntityState
} from './backup-import';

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
        state(OLD, { container_id: 'a' }),
        state(MID, { container_id: 'b' }),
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
    const existing = state(NEW, { container_id: 'elsewhere' });
    const incoming = state(MID, { container_id: 'original' });
    // The original folder is still there (not part of what this import brings
    // back), so this is a deliberate move.
    const ctx = { contentDiffers: false, restoredContainerIds: new Set<string>() };
    expect(decideBackupEntity(existing, incoming, keep(ctx))).toEqual({
      action: 'keep',
      newerLocal: true
    });
    expect(decideBackupEntity(existing, incoming, restore(ctx)).action).toBe('replace');
  });
});

describe('decideBackupEntity - the trash', () => {
  const trashed = (updated_at: string, extra: Partial<BackupEntityState> = {}) =>
    state(updated_at, { trashed: true, ...extra });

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
      decideBackupEntity(trashed(NEW), state(MID, { trashed: undefined }), keep()).action
    ).toBe('restore');
    expect(decideBackupEntity(trashed(NEW), state(MID, { trashed: null }), keep()).action).toBe(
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
    expect(decideBackupEntity(state(MID, { trashed: undefined }), state(MID), keep()).action).toBe(
      'unchanged'
    );
  });
});

describe('decideBackupEntity - re-linking a note to a folder that returns', () => {
  const returning = new Set(['folder-A']);

  it('re-links a newer note that sits at the root because its folder was deleted', () => {
    // deleteFolder clears container_id on every child and bumps updated_at.
    expect(
      decideBackupEntity(
        state(NEW, { container_id: undefined }),
        state(MID, { container_id: 'folder-A' }),
        keep({ contentDiffers: false, restoredContainerIds: returning })
      )
    ).toEqual({ action: 'relink', newerLocal: false });
  });

  it('re-links the same version too (folder deleted on another device, timestamp untouched)', () => {
    expect(
      decideBackupEntity(
        state(MID, { container_id: null }),
        state(MID, { container_id: 'folder-A' }),
        keep({ restoredContainerIds: returning })
      ).action
    ).toBe('relink');
  });

  it('keeps the newer text of a re-linked note and counts it among the newer ones', () => {
    expect(
      decideBackupEntity(
        state(NEW, { container_id: undefined }),
        state(MID, { container_id: 'folder-A' }),
        keep({ contentDiffers: true, restoredContainerIds: returning })
      )
    ).toEqual({ action: 'relink', newerLocal: true });
  });

  it('replaces such a note instead when the user asks for the backup versions', () => {
    expect(
      decideBackupEntity(
        state(NEW, { container_id: undefined }),
        state(MID, { container_id: 'folder-A' }),
        restore({ contentDiffers: true, restoredContainerIds: returning })
      ).action
    ).toBe('replace');
  });

  it('with the backup versions requested, a note that only lost its folder is still just re-linked', () => {
    expect(
      decideBackupEntity(
        state(NEW, { container_id: undefined }),
        state(MID, { container_id: 'folder-A' }),
        restore({ contentDiffers: false, restoredContainerIds: returning })
      )
    ).toEqual({ action: 'relink', newerLocal: false });
  });

  it('does nothing when the folder already matches', () => {
    expect(
      decideBackupEntity(
        state(NEW, { container_id: 'folder-A' }),
        state(MID, { container_id: 'folder-A' }),
        keep({ contentDiffers: false, restoredContainerIds: returning })
      ).action
    ).toBe('unchanged');
  });

  it('does not re-link into a folder that is not coming back (a deliberate move into a living folder)', () => {
    expect(
      decideBackupEntity(
        state(NEW, { container_id: 'folder-B' }),
        state(MID, { container_id: 'folder-A' }),
        keep({ contentDiffers: false, restoredContainerIds: new Set(['folder-other']) })
      ).action
    ).toBe('keep');
  });

  it('has no anchor to re-link to when the backup note has no folder', () => {
    expect(
      decideBackupEntity(
        state(NEW, { container_id: 'folder-B' }),
        state(MID, { container_id: undefined }),
        keep({ contentDiffers: false, restoredContainerIds: returning })
      ).action
    ).toBe('keep');
  });

  it('leaves re-linking to the full restore when the note is in the trash', () => {
    expect(
      decideBackupEntity(
        state(NEW, { container_id: undefined, trashed: true }),
        state(MID, { container_id: 'folder-A' }),
        keep({ contentDiffers: false, restoredContainerIds: returning })
      ).action
    ).toBe('restore');
  });

  it('a brand new note is added, not re-linked', () => {
    expect(
      decideBackupEntity(
        null,
        state(MID, { container_id: 'folder-A' }),
        keep({ restoredContainerIds: returning })
      ).action
    ).toBe('add');
  });
});

describe('tallying and totals', () => {
  it('counts each decision in its bucket and the newer group apart', () => {
    const counts = emptyBackupImportCounts(['notes', 'folders', 'tags']);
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
    expect(countBackupAdded(counts)).toBe(3);
    // Everything that writes: 3 added + updated + 2 from the trash + relinked + replaced.
    expect(countBackupChanges(counts)).toBe(8);
  });

  it('counts whatever kinds the app names', () => {
    const counts = emptyBackupImportCounts(['lists', 'tasks', 'subtasks']);
    tallyBackupDecision(counts, 'tasks', { action: 'add', newerLocal: false });
    tallyBackupDecision(counts, 'subtasks', { action: 'add', newerLocal: false });
    expect(counts.added).toEqual({ lists: 0, tasks: 1, subtasks: 1 });
    expect(countBackupChanges(counts)).toBe(2);
  });

  it('an import that only keeps and leaves alone changes nothing', () => {
    const counts = emptyBackupImportCounts(['notes', 'folders', 'tags']);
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

describe('resolveBackupOwnership', () => {
  it('a readable probe means the same account, even on an empty device', () => {
    // A new device before its first pull: nothing local to compare ids with.
    expect(
      resolveBackupOwnership({ probeReadable: true, backupIds: ['n1'], localIds: new Set() })
    ).toBe('same');
  });

  it('a backup without a readable probe is the same account when it shares an id with the device', () => {
    // Backups made before the probe existed, or before a key change.
    expect(
      resolveBackupOwnership({
        probeReadable: false,
        backupIds: ['n1', 'n2', 'f1'],
        localIds: new Set(['x', 'f1'])
      })
    ).toBe('same');
  });

  it('no readable probe and no shared id is a foreign backup', () => {
    expect(
      resolveBackupOwnership({
        probeReadable: false,
        backupIds: ['n1', 'f1'],
        localIds: new Set(['a', 'b'])
      })
    ).toBe('foreign');
    expect(
      resolveBackupOwnership({ probeReadable: false, backupIds: [], localIds: new Set(['a']) })
    ).toBe('foreign');
  });
});
