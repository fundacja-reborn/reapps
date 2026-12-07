import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `authStore.logout` and the files the phones exported through the share
 * sheet (audit 015 N4). Logout is also the end of "log out everywhere" and of
 * account deletion (both call it), so this is where the plaintext exports
 * leave with the account: `purgeNativeExports` (a no-op on the web, the
 * Capacitor half is tested in @reborn/platform's shell.spec.ts), awaited
 * before the hard redirect that drops the page.
 */

const crypto = vi.hoisted(() => ({
  clearMasterKey: vi.fn(),
  clearWebLock: vi.fn(),
  setAppLockEnabled: vi.fn(),
  subscribeToKeyEvents: vi.fn()
}));
const purgeNativeExports = vi.hoisted(() => vi.fn<() => Promise<void>>());
const clearNativeRefreshToken = vi.hoisted(() => vi.fn(async () => undefined));
const clearAllUserData = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/paths', () => ({ base: '' }));
vi.mock('@reborn/crypto', () => ({ cryptoManager: crypto }));
vi.mock('$lib/utils/api-base', () => ({ API_BASE: '/api' }));
vi.mock('$lib/utils/native-auth-storage', () => ({
  clearNativeRefreshToken,
  readNativeRefreshToken: vi.fn()
}));
vi.mock('$lib/utils/native-session', () => ({
  clearNativeSessionId: vi.fn(),
  nativeSessionHeader: vi.fn(() => ({}))
}));
vi.mock('$lib/utils/native-file-export', () => ({ purgeNativeExports }));
vi.mock('$lib/stores/start-place', () => ({ forgetRememberedPlace: vi.fn() }));
vi.mock('$lib/stores/sync-status.store', () => ({
  sessionExpired: { set: vi.fn() },
  localOnly: { set: vi.fn() }
}));
vi.mock('$lib/services/notes-auth.service', () => ({ refreshAccountWrap: vi.fn() }));
vi.mock('$lib/services/device-info.service', () => ({
  sendEncryptedDeviceInfo: vi.fn(async () => undefined)
}));
vi.mock('$lib/services/auto-backup', () => ({ clearAutoBackupState: vi.fn(async () => undefined) }));
vi.mock('$lib/services/notes-sync.service', () => ({ clearNotesDeltaWatermark: vi.fn() }));
vi.mock('@reborn/storage', () => ({ clearAllUserData }));

function stubBrowser() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key)
  });
  // Offline: no settings push to flush, nothing else to await.
  vi.stubGlobal('navigator', { onLine: false });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
  const location = { href: '' };
  vi.stubGlobal('window', { location });
  return location;
}

async function loadStore() {
  vi.resetModules();
  const { authStore } = await import('./auth.store');
  return authStore;
}

describe('authStore.logout - exported files', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeNativeExports.mockResolvedValue(undefined);
  });

  it('removes them (the whole directory) before the hard redirect', async () => {
    const location = stubBrowser();
    let hrefAtPurge: string | null = null;
    purgeNativeExports.mockImplementation(async () => {
      hrefAtPurge = location.href;
    });
    const authStore = await loadStore();

    await authStore.logout();

    expect(purgeNativeExports).toHaveBeenCalledTimes(1);
    expect(purgeNativeExports).toHaveBeenCalledWith();
    expect(hrefAtPurge).toBe('');
    expect(location.href).toBe('/auth/login');
  });

  it('runs with the rest of the local clean-up', async () => {
    stubBrowser();
    const authStore = await loadStore();

    await authStore.logout();

    expect(clearAllUserData).toHaveBeenCalledTimes(1);
    expect(clearNativeRefreshToken).toHaveBeenCalledTimes(1);
    expect(crypto.clearMasterKey).toHaveBeenCalledTimes(1);
  });

  it('the redirect waits for the removal', async () => {
    const location = stubBrowser();
    let release: () => void = () => {};
    purgeNativeExports.mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve))
    );
    const authStore = await loadStore();

    const run = authStore.logout();
    await vi.waitFor(() => expect(purgeNativeExports).toHaveBeenCalled());
    expect(location.href).toBe('');
    release();
    await run;
    expect(location.href).toBe('/auth/login');
  });
});
