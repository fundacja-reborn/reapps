import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appUpdateStore,
  applyUpdateState,
  dismissUpdateGate,
  pausedBannerVisible
} from './app-update.store';

const network = {
  markFailure: vi.fn(),
  refresh: vi.fn(async () => true)
};

const VERSION = '0.63.0';
const KEY = 'reborn-notes:update-pause';
// Read lazily (on the first applyUpdateState), so stubbing after the import
// is in time.
const storage = new Map<string, string>();
vi.stubGlobal('__APP_VERSION__', VERSION);
vi.stubGlobal('localStorage', {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key)
});

const STORE_URL = 'https://apps.apple.com/app/id1';

/**
 * The "update required" pause as the app applies it: a required build stops
 * its server traffic (and remembers that for the next launch), any other
 * answer lifts it and lets the reconnect sync send the queue. The gate shows
 * once per launch: a later check must not bring it back.
 */
describe('applyUpdateState (update pause)', () => {
  beforeEach(() => {
    appUpdateStore.set({ severity: 'ok', storeUrl: null, paused: false, gateDismissed: false });
    storage.clear();
    network.markFailure.mockClear();
    network.refresh.mockClear();
  });

  afterEach(() => {
    appUpdateStore.set({ severity: 'ok', storeUrl: null, paused: false, gateDismissed: false });
  });

  it('pauses on required, remembers it for this build and drops to offline at once', () => {
    applyUpdateState({ severity: 'required', storeUrl: STORE_URL }, network);
    expect(get(appUpdateStore)).toEqual({
      severity: 'required',
      storeUrl: STORE_URL,
      paused: true,
      gateDismissed: false
    });
    expect(storage.get(KEY)).toBe(VERSION);
    expect(network.markFailure).toHaveBeenCalledTimes(1);
    expect(network.refresh).not.toHaveBeenCalled();
  });

  it('shows the gate once per launch: a later required check keeps it closed', () => {
    applyUpdateState({ severity: 'required', storeUrl: STORE_URL }, network);
    dismissUpdateGate();
    applyUpdateState({ severity: 'required', storeUrl: STORE_URL }, network);
    expect(get(appUpdateStore)).toMatchObject({ paused: true, gateDismissed: true });
    // Already paused: no second connectivity hint.
    expect(network.markFailure).toHaveBeenCalledTimes(1);
  });

  it.each(['ok', 'recommended'] as const)(
    'lifts the pause on %s, forgets it and re-checks connectivity for the reconnect sync',
    (severity) => {
      applyUpdateState({ severity: 'required', storeUrl: STORE_URL }, network);
      applyUpdateState({ severity, storeUrl: STORE_URL }, network);
      expect(get(appUpdateStore)).toMatchObject({ severity, paused: false });
      expect(storage.has(KEY)).toBe(false);
      expect(network.refresh).toHaveBeenCalledTimes(1);
    }
  );

  it('leaves connectivity alone when nothing changes', () => {
    applyUpdateState({ severity: 'ok', storeUrl: null }, network);
    applyUpdateState({ severity: 'recommended', storeUrl: STORE_URL }, network);
    expect(network.markFailure).not.toHaveBeenCalled();
    expect(network.refresh).not.toHaveBeenCalled();
  });
});

/**
 * The banner tells why nothing syncs. In local mode (no account) nothing
 * syncs anyway, so it stays away, except where such a user does reach for the
 * server: signing in or creating an account.
 */
describe('pausedBannerVisible', () => {
  const required = { severity: 'required' } as const;

  it('shows for an account while the check says required, on any screen', () => {
    expect(pausedBannerVisible(required, false, '/')).toBe(true);
    expect(pausedBannerVisible(required, false, '/settings')).toBe(true);
    expect(pausedBannerVisible(required, false, null)).toBe(true);
  });

  it.each(['ok', 'recommended'] as const)('stays hidden on %s', (severity) => {
    expect(pausedBannerVisible({ severity }, false, '/')).toBe(false);
    expect(pausedBannerVisible({ severity }, true, '/auth/register')).toBe(false);
  });

  it('stays hidden in local mode, where there is no sync to pause', () => {
    expect(pausedBannerVisible(required, true, '/')).toBe(false);
    expect(pausedBannerVisible(required, true, '/settings')).toBe(false);
    expect(pausedBannerVisible(required, true, '/auth/lock')).toBe(false);
    expect(pausedBannerVisible(required, true, null)).toBe(false);
  });

  it('shows in local mode on the sign-in and sign-up screens, where the pause is why they fail', () => {
    expect(pausedBannerVisible(required, true, '/auth/login')).toBe(true);
    expect(pausedBannerVisible(required, true, '/auth/register')).toBe(true);
  });
});
