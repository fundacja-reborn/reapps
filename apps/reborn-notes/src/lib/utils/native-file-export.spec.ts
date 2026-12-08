import { describe, expect, it, vi } from 'vitest';

/**
 * `purgeNativeExports` on the web build (vitest runs with the web's
 * `__REBORN_NATIVE__ = false`): the browser saved the export where the user
 * chose, so there is nothing to remove and the Capacitor bridge is never
 * reached. The phone half (`purgeExportCache`) is tested in @reborn/platform's
 * shell.spec.ts.
 */

const purgeExportCache = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('@reborn/platform/native', () => ({
  blobToBase64: vi.fn(),
  purgeExportCache,
  shareFileFromCache: vi.fn()
}));

import { purgeNativeExports } from './native-file-export';

describe('purgeNativeExports on the web build', () => {
  it('resolves without touching the Capacitor bridge', async () => {
    await expect(purgeNativeExports()).resolves.toBeUndefined();
    await expect(purgeNativeExports({ earlierRunsOnly: true })).resolves.toBeUndefined();
    expect(purgeExportCache).not.toHaveBeenCalled();
  });
});
