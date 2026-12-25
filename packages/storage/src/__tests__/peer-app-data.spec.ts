import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_LOCAL_STORAGE,
  clearAccountLocalStorage,
  clearPeerAppData,
  databaseNameFor
} from '../core/peer-app-data';
import { getDatabaseConfig } from '../stores/base.store';

/**
 * re/notes and re/task share one account and, on the web, one origin. Signing
 * out of one app cleared only its own database: the other app's rows of the
 * same account (ciphertext plus the decrypted sort / filter fields) stayed in
 * the browser, also after the account was deleted (audit 2026-12-25).
 *
 * IndexedDB is stubbed with the few calls the code makes (fake-indexeddb is
 * not a workspace dependency): `databases()`, `open()` with its request
 * events, and one readwrite transaction that clears stores.
 */

type Rows = Map<string, unknown>;
type Stores = Map<string, Rows>;

class FakeIndexedDb {
  dbs = new Map<string, Stores>();
  /** Names `databases()` reports although they do not exist (a lost race). */
  phantoms: string[] = [];
  opened: string[] = [];
  closed = 0;
  hang = false;
  failClear = false;

  databases = async () =>
    [...this.dbs.keys(), ...this.phantoms].map((name) => ({ name, version: 1 }));

  open = (name: string) => {
    this.opened.push(name);
    type Handler = (() => void) | null;
    const request: {
      result?: unknown;
      error: Error | null;
      transaction: { abort: () => void } | null;
      onsuccess: Handler;
      onerror: Handler;
      onupgradeneeded: Handler;
    } = { error: null, transaction: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    if (this.hang) return request;

    queueMicrotask(() => {
      const stores = this.dbs.get(name);
      if (!stores) {
        // A database that does not exist is created by open(): the upgrade
        // transaction runs first, and aborting it rolls the creation back.
        let aborted = false;
        request.transaction = {
          abort: () => {
            aborted = true;
          }
        };
        request.onupgradeneeded?.();
        if (aborted) {
          request.error = new Error('AbortError');
          request.onerror?.();
          return;
        }
        this.dbs.set(name, new Map());
      }
      request.result = this.connection(this.dbs.get(name) as Stores);
      request.onsuccess?.();
    });
    return request;
  };

  private connection(stores: Stores) {
    return {
      objectStoreNames: [...stores.keys()],
      close: () => {
        this.closed++;
      },
      transaction: (names: string[], mode: string) => {
        expect(mode).toBe('readwrite');
        const toClear: string[] = [];
        type Handler = (() => void) | null;
        const tx: {
          error: Error | null;
          oncomplete: Handler;
          onerror: Handler;
          onabort: Handler;
          objectStore: (name: string) => { clear: () => void };
        } = {
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: (name) => {
            expect(names).toContain(name);
            return { clear: () => void toClear.push(name) };
          }
        };
        queueMicrotask(() => {
          if (this.failClear) {
            tx.error = new Error('QuotaExceededError');
            tx.onabort?.();
            return;
          }
          for (const name of toClear) stores.get(name)?.clear();
          tx.oncomplete?.();
        });
        return tx;
      }
    };
  }

  seed(name: string, stores: Record<string, string[]>) {
    this.dbs.set(
      name,
      new Map(
        Object.entries(stores).map(([store, ids]) => [
          store,
          new Map(ids.map((id) => [id, { id }]))
        ])
      )
    );
  }

  rowCount(name: string): number {
    let total = 0;
    for (const rows of this.dbs.get(name)?.values() ?? []) total += rows.size;
    return total;
  }
}

let idb: FakeIndexedDb;

beforeEach(() => {
  idb = new FakeIndexedDb();
  vi.stubGlobal('indexedDB', idb);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('databaseNameFor', () => {
  it('is the name each app opens its database under', () => {
    expect(databaseNameFor('task')).toBe('Reborn_task_DB');
    expect(databaseNameFor('notes')).toBe('Reborn_notes_DB');
    expect(getDatabaseConfig('task').name).toBe('Reborn_task_DB');
    expect(getDatabaseConfig('notes').name).toBe('Reborn_notes_DB');
  });
});

describe('clearPeerAppData', () => {
  it('empties every store of the other app and leaves the own database alone', async () => {
    idb.seed('Reborn_task_DB', { tasks: ['t1', 't2'], taskLists: ['l1'], userSettings: ['s'] });
    idb.seed('Reborn_notes_DB', { notes: ['n1'], noteContents: ['n1'], folders: ['f1'] });

    await expect(clearPeerAppData('notes')).resolves.toBe(true);

    expect(idb.rowCount('Reborn_task_DB')).toBe(0);
    expect(idb.rowCount('Reborn_notes_DB')).toBe(3);
    // The database and its stores stay, for the other app to open.
    expect([...(idb.dbs.get('Reborn_task_DB') as Stores).keys()]).toEqual([
      'tasks',
      'taskLists',
      'userSettings'
    ]);
    expect(idb.opened).toEqual(['Reborn_task_DB']);
    expect(idb.closed).toBe(1);
  });

  it('works the other way round, from re/task', async () => {
    idb.seed('Reborn_task_DB', { tasks: ['t1'] });
    idb.seed('Reborn_notes_DB', { notes: ['n1'], noteContents: ['n1'] });

    await expect(clearPeerAppData('task')).resolves.toBe(true);

    expect(idb.rowCount('Reborn_notes_DB')).toBe(0);
    expect(idb.rowCount('Reborn_task_DB')).toBe(1);
  });

  it('opens and creates nothing when the other app has no database here', async () => {
    idb.seed('Reborn_notes_DB', { notes: ['n1'] });

    await expect(clearPeerAppData('notes')).resolves.toBe(false);

    expect(idb.opened).toEqual([]);
    expect(idb.dbs.has('Reborn_task_DB')).toBe(false);
  });

  it('never creates the database when it went away before the open', async () => {
    idb.phantoms = ['Reborn_task_DB'];

    await expect(clearPeerAppData('notes')).resolves.toBe(false);

    expect(idb.opened).toEqual(['Reborn_task_DB']);
    expect(idb.dbs.has('Reborn_task_DB')).toBe(false);
  });

  it('skips a browser that cannot list databases', async () => {
    idb.seed('Reborn_task_DB', { tasks: ['t1'] });
    vi.stubGlobal('indexedDB', { open: idb.open });

    await expect(clearPeerAppData('notes')).resolves.toBe(false);

    expect(idb.opened).toEqual([]);
    expect(idb.rowCount('Reborn_task_DB')).toBe(1);
  });

  it('leaves local-only data alone: it exists only on this device', async () => {
    idb.seed('Reborn_task_DB', { tasks: ['t1'] });
    localStorage.setItem('reborn_local_mode', '1');
    localStorage.setItem('reborn_user_settings', '{"id":"u1"}');

    await expect(clearPeerAppData('notes')).resolves.toBe(false);

    expect(idb.opened).toEqual([]);
    expect(idb.rowCount('Reborn_task_DB')).toBe(1);
    expect(localStorage.getItem('reborn_user_settings')).not.toBeNull();
  });

  it('removes what the other app keeps of the account in localStorage', async () => {
    localStorage.setItem('reborn-notes-last-place', '{"account":"u1","noteId":"n1"}');
    localStorage.setItem('notes_delta_since_u1', '2026-12-25T10:00:00.000Z');
    localStorage.setItem('notes_unreadable_u1', '[]');
    localStorage.setItem('reborn_user_settings', '{"id":"u1"}');
    localStorage.setItem('reborn-notes-device-prefs', '{}');
    localStorage.setItem('preferred_language', 'pl');

    await clearPeerAppData('task');

    expect(localStorage.getItem('reborn-notes-last-place')).toBeNull();
    expect(localStorage.getItem('notes_delta_since_u1')).toBeNull();
    expect(localStorage.getItem('notes_unreadable_u1')).toBeNull();
    // Not the other app's: the app that signs out removes its own entries.
    expect(localStorage.getItem('reborn_user_settings')).not.toBeNull();
    // Device preferences are not the account's.
    expect(localStorage.getItem('reborn-notes-device-prefs')).not.toBeNull();
    expect(localStorage.getItem('preferred_language')).toBe('pl');
  });

  it('reports a failed clear without throwing', async () => {
    idb.seed('Reborn_task_DB', { tasks: ['t1'] });
    idb.failClear = true;

    await expect(clearPeerAppData('notes')).resolves.toBe(false);

    expect(idb.rowCount('Reborn_task_DB')).toBe(1);
    expect(idb.closed).toBe(1);
  });

  it('gives up after two seconds, so a stuck database cannot hold the sign-out', async () => {
    vi.useFakeTimers();
    idb.seed('Reborn_task_DB', { tasks: ['t1'] });
    idb.hang = true;

    const result = clearPeerAppData('notes');
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(result).resolves.toBe(false);
  });
});

describe('clearAccountLocalStorage', () => {
  it('removes the entries of one app only', () => {
    localStorage.setItem('reborn_user_settings', '{"id":"u1"}');
    localStorage.setItem('reborn-notes-last-place', '{}');
    localStorage.setItem('notes_delta_since_u1', 'x');

    clearAccountLocalStorage('task');

    expect(localStorage.getItem('reborn_user_settings')).toBeNull();
    expect(localStorage.getItem('reborn-notes-last-place')).not.toBeNull();
    expect(localStorage.getItem('notes_delta_since_u1')).not.toBeNull();
  });

  it('never lists a session or local-mode key', () => {
    // Those have their own owners and order (credentials last, markers never).
    const all = Object.values(ACCOUNT_LOCAL_STORAGE).flatMap((entry) => [
      ...entry.keys,
      ...entry.prefixes
    ]);
    for (const reserved of [
      'reborn_auth_credentials',
      'access_token',
      'reborn_local_mode',
      'reborn_local_user_id'
    ]) {
      expect(all.some((name) => reserved.startsWith(name))).toBe(false);
    }
  });
});
