/**
 * Device-local persistence for the automated-backup feature (config + runtime
 * state), shared by both apps. Stored in `localStorage`, NEVER synced to the
 * server: the values are device-scoped by nature (a native folder bookmark is
 * meaningless on another device) and keeping them out of the synced
 * `AppSettings` bundle guarantees they can never ride a settings push to the
 * server - a Zero Knowledge guardrail, not just a convenience.
 *
 * Why `localStorage` and not an IndexedDB store like the folder sync of
 * re/notes: that one must persist a non-serializable web
 * `FileSystemDirectoryHandle`, which only structured-clone (IndexedDB) can
 * hold. The backup target is a *string* bookmark, so plain `localStorage`
 * fits and avoids a DB version bump.
 *
 * The recovery phrase is deliberately NOT stored here - it is a secret and
 * lives in the OS secure vault (`recovery-phrase-vault.ts`).
 *
 * Everything is keyed PER USER (account id or local-only pseudo id), never
 * globally for the origin: a shared device must not let account B inherit
 * account A's backup destination - A controls that folder and knows the
 * phrase, so B's data would land somewhere A can read it. The same scope id
 * keys the phrase in the OS vault. Logout additionally wipes the current
 * user's entries (see `clearState` of the controller).
 */

import {
  DEFAULT_AUTO_BACKUP_CONFIG,
  DEFAULT_RETENTION,
  type AutoBackupConfig,
  type RebornApp
} from './auto-backup';
import type { AutoBackupState } from './auto-backup-runner';

// The cross-app session keys (string literals on purpose: they are a frozen
// cross-app storage contract, and importing an app's auth store here would
// drag its whole svelte / crypto graph into this dependency-free package).
const CREDENTIALS_KEY = 'reborn_auth_credentials';
const LOCAL_MODE_KEY = 'reborn_local_mode';
const LOCAL_USER_ID_KEY = 'reborn_local_user_id';

/**
 * The auto-backup config of an app that writes into a folder: the shared
 * tunables plus the device-local handle to the chosen folder. Assignable to
 * {@link AutoBackupConfig} so it can be passed straight to `runAutoBackup`.
 */
export interface FolderAutoBackupConfig extends AutoBackupConfig {
  /**
   * Native security-scoped bookmark (iOS) / SAF tree-Uri string (Android) /
   * shell token (desktop) of the target folder. Absent until the user picks
   * one. Not a secret (a capability handle), so plain device-local storage is
   * appropriate.
   */
  folderBookmark?: string;
  /** Display label for the chosen folder (its leaf name), for the settings UI. */
  folderName?: string;
}

export const DEFAULT_FOLDER_AUTO_BACKUP_CONFIG: FolderAutoBackupConfig = {
  ...DEFAULT_AUTO_BACKUP_CONFIG
};

const DEFAULT_STATE: AutoBackupState = { lastBackupAt: null, lastError: null };

/** The minimal synchronous string store this module needs (a `localStorage`). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * `localStorage` if reachable, else null. Access can throw (SSR, or a browser
 * privacy mode that disables storage), and the test runner is node - so every
 * caller degrades to defaults / no-ops rather than crashing the app.
 */
function safeLocalStorage(): KeyValueStore | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/**
 * Where an app keeps the account's user id inside `reborn_auth_credentials`.
 * The two apps write that entry differently: re/notes puts the user id in
 * `id`, re/task writes the constant `'currentUser'` there and the real id in
 * `user_profile.id`. Each app says which one is its own.
 */
export type AccountIdReader = (credentials: unknown) => string | null;

/** re/notes: the user id is the entry's own `id`. */
export const accountIdFromCredentialsId: AccountIdReader = (credentials) => {
  const id = (credentials as { id?: unknown } | null)?.id;
  return typeof id === 'string' && id.length > 0 ? id : null;
};

/**
 * re/task: the user id is `user_profile.id`; the entry's `id` is the storage
 * key `'currentUser'`, the same for every account, and must never be used as
 * a scope (every account on the device would share one backup setup).
 */
export const accountIdFromUserProfile: AccountIdReader = (credentials) => {
  const id = (credentials as { user_profile?: { id?: unknown } } | null)?.user_profile?.id;
  return typeof id === 'string' && id.length > 0 ? id : null;
};

/**
 * The identity that scopes every auto-backup artifact on this device: the
 * account user id when a session exists, the device-scoped local-only pseudo
 * user id otherwise (both random UUIDs, so derived keys never collide). Null
 * when there is no session at all - then there is nothing to read or write.
 * The account wins over the local-only marker, as in the apps' auth boot.
 */
export function sessionScopeId(
  store: KeyValueStore | null,
  readAccountId: AccountIdReader
): string | null {
  if (!store) return null;
  try {
    const raw = store.getItem(CREDENTIALS_KEY);
    if (raw) {
      const accountId = readAccountId(JSON.parse(raw));
      if (accountId) return accountId;
    }
  } catch {
    // Malformed credentials - fall through to the local-only marker.
  }
  if (store.getItem(LOCAL_MODE_KEY) === '1') {
    return store.getItem(LOCAL_USER_ID_KEY);
  }
  return null;
}

/** What {@link createAutoBackupPrefs} hands out. Every `store` is injectable for tests. */
export interface AutoBackupPrefs {
  /** The scope id of the current session ({@link sessionScopeId}). */
  scopeId(store?: KeyValueStore | null): string | null;
  /** Load the persisted config, merged over defaults. */
  loadConfig(store?: KeyValueStore | null): FolderAutoBackupConfig;
  /** Persist the config. No-op when storage is unreachable or no session exists. */
  saveConfig(config: FolderAutoBackupConfig, store?: KeyValueStore | null): void;
  /** Load the persisted runtime state, merged over defaults. */
  loadState(store?: KeyValueStore | null): AutoBackupState;
  /** Persist the runtime state. No-op when storage is unreachable or no session exists. */
  saveState(state: AutoBackupState, store?: KeyValueStore | null): void;
  /**
   * Flag: phrase sync replaced this device's vault phrase with a different one
   * from the account (a rotation elsewhere, or the two-installs migration
   * collision). The backup settings page shows a notice until the user
   * re-views the current phrase - a silently swapped phrase must never go
   * unnoticed, because a stale written kit stops matching every backup taken
   * from now on.
   */
  setPhraseChangedNotice(store?: KeyValueStore | null): void;
  /** Is the "phrase changed from the account" notice pending for this user? */
  hasPhraseChangedNotice(store?: KeyValueStore | null): boolean;
  /** Clear the notice - the user has re-viewed the current phrase. */
  clearPhraseChangedNotice(store?: KeyValueStore | null): void;
  /**
   * Copy the config, state and notice entries from one scope id to another.
   * Used by the local -> account upgrade: the upgrade flips the scope from the
   * local pseudo user id to the account id, which would orphan the local-only
   * user's backup setup (folder bookmark, enabled flag, cadence state) under
   * keys nothing reads any more. Same device, same human, same folder grant -
   * carrying the setup over is safe and spares a full re-setup. The target
   * scope is only written where it has no entry of its own (it never does in
   * practice: logout wipes account-scoped entries), and the source entries
   * are removed so nothing lingers under the dead scope.
   */
  migrateScope(fromScopeId: string, toScopeId: string, store?: KeyValueStore | null): void;
  /**
   * Remove the persisted config and state of the CURRENT user. Called on
   * logout and on the local-only wipe, while the session keys are still
   * readable - the next account on this device must not inherit this user's
   * backup target. Also sweeps the pre-scoping global keys (early native
   * builds of re/notes) so no stale folder bookmark survives the upgrade.
   */
  clear(store?: KeyValueStore | null): void;
}

/**
 * The prefs of one app. Keys: `<app>:autoBackup:{config,state,phraseChanged}:<scopeId>`.
 */
export function createAutoBackupPrefs(options: {
  app: RebornApp;
  /** How this app reads the account's user id from its stored credentials. */
  readAccountId: AccountIdReader;
}): AutoBackupPrefs {
  const configPrefix = `${options.app}:autoBackup:config`;
  const statePrefix = `${options.app}:autoBackup:state`;
  const noticePrefix = `${options.app}:autoBackup:phraseChanged`;

  const configKey = (scopeId: string): string => `${configPrefix}:${scopeId}`;
  const stateKey = (scopeId: string): string => `${statePrefix}:${scopeId}`;
  const noticeKey = (scopeId: string): string => `${noticePrefix}:${scopeId}`;

  const scopeId = (store: KeyValueStore | null = safeLocalStorage()): string | null =>
    sessionScopeId(store, options.readAccountId);

  return {
    scopeId,

    loadConfig(store = safeLocalStorage()) {
      const scope = scopeId(store);
      const raw = scope ? store?.getItem(configKey(scope)) : null;
      if (!raw) return { ...DEFAULT_FOLDER_AUTO_BACKUP_CONFIG };
      try {
        const parsed = JSON.parse(raw) as Partial<FolderAutoBackupConfig>;
        return {
          ...DEFAULT_FOLDER_AUTO_BACKUP_CONFIG,
          ...parsed,
          // Merge retention field-by-field so a partial stored object can't drop a key.
          retention: { ...DEFAULT_RETENTION, ...(parsed.retention ?? {}) }
        };
      } catch {
        return { ...DEFAULT_FOLDER_AUTO_BACKUP_CONFIG };
      }
    },

    saveConfig(config, store = safeLocalStorage()) {
      const scope = scopeId(store);
      if (!scope) return;
      store?.setItem(configKey(scope), JSON.stringify(config));
    },

    loadState(store = safeLocalStorage()) {
      const scope = scopeId(store);
      const raw = scope ? store?.getItem(stateKey(scope)) : null;
      if (!raw) return { ...DEFAULT_STATE };
      try {
        const parsed = JSON.parse(raw) as Partial<AutoBackupState>;
        return { ...DEFAULT_STATE, ...parsed };
      } catch {
        return { ...DEFAULT_STATE };
      }
    },

    saveState(state, store = safeLocalStorage()) {
      const scope = scopeId(store);
      if (!scope) return;
      store?.setItem(stateKey(scope), JSON.stringify(state));
    },

    setPhraseChangedNotice(store = safeLocalStorage()) {
      const scope = scopeId(store);
      if (!scope) return;
      store?.setItem(noticeKey(scope), '1');
    },

    hasPhraseChangedNotice(store = safeLocalStorage()) {
      const scope = scopeId(store);
      if (!scope) return false;
      return store?.getItem(noticeKey(scope)) === '1';
    },

    clearPhraseChangedNotice(store = safeLocalStorage()) {
      const scope = scopeId(store);
      if (!scope) return;
      store?.removeItem(noticeKey(scope));
    },

    migrateScope(fromScopeId, toScopeId, store = safeLocalStorage()) {
      if (!store || fromScopeId === toScopeId) return;
      for (const keyFor of [configKey, stateKey, noticeKey]) {
        const value = store.getItem(keyFor(fromScopeId));
        if (value !== null && store.getItem(keyFor(toScopeId)) === null) {
          store.setItem(keyFor(toScopeId), value);
        }
        store.removeItem(keyFor(fromScopeId));
      }
    },

    clear(store = safeLocalStorage()) {
      if (!store) return;
      const scope = scopeId(store);
      if (scope) {
        store.removeItem(configKey(scope));
        store.removeItem(stateKey(scope));
        store.removeItem(noticeKey(scope));
      }
      // Legacy unscoped keys from builds before per-user scoping.
      store.removeItem(configPrefix);
      store.removeItem(statePrefix);
    }
  };
}
