import { describe, expect, it, vi } from 'vitest';
import {
  createFolderDestination,
  lazyFolderAccess,
  type BackupFolderAccess
} from './folder-destination';

function makeFolder(overrides: Partial<BackupFolderAccess> = {}): {
  [K in keyof BackupFolderAccess]: ReturnType<typeof vi.fn>;
} & BackupFolderAccess {
  return {
    pickDirectory: vi.fn(async () => ({ bookmark: 'b', name: 'Backups' })),
    listFiles: vi.fn(async () => ({ files: [] })),
    readFile: vi.fn(async () => ({ content: '{}' })),
    writeFile: vi.fn(async () => ({})),
    deleteFile: vi.fn(async () => ({})),
    releaseDirectory: vi.fn(async () => undefined),
    ...overrides
  } as never;
}

describe('createFolderDestination', () => {
  it('is not configured until a folder is picked', async () => {
    const folder = makeFolder();
    await expect(
      createFolderDestination('reborn-task', folder, undefined).isConfigured()
    ).resolves.toBe(false);
    await expect(createFolderDestination('reborn-task', folder, '').isConfigured()).resolves.toBe(
      false
    );
    await expect(
      createFolderDestination('reborn-task', folder, 'bookmark').isConfigured()
    ).resolves.toBe(true);
  });

  it('writes the backup text at the folder root and reads it back', async () => {
    const folder = makeFolder({ readFile: vi.fn(async () => ({ content: '{"salt":"s"}' })) });
    const destination = createFolderDestination('reborn-task', folder, 'bookmark');

    await destination.write('reborn-task-backup-20261228-101500.json', new Blob(['{"salt":"s"}']));
    expect(folder.writeFile).toHaveBeenCalledWith({
      bookmark: 'bookmark',
      path: 'reborn-task-backup-20261228-101500.json',
      content: '{"salt":"s"}'
    });

    await expect(destination.read('reborn-task-backup-20261228-101500.json')).resolves.toBe(
      '{"salt":"s"}'
    );
    expect(folder.readFile).toHaveBeenCalledWith({
      bookmark: 'bookmark',
      path: 'reborn-task-backup-20261228-101500.json'
    });
  });

  it("lists only this app's backups, so rotation never touches other files", async () => {
    const folder = makeFolder({
      listFiles: vi.fn(async () => ({
        files: [
          { path: 'Backups/reborn-task-backup-20261228-101500.json', mtime: 1 },
          { path: 'Backups/reborn-notes-backup-20261228-101500.json', mtime: 1 },
          { path: 'Backups/reborn-task-backup-portable-2026-12-28.json', mtime: 1 },
          { path: 'Backups/holiday.json', mtime: 1 }
        ]
      }))
    });
    const files = await createFolderDestination('reborn-task', folder, 'bookmark').list();
    expect(folder.listFiles).toHaveBeenCalledWith({ bookmark: 'bookmark', extensions: ['json'] });
    expect(files).toEqual([
      { name: 'reborn-task-backup-20261228-101500.json', at: '2026-12-28T10:15:00.000Z' }
    ]);
  });

  it('removes a rotated file by its name', async () => {
    const folder = makeFolder();
    await createFolderDestination('reborn-task', folder, 'bookmark').remove('old.json');
    expect(folder.deleteFile).toHaveBeenCalledWith({ bookmark: 'bookmark', path: 'old.json' });
  });
});

describe('lazyFolderAccess', () => {
  it('loads the bridge module on first use only and forwards every call', async () => {
    const bridge = makeFolder();
    const load = vi.fn(async () => ({ getFolderFs: () => bridge }));
    const folder = lazyFolderAccess(load);
    expect(load).not.toHaveBeenCalled();

    await expect(folder.pickDirectory({ write: true })).resolves.toEqual({
      bookmark: 'b',
      name: 'Backups'
    });
    await folder.listFiles({ bookmark: 'b', extensions: ['json'] });
    await folder.readFile({ bookmark: 'b', path: 'a.json' });
    await folder.writeFile({ bookmark: 'b', path: 'a.json', content: '{}' });
    await folder.deleteFile({ bookmark: 'b', path: 'a.json' });
    await folder.releaseDirectory({ bookmark: 'b', write: true });

    expect(bridge.pickDirectory).toHaveBeenCalledWith({ write: true });
    expect(bridge.listFiles).toHaveBeenCalledWith({ bookmark: 'b', extensions: ['json'] });
    expect(bridge.readFile).toHaveBeenCalledWith({ bookmark: 'b', path: 'a.json' });
    expect(bridge.writeFile).toHaveBeenCalledWith({ bookmark: 'b', path: 'a.json', content: '{}' });
    expect(bridge.deleteFile).toHaveBeenCalledWith({ bookmark: 'b', path: 'a.json' });
    expect(bridge.releaseDirectory).toHaveBeenCalledWith({ bookmark: 'b', write: true });
  });

  it('works with a bridge that answers every property, "then" included (a Capacitor proxy)', async () => {
    // Resolving a promise with such an object would call its `then` and hang.
    const thenCalls = vi.fn();
    const proxy = new Proxy(
      {},
      {
        get: (_target, property) => {
          if (property === 'then') {
            thenCalls();
            return () => undefined; // never settles, like the native call
          }
          return async () => ({ bookmark: 'from-proxy' });
        }
      }
    ) as BackupFolderAccess;
    const folder = lazyFolderAccess(async () => ({ getFolderFs: () => proxy }));

    await expect(folder.pickDirectory({ write: true })).resolves.toEqual({
      bookmark: 'from-proxy'
    });
    expect(thenCalls).not.toHaveBeenCalled();
  });
});
