/**
 * Tests for the device-local prefs: per-user scoping (the two apps keep the
 * account id in different places of `reborn_auth_credentials`), defaults and
 * the scope migration of the local -> account upgrade.
 */
import { describe, expect, it } from 'vitest';
import {
  accountIdFromCredentialsId,
  accountIdFromUserProfile,
  createAutoBackupPrefs,
  sessionScopeId,
  type KeyValueStore
} from './prefs';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';
const LOCAL_ID = '33333333-3333-4333-8333-333333333333';

function memoryStore(seed: Record<string, string> = {}): KeyValueStore & {
  dump(): Record<string, string>;
} {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    dump: () => Object.fromEntries(map)
  };
}

/** `reborn_auth_credentials` as re/notes writes it. */
const notesCredentials = (userId: string) =>
  JSON.stringify({ id: userId, user_profile: { id: userId, username: 'u' } });

/** The same entry as re/task writes it (`@reborn/auth` AuthService). */
const taskCredentials = (userId: string) =>
  JSON.stringify({ id: 'currentUser', user_profile: { id: userId, username: 'u' } });

const notesPrefs = createAutoBackupPrefs({
  app: 'reborn-notes',
  readAccountId: accountIdFromCredentialsId
});
const taskPrefs = createAutoBackupPrefs({
  app: 'reborn-task',
  readAccountId: accountIdFromUserProfile
});

describe('sessionScopeId', () => {
  it('is the account id of re/notes credentials', () => {
    const store = memoryStore({ reborn_auth_credentials: notesCredentials(ACCOUNT_A) });
    expect(sessionScopeId(store, accountIdFromCredentialsId)).toBe(ACCOUNT_A);
  });

  it('is the account id of re/task credentials, never their constant storage id', () => {
    const store = memoryStore({ reborn_auth_credentials: taskCredentials(ACCOUNT_A) });
    expect(sessionScopeId(store, accountIdFromUserProfile)).toBe(ACCOUNT_A);
    expect(sessionScopeId(store, accountIdFromUserProfile)).not.toBe('currentUser');
  });

  it('has no scope for re/task credentials without a user id', () => {
    const store = memoryStore({
      reborn_auth_credentials: JSON.stringify({ id: 'currentUser', user_profile: {} })
    });
    expect(sessionScopeId(store, accountIdFromUserProfile)).toBeNull();
  });

  it('falls back to the local-only pseudo user', () => {
    const store = memoryStore({ reborn_local_mode: '1', reborn_local_user_id: LOCAL_ID });
    expect(sessionScopeId(store, accountIdFromUserProfile)).toBe(LOCAL_ID);
  });

  it('prefers the account over a leftover local-only marker', () => {
    const store = memoryStore({
      reborn_auth_credentials: taskCredentials(ACCOUNT_A),
      reborn_local_mode: '1',
      reborn_local_user_id: LOCAL_ID
    });
    expect(sessionScopeId(store, accountIdFromUserProfile)).toBe(ACCOUNT_A);
  });

  it('survives malformed credentials and no storage', () => {
    const store = memoryStore({
      reborn_auth_credentials: '{not json',
      reborn_local_mode: '1',
      reborn_local_user_id: LOCAL_ID
    });
    expect(sessionScopeId(store, accountIdFromUserProfile)).toBe(LOCAL_ID);
    expect(sessionScopeId(memoryStore(), accountIdFromUserProfile)).toBeNull();
    expect(sessionScopeId(null, accountIdFromUserProfile)).toBeNull();
  });
});

describe('createAutoBackupPrefs', () => {
  it('keeps each app under its own keys, per user', () => {
    const store = memoryStore({ reborn_auth_credentials: taskCredentials(ACCOUNT_A) });
    taskPrefs.saveConfig(
      { ...taskPrefs.loadConfig(store), enabled: true, folderBookmark: 'tree-uri' },
      store
    );
    taskPrefs.saveState({ lastBackupAt: '2026-12-28T10:00:00.000Z', lastError: null }, store);
    expect(Object.keys(store.dump()).sort()).toEqual([
      'reborn-task:autoBackup:config:' + ACCOUNT_A,
      'reborn-task:autoBackup:state:' + ACCOUNT_A,
      'reborn_auth_credentials'
    ]);
    // The other app reads nothing of it, even with the same account.
    const notesView = memoryStore({
      ...store.dump(),
      reborn_auth_credentials: notesCredentials(ACCOUNT_A)
    });
    expect(notesPrefs.loadConfig(notesView).enabled).toBe(false);
  });

  it("never lets the next account on the device read the previous one's setup", () => {
    const store = memoryStore({ reborn_auth_credentials: taskCredentials(ACCOUNT_A) });
    taskPrefs.saveConfig(
      { ...taskPrefs.loadConfig(store), enabled: true, folderBookmark: 'folder-of-a' },
      store
    );
    // Account B signs in without A having signed out (session expiry -> login).
    store.setItem('reborn_auth_credentials', taskCredentials(ACCOUNT_B));
    const seenByB = taskPrefs.loadConfig(store);
    expect(seenByB.enabled).toBe(false);
    expect(seenByB.folderBookmark).toBeUndefined();
  });

  it('answers with defaults and writes nothing without a session', () => {
    const store = memoryStore();
    expect(taskPrefs.loadConfig(store)).toEqual({
      enabled: false,
      intervalHours: 24,
      retention: { daily: 7, weekly: 4, monthly: 3 }
    });
    expect(taskPrefs.loadState(store)).toEqual({ lastBackupAt: null, lastError: null });
    taskPrefs.saveConfig({ ...taskPrefs.loadConfig(store), enabled: true }, store);
    taskPrefs.saveState({ lastBackupAt: 'x', lastError: null }, store);
    taskPrefs.setPhraseChangedNotice(store);
    expect(store.dump()).toEqual({});
  });

  it('merges a partial stored config over the defaults, retention field by field', () => {
    const store = memoryStore({
      reborn_auth_credentials: taskCredentials(ACCOUNT_A),
      ['reborn-task:autoBackup:config:' + ACCOUNT_A]: '{"enabled":true,"retention":{"daily":2}}'
    });
    expect(taskPrefs.loadConfig(store)).toEqual({
      enabled: true,
      intervalHours: 24,
      retention: { daily: 2, weekly: 4, monthly: 3 }
    });
  });

  it('falls back to defaults on a corrupt entry', () => {
    const store = memoryStore({
      reborn_auth_credentials: taskCredentials(ACCOUNT_A),
      ['reborn-task:autoBackup:config:' + ACCOUNT_A]: '{broken',
      ['reborn-task:autoBackup:state:' + ACCOUNT_A]: '{broken'
    });
    expect(taskPrefs.loadConfig(store).enabled).toBe(false);
    expect(taskPrefs.loadState(store)).toEqual({ lastBackupAt: null, lastError: null });
  });

  it('raises and clears the "phrase changed" notice per user', () => {
    const store = memoryStore({ reborn_auth_credentials: taskCredentials(ACCOUNT_A) });
    expect(taskPrefs.hasPhraseChangedNotice(store)).toBe(false);
    taskPrefs.setPhraseChangedNotice(store);
    expect(taskPrefs.hasPhraseChangedNotice(store)).toBe(true);
    store.setItem('reborn_auth_credentials', taskCredentials(ACCOUNT_B));
    expect(taskPrefs.hasPhraseChangedNotice(store)).toBe(false);
    store.setItem('reborn_auth_credentials', taskCredentials(ACCOUNT_A));
    taskPrefs.clearPhraseChangedNotice(store);
    expect(taskPrefs.hasPhraseChangedNotice(store)).toBe(false);
  });

  it('moves the setup from the local scope to the account scope on upgrade', () => {
    const store = memoryStore({
      ['reborn-task:autoBackup:config:' + LOCAL_ID]: '{"enabled":true,"folderBookmark":"tree-uri"}',
      ['reborn-task:autoBackup:state:' + LOCAL_ID]: '{"lastBackupAt":"x","lastError":null}',
      ['reborn-task:autoBackup:phraseChanged:' + LOCAL_ID]: '1'
    });
    taskPrefs.migrateScope(LOCAL_ID, ACCOUNT_A, store);
    expect(store.dump()).toEqual({
      ['reborn-task:autoBackup:config:' + ACCOUNT_A]:
        '{"enabled":true,"folderBookmark":"tree-uri"}',
      ['reborn-task:autoBackup:state:' + ACCOUNT_A]: '{"lastBackupAt":"x","lastError":null}',
      ['reborn-task:autoBackup:phraseChanged:' + ACCOUNT_A]: '1'
    });
  });

  it('never overwrites an existing target entry, but still vacates the source', () => {
    const store = memoryStore({
      ['reborn-task:autoBackup:config:' + LOCAL_ID]: '{"enabled":true}',
      ['reborn-task:autoBackup:config:' + ACCOUNT_A]: '{"enabled":false}'
    });
    taskPrefs.migrateScope(LOCAL_ID, ACCOUNT_A, store);
    expect(store.dump()).toEqual({
      ['reborn-task:autoBackup:config:' + ACCOUNT_A]: '{"enabled":false}'
    });
  });

  it('clears the current user only, plus the pre-scoping global keys', () => {
    const store = memoryStore({
      reborn_auth_credentials: taskCredentials(ACCOUNT_A),
      ['reborn-task:autoBackup:config:' + ACCOUNT_A]: '{"enabled":true}',
      ['reborn-task:autoBackup:state:' + ACCOUNT_A]: '{}',
      ['reborn-task:autoBackup:phraseChanged:' + ACCOUNT_A]: '1',
      ['reborn-task:autoBackup:config:' + ACCOUNT_B]: '{"enabled":true}',
      'reborn-task:autoBackup:config': '{"enabled":true}',
      'reborn-task:autoBackup:state': '{}'
    });
    taskPrefs.clear(store);
    expect(store.dump()).toEqual({
      reborn_auth_credentials: taskCredentials(ACCOUNT_A),
      ['reborn-task:autoBackup:config:' + ACCOUNT_B]: '{"enabled":true}'
    });
  });
});
