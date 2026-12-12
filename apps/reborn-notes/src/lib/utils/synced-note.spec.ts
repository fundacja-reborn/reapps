import { describe, it, expect } from 'vitest';
import type { FolderWithChildren } from '@reborn/types';
import { findSyncedSourceFolder, type LocalFolderLink } from './synced-note';

function folder(
  id: string,
  extra: Partial<FolderWithChildren> = {},
  children: FolderWithChildren[] = []
): FolderWithChildren {
  return {
    id,
    name: id,
    order_index: 0,
    is_archived: false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...extra,
    children
  } as FolderWithChildren;
}

// docs (synced) > guides > deep; other (plain)
const tree = [
  folder('docs', { folder_sync: true }, [folder('guides', {}, [folder('deep')])]),
  folder('other')
];

const link = (targetFolderId: string | null, ids: string[]): LocalFolderLink => ({
  targetFolderId,
  noteIds: new Set(ids)
});

describe('findSyncedSourceFolder', () => {
  it('another device: a note anywhere under a marked folder is a copy of its file', () => {
    expect(findSyncedSourceFolder('n1', 'docs', tree, [])).toEqual({
      folder: expect.objectContaining({ id: 'docs' }),
      onThisDevice: false
    });
    expect(findSyncedSourceFolder('n1', 'deep', tree, [])?.folder.id).toBe('docs');
  });

  it('a note outside marked folders, or without a folder, is not', () => {
    expect(findSyncedSourceFolder('n1', 'other', tree, [])).toBeNull();
    expect(findSyncedSourceFolder('n1', undefined, tree, [])).toBeNull();
    expect(findSyncedSourceFolder('n1', 'gone', tree, [])).toBeNull();
  });

  it('linked device: the manifest decides - a note made in the app is not a copy', () => {
    const links = [link('docs', ['n1'])];
    expect(findSyncedSourceFolder('n1', 'guides', tree, links)).toEqual({
      folder: expect.objectContaining({ id: 'docs' }),
      onThisDevice: true
    });
    expect(findSyncedSourceFolder('n2', 'guides', tree, links)).toBeNull();
  });

  it('linked device: a copy moved out of the folder is still replaced, so still marked', () => {
    const links = [link('docs', ['n1'])];
    expect(findSyncedSourceFolder('n1', 'other', tree, links)).toEqual({
      folder: expect.objectContaining({ id: 'docs' }),
      onThisDevice: true
    });
  });

  it('works before the marker arrives: the manifest alone is enough', () => {
    const unmarked = [folder('docs', {}, [folder('guides')])];
    expect(
      findSyncedSourceFolder('n1', 'guides', unmarked, [link('docs', ['n1'])])?.folder.id
    ).toBe('docs');
  });

  it('ignores a link whose destination folder no longer exists', () => {
    expect(findSyncedSourceFolder('n1', 'other', tree, [link('deleted', ['n1'])])).toBeNull();
  });

  it('a marker of a folder linked from another device still counts here', () => {
    // This device links "other", not "docs": the docs note falls back to the marker.
    const links = [link('other', ['n9'])];
    expect(findSyncedSourceFolder('n1', 'guides', tree, links)).toEqual({
      folder: expect.objectContaining({ id: 'docs' }),
      onThisDevice: false
    });
  });
});
