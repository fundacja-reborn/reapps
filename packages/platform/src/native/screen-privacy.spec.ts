import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = {
  setRecentsPreviewHidden: vi.fn()
};
const registerPlugin = vi.fn(() => native);
let platformName = 'android';

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => platformName },
  registerPlugin
}));

const { setCapacitorRecentsPreviewHidden } = await import('./screen-privacy');

beforeEach(() => {
  platformName = 'android';
  native.setRecentsPreviewHidden.mockReset();
  registerPlugin.mockClear();
});

describe('setCapacitorRecentsPreviewHidden', () => {
  it('asks the ScreenPrivacy plugin on Android and reports what the system did', async () => {
    native.setRecentsPreviewHidden.mockResolvedValue({ applied: true });

    await expect(setCapacitorRecentsPreviewHidden(true)).resolves.toBe(true);

    expect(native.setRecentsPreviewHidden).toHaveBeenCalledWith({ hidden: true });
  });

  it('passes the restore through as well', async () => {
    native.setRecentsPreviewHidden.mockResolvedValue({ applied: true });

    await expect(setCapacitorRecentsPreviewHidden(false)).resolves.toBe(true);

    expect(native.setRecentsPreviewHidden).toHaveBeenCalledWith({ hidden: false });
  });

  it('reports false where the system has no such switch (Android 12 and older)', async () => {
    native.setRecentsPreviewHidden.mockResolvedValue({ applied: false });

    await expect(setCapacitorRecentsPreviewHidden(true)).resolves.toBe(false);
  });

  it('does not reach for the plugin on iOS', async () => {
    platformName = 'ios';

    await expect(setCapacitorRecentsPreviewHidden(true)).resolves.toBe(false);

    expect(native.setRecentsPreviewHidden).not.toHaveBeenCalled();
  });

  it('reports false when the plugin is missing or the bridge fails', async () => {
    native.setRecentsPreviewHidden.mockRejectedValue(new Error('not implemented'));

    await expect(setCapacitorRecentsPreviewHidden(true)).resolves.toBe(false);
  });

  it('reports false on a malformed answer', async () => {
    native.setRecentsPreviewHidden.mockResolvedValue(undefined);

    await expect(setCapacitorRecentsPreviewHidden(true)).resolves.toBe(false);
  });
});
