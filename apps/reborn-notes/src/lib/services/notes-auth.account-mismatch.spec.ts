import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Re-auth (session-expired banner) and the unlock fallback sign in with the
 * username stored on this device. Deleting an account frees its name, so the
 * password may open a DIFFERENT account registered under it since. That
 * account's session and key wrap must never be adopted: its key cannot read
 * this device's data, and the previous account's changes would be pushed to
 * it (found in smoke tests 2026-12-02 and 2026-12-05).
 */

const adoptions = vi.hoisted(() => ({
  persistNativeRefreshToken: vi.fn(async () => undefined),
  persistNativeSessionId: vi.fn(),
  sessionExpiredSet: vi.fn()
}));
const pullFromServer = vi.hoisted(() => vi.fn(async () => false));

vi.mock('$lib/utils/api-base', () => ({ API_BASE: '/api' }));
vi.mock('$lib/utils/native-client', () => ({ nativeAuthHeaders: () => ({}) }));
vi.mock('$lib/utils/native-auth-storage', () => ({
  persistNativeRefreshToken: adoptions.persistNativeRefreshToken
}));
vi.mock('$lib/utils/native-session', () => ({
  nativeSessionHeader: () => ({}),
  persistNativeSessionId: adoptions.persistNativeSessionId
}));
vi.mock('$lib/utils/native-file-export', () => ({ purgeNativeExports: vi.fn() }));
vi.mock('$lib/stores/auth.store', () => ({
  authStore: {},
  CREDENTIALS_KEY: 'reborn_auth_credentials',
  ACCESS_TOKEN_KEY: 'access_token',
  LOCAL_MODE_KEY: 'reborn_local_mode',
  LOCAL_USER_ID_KEY: 'reborn_local_user_id'
}));
vi.mock('$lib/stores/sync-status.store', () => ({
  sessionExpired: { set: adoptions.sessionExpiredSet },
  isInitialSync: { set: vi.fn() }
}));
vi.mock('$lib/services/note-index.svelte', () => ({ noteIndex: { clear: vi.fn() } }));
vi.mock('$lib/stores/notes.store', () => ({ notesStore: { refresh: vi.fn() } }));
vi.mock('@reborn/storage', () => ({
  clearAllUserData: vi.fn(),
  isDatabaseInitialized: () => false
}));
vi.mock('$lib/services/notes-sync.service', () => ({
  pullFromServer,
  refreshStoresAfterPull: vi.fn()
}));
vi.mock('$lib/services/shadow-index-reconciler.service', () => ({
  verifyAndRebuildLocalShadowIndexes: vi.fn(async () => undefined)
}));

const CREDENTIALS_KEY = 'reborn_auth_credentials';
const STORED = {
  id: 'old-account',
  encrypted_master_key: 'wrap-old',
  master_key_salt: 'salt-old',
  user_profile: { id: 'old-account', username: 'ada' }
};

function stubBrowser() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key)
  });
  store.set(CREDENTIALS_KEY, JSON.stringify(STORED));
  return store;
}

function answerLogin(data: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ success: true, data }), { status: 200 }))
  );
}

const NEW_ACCOUNT_LOGIN = {
  user: { id: 'new-account', username: 'ada' },
  access_token: 'token-of-new-account',
  refresh_token: 'refresh-of-new-account',
  session_id: 'session-of-new-account',
  encryptedMasterKey: 'wrap-new-account',
  masterKeySalt: 'salt-new-account'
};

async function load() {
  vi.resetModules();
  return import('./notes-auth.service');
}

describe('notes re-auth: a username now owned by another account', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('re-auth refuses the session of a different account and stores nothing', async () => {
    const store = stubBrowser();
    answerLogin(NEW_ACCOUNT_LOGIN);
    const { reAuthenticate } = await load();

    expect(await reAuthenticate('pw')).toEqual({ kind: 'account_mismatch' });
    expect(JSON.parse(store.get(CREDENTIALS_KEY) as string)).toEqual(STORED);
    expect(store.get('access_token')).toBeUndefined();
    expect(adoptions.persistNativeRefreshToken).not.toHaveBeenCalled();
    expect(adoptions.persistNativeSessionId).not.toHaveBeenCalled();
    expect(adoptions.sessionExpiredSet).not.toHaveBeenCalled();
    expect(pullFromServer).not.toHaveBeenCalled();
  });

  it('re-auth stops before the 2FA step of a different account', async () => {
    const store = stubBrowser();
    answerLogin({
      twoFactorRequired: true,
      userId: 'new-account',
      challengeToken: 'challenge',
      encryptedMasterKey: 'wrap-new-account',
      masterKeySalt: 'salt-new-account'
    });
    const { reAuthenticate } = await load();

    expect(await reAuthenticate('pw')).toEqual({ kind: 'account_mismatch' });
    expect(JSON.parse(store.get(CREDENTIALS_KEY) as string)).toEqual(STORED);
  });

  it('the unlock fallback does not take the key wrap of a different account', async () => {
    const store = stubBrowser();
    answerLogin(NEW_ACCOUNT_LOGIN);
    const { refreshAccountWrap } = await load();

    expect(await refreshAccountWrap('pw')).toEqual({ kind: 'account_mismatch' });
    expect(JSON.parse(store.get(CREDENTIALS_KEY) as string)).toEqual(STORED);
    expect(store.get('access_token')).toBeUndefined();
  });

  it('names the account it holds, and a 409 from the server stores nothing', async () => {
    const store = stubBrowser();
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: false, code: 'account_mismatch' }), { status: 409 })
    );
    vi.stubGlobal('fetch', fetchMock);
    const { reAuthenticate } = await load();

    expect(await reAuthenticate('pw')).toEqual({ kind: 'account_mismatch' });
    const sent = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string
    );
    expect(sent).toEqual({ username: 'ada', password: 'pw', expectedUserId: 'old-account' });
    expect(JSON.parse(store.get(CREDENTIALS_KEY) as string)).toEqual(STORED);
    expect(store.get('access_token')).toBeUndefined();
    expect(adoptions.sessionExpiredSet).not.toHaveBeenCalled();
  });

  it('the same account still signs in again and refreshes its wrap', async () => {
    const store = stubBrowser();
    answerLogin({
      ...NEW_ACCOUNT_LOGIN,
      user: { id: 'old-account', username: 'ada' },
      encryptedMasterKey: 'wrap-after-password-change',
      masterKeySalt: 'salt-after-password-change'
    });
    const { reAuthenticate } = await load();

    expect(await reAuthenticate('pw')).toEqual({ kind: 'ok' });
    const credentials = JSON.parse(store.get(CREDENTIALS_KEY) as string);
    expect(credentials.encrypted_master_key).toBe('wrap-after-password-change');
    expect(store.get('access_token')).toBe('token-of-new-account');
    expect(adoptions.sessionExpiredSet).toHaveBeenCalledWith(false);
  });
});
