import { createLogger } from '@reborn/utils';

const logger = createLogger('storage');

type AppName = 'task' | 'notes';

/** How long to wait for the other app's database before giving up (ms). */
const PEER_CLEAR_TIMEOUT_MS = 2_000;

/**
 * Local-only mode marker, shared by both apps on one origin (a frozen
 * cross-app storage contract: `auth.store.ts` in re/notes, `local-mode.store.ts`
 * in re/task).
 */
const LOCAL_MODE_KEY = 'reborn_local_mode';

/**
 * What each app keeps of the signed-in account in localStorage, next to its
 * database. Content-free (ids, a timestamp, the language), but it names the
 * account, so it leaves the device with it.
 *
 * The owning app removes its entries at its own sign-out; this list lets the
 * OTHER app do it when the owner is not open. The names are owned by the app
 * code and pinned to this list by a spec in each app:
 *  - `reborn_user_settings`: re/task, `lib/auth/adapters/authStorage.ts`,
 *  - `reborn-notes-last-place`: re/notes, `lib/stores/start-place.ts`,
 *  - `notes_delta_since_<userId>`: re/notes, `lib/services/notes-sync.service.ts`,
 *  - `notes_unreadable_<userId>`: re/notes, `lib/services/unreadable-notes.ts`.
 *
 * Not listed: the auto-backup entries of either app
 * (`<app>:autoBackup:*`). They exist only in the native apps, where each app
 * has its own origin and there is no other app to clean up after.
 */
export const ACCOUNT_LOCAL_STORAGE: Record<
  AppName,
  { readonly keys: readonly string[]; readonly prefixes: readonly string[] }
> = {
  task: { keys: ['reborn_user_settings'], prefixes: [] },
  notes: {
    keys: ['reborn-notes-last-place'],
    prefixes: ['notes_delta_since_', 'notes_unreadable_']
  }
};

/** The IndexedDB database of an app: `Reborn_task_DB`, `Reborn_notes_DB`. */
export function databaseNameFor(appName: AppName): string {
  return `Reborn_${appName}_DB`;
}

/**
 * Removes what `appName` keeps of the account in localStorage
 * ({@link ACCOUNT_LOCAL_STORAGE}). Never throws.
 */
export function clearAccountLocalStorage(appName: AppName): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const { keys, prefixes } = ACCOUNT_LOCAL_STORAGE[appName];
    const doomed = [...keys];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && prefixes.some((prefix) => key.startsWith(prefix))) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch (error) {
    logger.warn('Could not clear the account entries in localStorage', { appName, error });
  }
}

/**
 * Empties every object store of a database, opened at whatever version it has.
 * Rejects if the database does not exist: the open would create it, and the
 * upgrade that starts for a new database is aborted.
 */
function emptyEveryStore(name: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => {
      // No such database (it went away between the listing and the open).
      // Never create it: an empty shell would be left in the browser.
      request.transaction?.abort();
    };
    request.onerror = () => reject(request.error ?? new Error(`could not open ${name}`));
    request.onsuccess = () => {
      const db = request.result;
      const stores = Array.from(db.objectStoreNames);
      if (stores.length === 0) {
        db.close();
        resolve();
        return;
      }
      try {
        const tx = db.transaction(stores, 'readwrite');
        for (const store of stores) tx.objectStore(store).clear();
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        const fail = () => {
          db.close();
          reject(tx.error ?? new Error(`could not clear ${name}`));
        };
        tx.onerror = fail;
        tx.onabort = fail;
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}

/**
 * Removes the OTHER app's copy of the account from this device, when the
 * account is signed out here (sign-out, account deletion, an account deleted
 * from another device).
 *
 * re/notes and re/task share one account and, on the web, one origin, each
 * with its own database. The app the user signs out of clears its own database
 * with `clearAllUserData()`. Without this, the other app's rows (ciphertext
 * and the decrypted sort / filter fields kept next to it) stay in the browser
 * until that app is opened and signed in again, which may be never.
 *
 * Every object store of the other database is emptied, which is what
 * `clearAllUserData()` does for the own one, and its account entries in
 * localStorage go with it. The database itself stays, at its version, for the
 * other app to open. A tab of the other app does not get in the way (clearing
 * needs no version change) and clears its own data as well when it sees the
 * sign-out. Changes the other app made offline and never synced are removed
 * with the rest, as the app's own are at its sign-out.
 *
 * Best effort, never throws. Resolves to true when the other database was
 * emptied, false when it was left alone:
 *  - local-only mode: its data exists only on this device, and that mode is
 *    not an account that can be signed out,
 *  - no database of that name (also the native apps and the desktop app,
 *    where each app has its own origin): nothing is opened, nothing created,
 *  - a browser without `indexedDB.databases()`: opening a database that may
 *    not exist would create it,
 *  - an error or no answer within {@link PEER_CLEAR_TIMEOUT_MS}: logged; the
 *    other app replaces what is left at its next sign-in.
 */
export async function clearPeerAppData(ownApp: AppName): Promise<boolean> {
  const peer: AppName = ownApp === 'task' ? 'notes' : 'task';
  const peerName = databaseNameFor(peer);
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(LOCAL_MODE_KEY) === '1') {
      return false;
    }
    clearAccountLocalStorage(peer);

    if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') {
      return false;
    }
    const known = await indexedDB.databases();
    if (!known.some((entry) => entry.name === peerName)) return false;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`clearing ${peerName} timed out`)),
        PEER_CLEAR_TIMEOUT_MS
      );
    });
    try {
      await Promise.race([emptyEveryStore(peerName), timeout]);
    } finally {
      clearTimeout(timer);
    }
    logger.info('Cleared the other app database on this device', { database: peerName });
    return true;
  } catch (error) {
    logger.warn('Could not clear the other app database', { database: peerName, error });
    return false;
  }
}
