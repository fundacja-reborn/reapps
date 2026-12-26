import { describe, it, expect, vi } from 'vitest';
import { AuthService } from '../services/AuthService';
import { SessionManager } from '../services/SessionManager';
import type { IAuthStorage, IAuthApiClient } from '../services/AuthService';
import type { CryptoManager } from '@reborn/crypto';
import type { LoginResult, AuthCredentials, TwoFactorVerificationResult } from '../types';

/**
 * The app resets the device for a signing-in account in `onBeforeLoginSession`
 * (re/task clears the previous account's rows from IndexedDB there). The
 * session is what starts the first sync, so the reset has to be over before
 * the session exists. With the clear after the session, on a phone the first
 * pull stored the account's lists and some of its tasks, the clear then wiped
 * them, and with no list left the app made a new default list and pushed it
 * to the account (found on the Android emulator, 2026-12-26: 2 sign-ins in 6).
 */

const VALID_USER = {
  id: 'user-1',
  username: 'alice',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z'
};

const LOGIN_RESULT: LoginResult = {
  success: true,
  user: VALID_USER,
  encryptedMasterKey: 'enc',
  masterKeySalt: 'salt'
};

const STORED_CREDENTIALS: AuthCredentials = {
  id: 'currentUser',
  encrypted_master_key: 'enc',
  master_key_salt: 'salt',
  user_profile: VALID_USER
};

function makeCryptoManager(): CryptoManager {
  return {
    loadUserMasterKey: vi.fn().mockResolvedValue(true),
    isInitialized: vi.fn().mockReturnValue(true),
    clearMasterKey: vi.fn()
  } as unknown as CryptoManager;
}

function makeStorage(existingCreds?: AuthCredentials): IAuthStorage {
  let creds: AuthCredentials | null = existingCreds ?? null;
  return {
    getCredentials: vi.fn(async () => creds),
    saveCredentials: vi.fn(async (c: AuthCredentials) => {
      creds = c;
    }),
    clearCredentials: vi.fn(async () => {
      creds = null;
    }),
    getUserSettings: vi.fn(async () => null),
    saveUserSettings: vi.fn(async () => {
      /* no-op */
    })
  };
}

function makeApiClient(loginResult: LoginResult = LOGIN_RESULT): IAuthApiClient {
  return {
    login: vi.fn().mockResolvedValue(loginResult),
    register: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
    verifyTwoFactor: vi.fn(),
    refreshToken: vi.fn()
  } as unknown as IAuthApiClient;
}

/** A hook the test finishes by hand, to look at the service while it waits. */
function makeHeldHook() {
  const gate: { open?: () => void } = {};
  const held = new Promise<void>((resolve) => {
    gate.open = resolve;
  });
  const hook = vi.fn(() => held);
  return { hook, release: () => gate.open?.() };
}

/** Lets every already queued promise callback run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('AuthService onBeforeLoginSession', () => {
  it('finishes before the session of a sign-in exists', async () => {
    const sessionManager = new SessionManager();
    const onStorageInit = vi.fn().mockResolvedValue(undefined);
    const { hook, release } = makeHeldHook();
    const service = new AuthService(
      makeCryptoManager(),
      sessionManager,
      makeStorage(),
      makeApiClient(),
      onStorageInit,
      undefined,
      hook
    );

    const login = service.login('alice', 'password');
    await settle();

    // The reset is running: nothing may have reacted to a session yet.
    expect(hook).toHaveBeenCalledTimes(1);
    expect(sessionManager.isAuthenticated()).toBe(false);
    expect(onStorageInit).not.toHaveBeenCalled();

    release();
    await login;

    expect(sessionManager.isAuthenticated()).toBe(true);
    expect(onStorageInit).toHaveBeenCalledWith(expect.anything(), 'login');
  });

  it('runs once per sign-in, before onStorageInit', async () => {
    const order: string[] = [];
    const sessionManager = new SessionManager();
    sessionManager.subscribe((session) => {
      if (session.isAuthenticated && !order.includes('session')) order.push('session');
    });
    const service = new AuthService(
      makeCryptoManager(),
      sessionManager,
      makeStorage(),
      makeApiClient(),
      vi.fn(async () => {
        order.push('onStorageInit');
      }),
      undefined,
      vi.fn(async () => {
        order.push('onBeforeLoginSession');
      })
    );

    await service.login('alice', 'password');

    expect(order).toEqual(['onBeforeLoginSession', 'session', 'onStorageInit']);
  });

  it('finishes before the session of a 2FA sign-in exists', async () => {
    const sessionManager = new SessionManager();
    const onStorageInit = vi.fn().mockResolvedValue(undefined);
    const { hook, release } = makeHeldHook();
    const service = new AuthService(
      makeCryptoManager(),
      sessionManager,
      makeStorage(STORED_CREDENTIALS),
      makeApiClient(),
      onStorageInit,
      undefined,
      hook
    );
    const verification: TwoFactorVerificationResult = { success: true, user: VALID_USER };

    const finalize = service.finalize2FALogin(verification);
    await settle();

    expect(hook).toHaveBeenCalledTimes(1);
    expect(sessionManager.isAuthenticated()).toBe(false);
    expect(onStorageInit).not.toHaveBeenCalled();

    release();
    expect(await finalize).toBe(true);
    expect(sessionManager.isAuthenticated()).toBe(true);
    expect(onStorageInit).toHaveBeenCalledWith(expect.anything(), 'login');
  });

  it('does not fail the sign-in when the reset fails', async () => {
    const sessionManager = new SessionManager();
    const onStorageInit = vi.fn().mockResolvedValue(undefined);
    const service = new AuthService(
      makeCryptoManager(),
      sessionManager,
      makeStorage(),
      makeApiClient(),
      onStorageInit,
      undefined,
      vi.fn().mockRejectedValue(new Error('IndexedDB is gone'))
    );

    const result = await service.login('alice', 'password');

    expect(result.success).toBe(true);
    expect(sessionManager.isAuthenticated()).toBe(true);
    // The callback after the session still runs and can make up for the reset.
    expect(onStorageInit).toHaveBeenCalledWith(expect.anything(), 'login');
  });

  it('is not called on an unlock or on the offline sign-in', async () => {
    // An unlock keeps the local data: a reset would delete changes that have
    // not reached the server. The offline sign-in is not wired to this hook
    // (what it does to local data stays with onStorageInit('login')).
    const hook = vi.fn().mockResolvedValue(undefined);
    const sessionManager = new SessionManager();
    sessionManager.setAuthenticated(VALID_USER, false);
    const service = new AuthService(
      makeCryptoManager(),
      sessionManager,
      makeStorage(STORED_CREDENTIALS),
      makeApiClient(),
      vi.fn().mockResolvedValue(undefined),
      undefined,
      hook
    );

    const unlocked = await service.unlockE2E('password');
    const offline = await service.tryOfflineLogin('password');

    expect(unlocked.success).toBe(true);
    expect(offline).toBe(true);
    expect(hook).not.toHaveBeenCalled();
  });
});
