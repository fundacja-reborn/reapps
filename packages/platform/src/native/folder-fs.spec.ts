import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = { pickDirectory: vi.fn() };
const registerPlugin = vi.fn(() => native);

vi.mock('@capacitor/core', () => ({ registerPlugin }));

const { createCapacitorFolderFs } = await import('./folder-fs');

beforeEach(() => {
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
