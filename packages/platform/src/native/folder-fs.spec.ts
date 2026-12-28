import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = { pickDirectory: vi.fn() };
const registerPlugin = vi.fn(() => native);
let platformName = 'android';

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => platformName },
  registerPlugin
}));

const { capacitorFolderFsDescribesDirectories, createCapacitorFolderFs } =
  await import('./folder-fs');

beforeEach(() => {
  platformName = 'android';
  native.pickDirectory.mockReset();
});

describe('createCapacitorFolderFs', () => {
  it('reaches the app-local plugin under the name the shells register', async () => {
    native.pickDirectory.mockResolvedValue({ bookmark: 'b', name: 'Backups' });

    await expect(createCapacitorFolderFs().pickDirectory({ write: true })).resolves.toEqual({
      bookmark: 'b',
      name: 'Backups'
    });

    expect(registerPlugin).toHaveBeenCalledWith('FolderFs');
    expect(native.pickDirectory).toHaveBeenCalledWith({ write: true });
  });

  it('registers the proxy once per JS context', () => {
    createCapacitorFolderFs();
    createCapacitorFolderFs();

    expect(registerPlugin).toHaveBeenCalledTimes(1);
  });
});

describe('capacitorFolderFsDescribesDirectories', () => {
  it('is true on Android, whose plugin has describeDirectory', () => {
    expect(capacitorFolderFsDescribesDirectories()).toBe(true);
  });

  it('is false on iOS, whose plugin has no such method', () => {
    // The proxy would still answer the call: with a bridge call that can only fail.
    platformName = 'ios';

    expect(capacitorFolderFsDescribesDirectories()).toBe(false);
  });
});
