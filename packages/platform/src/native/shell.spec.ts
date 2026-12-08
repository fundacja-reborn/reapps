import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Export files in the Capacitor shells (audit 015 N4): `shareFileFromCache`
 * leaves the file for the app that received it, and `purgeExportCache`
 * removes `Cache/exports/` at start-up and when the account leaves the device.
 */

const fs = vi.hoisted(() => ({
  writeFile: vi.fn(),
  rmdir: vi.fn(),
  deleteFile: vi.fn()
}));
const share = vi.hoisted(() => ({ share: vi.fn() }));

vi.mock('@capacitor/filesystem', () => ({
  Filesystem: fs,
  Directory: { Cache: 'CACHE' }
}));
vi.mock('@capacitor/share', () => ({ Share: share }));

/** A fresh module per test: `exportedThisRun` is module state. */
async function loadShell() {
  vi.resetModules();
  return import('./shell');
}

const EXPORT_URI = 'file:///data/user/0/eu.reapps.task/cache/exports/export.json';

beforeEach(() => {
  vi.clearAllMocks();
  fs.writeFile.mockResolvedValue({ uri: EXPORT_URI });
  fs.rmdir.mockResolvedValue(undefined);
  share.share.mockResolvedValue({ activityType: 'com.google.android.apps.docs' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('shareFileFromCache', () => {
  it('writes the file under exports/ in the cache and shares its URI', async () => {
    const { shareFileFromCache, EXPORT_SUBDIR } = await loadShell();
    await shareFileFromCache('export.json', 'e30=');

    expect(fs.writeFile).toHaveBeenCalledWith({
      path: `${EXPORT_SUBDIR}/export.json`,
      data: 'e30=',
      directory: 'CACHE',
      recursive: true
    });
    expect(share.share).toHaveBeenCalledWith({ title: 'export.json', files: [EXPORT_URI] });
  });

  it('leaves the file after the share settles: the receiver may still read it', async () => {
    const { shareFileFromCache } = await loadShell();
    await shareFileFromCache('export.json', 'e30=');

    expect(fs.rmdir).not.toHaveBeenCalled();
    expect(fs.deleteFile).not.toHaveBeenCalled();
  });

  it('treats a dismissed sheet as a user choice', async () => {
    share.share.mockRejectedValue(new Error('Share canceled'));
    const { shareFileFromCache } = await loadShell();

    await expect(shareFileFromCache('export.json', 'e30=')).resolves.toBeUndefined();
    expect(fs.deleteFile).not.toHaveBeenCalled();
  });

  it('rethrows any other share failure', async () => {
    share.share.mockRejectedValue(new Error('Failed to find configured root'));
    const { shareFileFromCache } = await loadShell();

    await expect(shareFileFromCache('export.json', 'e30=')).rejects.toThrow('configured root');
  });
});

describe('purgeExportCache', () => {
  it('removes the whole exports directory from the cache', async () => {
    const { purgeExportCache, EXPORT_SUBDIR } = await loadShell();
    await purgeExportCache();

    expect(fs.rmdir).toHaveBeenCalledWith({
      path: EXPORT_SUBDIR,
      directory: 'CACHE',
      recursive: true
    });
  });

  it('resolves when there is nothing to remove or the bridge fails', async () => {
    const { purgeExportCache } = await loadShell();

    fs.rmdir.mockRejectedValueOnce(new Error('Directory does not exist'));
    await expect(purgeExportCache()).resolves.toBeUndefined();

    fs.rmdir.mockRejectedValueOnce(new Error('"Filesystem" plugin is not implemented on ios'));
    await expect(purgeExportCache()).resolves.toBeUndefined();
  });

  it('does not keep a sign-out waiting on a bridge that never answers', async () => {
    vi.useFakeTimers();
    fs.rmdir.mockReturnValue(new Promise(() => undefined));
    const { purgeExportCache, PURGE_EXPORT_CACHE_TIMEOUT_MS } = await loadShell();

    let settled = false;
    const run = purgeExportCache().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(PURGE_EXPORT_CACHE_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(settled).toBe(true);
  });

  it('start-up sweep: removes what earlier runs left', async () => {
    const { purgeExportCache } = await loadShell();
    await purgeExportCache({ earlierRunsOnly: true });

    expect(fs.rmdir).toHaveBeenCalledTimes(1);
  });

  it('start-up sweep: leaves an export of this run alone, sign-out still removes it', async () => {
    const { purgeExportCache, shareFileFromCache } = await loadShell();
    await shareFileFromCache('export.json', 'e30=');

    await purgeExportCache({ earlierRunsOnly: true });
    expect(fs.rmdir).not.toHaveBeenCalled();

    await purgeExportCache();
    expect(fs.rmdir).toHaveBeenCalledTimes(1);
  });
});
