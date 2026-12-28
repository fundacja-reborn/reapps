/**
 * Tests for the app side of the automated backup. Everything a shell or an
 * app provides is a fake here, so the native paths (which the apps cannot
 * exercise under vitest, where `__REBORN_NATIVE__` is a compile-time false)
 * run for real: the wipe order at logout, the gates of a run, "back up now".
 */
import { describe, expect, it, vi } from 'vitest';
import { backupFilename } from './auto-backup';
import { createAutoBackupController, type AutoBackupControllerDeps } from './controller';
import type { BackupFolderAccess } from './folder-destination';
import {
  accountIdFromUserProfile,
  createAutoBackupPrefs,
  type AutoBackupPrefs,
  type KeyValueStore
} from './prefs';
import type { RecoveryPhraseVault } from './recovery-phrase-vault';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const LOCAL_ID = '33333333-3333-4333-8333-333333333333';
const PHRASE = 'able baker charlie dog easy fox george how item jig king love';
const NOW = Date.parse('2026-12-28T10:15:00.000Z');
// The name carries the clock of the machine the test runs on; its shape is
// pinned in auto-backup.test.ts.
const FILENAME = backupFilename('reborn-task', new Date(NOW));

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

/** Prefs of re/task bound to one in-memory store (the session of ACCOUNT). */
function boundPrefs(store: KeyValueStore): AutoBackupPrefs {
  const prefs = createAutoBackupPrefs({
    app: 'reborn-task',
    readAccountId: accountIdFromUserProfile
  });
  return {
    scopeId: () => prefs.scopeId(store),
    loadConfig: () => prefs.loadConfig(store),
    saveConfig: (config) => prefs.saveConfig(config, store),
    loadState: () => prefs.loadState(store),
    saveState: (state) => prefs.saveState(state, store),
    setPhraseChangedNotice: () => prefs.setPhraseChangedNotice(store),
    hasPhraseChangedNotice: () => prefs.hasPhraseChangedNotice(store),
    clearPhraseChangedNotice: () => prefs.clearPhraseChangedNotice(store),
    migrateScope: (from, to) => prefs.migrateScope(from, to, store),
    clear: () => prefs.clear(store)
  };
}

function setup(
  options: {
    enabled?: boolean;
    folderBookmark?: string | null;
    phrase?: string | null;
    unlocked?: boolean;
    lastDataChangeAt?: string | null;
  } = {}
) {
  const events: string[] = [];
  const store = memoryStore({
    reborn_auth_credentials: JSON.stringify({ id: 'currentUser', user_profile: { id: ACCOUNT } })
  });
  const prefs = boundPrefs(store);
  const bookmark = options.folderBookmark === undefined ? 'tree-uri' : options.folderBookmark;
  prefs.saveConfig({
    ...prefs.loadConfig(),
    enabled: options.enabled ?? true,
    ...(bookmark ? { folderBookmark: bookmark, folderName: 'Backups' } : {})
  });

  const files = new Map<string, string>();
  const folder = {
    pickDirectory: vi.fn(async () => ({ bookmark: 'new-uri', name: 'New' })),
    listFiles: vi.fn(async () => ({
      files: [...files.keys()].map((name) => ({ path: `Backups/${name}`, mtime: 0 }))
    })),
    readFile: vi.fn(async ({ path }: { path: string }) => ({ content: files.get(path) ?? '' })),
    writeFile: vi.fn(async ({ path, content }: { path: string; content: string }) => {
      files.set(path, content);
      return {};
    }),
    deleteFile: vi.fn(async ({ path }: { path: string }) => {
      files.delete(path);
      return {};
    }),
    releaseDirectory: vi.fn(async () => {
      events.push('release');
    })
  } satisfies BackupFolderAccess;

  let phrase = options.phrase === undefined ? PHRASE : options.phrase;
  const vault = {
    save: vi.fn(async (next: string) => {
      phrase = next;
    }),
    load: vi.fn(async () => phrase),
    migrateScope: vi.fn(async () => undefined),
    clear: vi.fn(async () => {
      events.push('vault-clear');
      phrase = null;
    })
  } satisfies RecoveryPhraseVault;

  const reminders = {
    sync: vi.fn(async () => {
      events.push('reminders-sync');
    }),
    cancel: vi.fn(async () => {
      events.push('reminders-cancel');
    })
  };
  const showAttention = vi.fn();
  const setRunning = vi.fn();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const reconcilePhrase = vi.fn(async () => {
    events.push('reconcile');
  });

  const deps: AutoBackupControllerDeps = {
    app: 'reborn-task',
    prefs: {
      ...prefs,
      loadConfig: () => {
        events.push('load-config');
        return prefs.loadConfig();
      },
      clear: () => {
        events.push('prefs-clear');
        prefs.clear();
      }
    },
    isUnlocked: () => options.unlocked ?? true,
    folder,
    vault,
    reconcilePhrase,
    reminders,
    getLastDataChangeAt: async () =>
      options.lastDataChangeAt === undefined
        ? '2026-12-28T09:00:00.000Z'
        : options.lastDataChangeAt,
    buildBackup: vi.fn(async (p: string) => new Blob([JSON.stringify({ sealedWith: p })])),
    verifyBackup: vi.fn(async () => undefined),
    showAttention,
    setRunning,
    logger
  };

  return {
    controller: createAutoBackupController(deps),
    deps,
    events,
    files,
    folder,
    logger,
    prefs,
    reconcilePhrase,
    reminders,
    setRunning,
    showAttention,
    store,
    vault
  };
}

describe('runIfDue', () => {
  it('writes an encrypted backup into the picked folder and records it', async () => {
    const t = setup();
    await expect(t.controller.runIfDue({ now: NOW })).resolves.toEqual({
      status: 'backed-up',
      filename: FILENAME,
      removed: []
    });
    expect(t.folder.writeFile).toHaveBeenCalledWith({
      bookmark: 'tree-uri',
      path: FILENAME,
      content: JSON.stringify({ sealedWith: PHRASE })
    });
    // The self-test reads the file back before the run counts as good.
    expect(t.deps.verifyBackup).toHaveBeenCalledWith(
      JSON.stringify({ sealedWith: PHRASE }),
      PHRASE
    );
    expect(t.prefs.loadState()).toEqual({
      lastBackupAt: new Date(NOW).toISOString(),
      lastError: null,
      lastErrorCode: null
    });
    expect(t.showAttention).toHaveBeenLastCalledWith(null);
    expect(t.reminders.sync).toHaveBeenCalledOnce();
  });

  it('skips while the app is locked, without touching anything', async () => {
    const t = setup({ unlocked: false });
    await expect(t.controller.runIfDue({ now: NOW })).resolves.toEqual({
      status: 'skipped',
      reason: 'locked'
    });
    expect(t.reconcilePhrase).not.toHaveBeenCalled();
    expect(t.showAttention).not.toHaveBeenCalled();
    expect(t.files.size).toBe(0);
  });

  it('reconciles the phrase with the account before it reads the config', async () => {
    const t = setup();
    await t.controller.runIfDue({ now: NOW });
    expect(t.events.indexOf('reconcile')).toBeGreaterThan(-1);
    expect(t.events.indexOf('reconcile')).toBeLessThan(t.events.indexOf('load-config'));
  });

  it('reconciles even when backup is off here, then drops reminders and the notice', async () => {
    const t = setup({ enabled: false });
    await expect(t.controller.runIfDue({ now: NOW })).resolves.toEqual({
      status: 'skipped',
      reason: 'disabled'
    });
    expect(t.reconcilePhrase).toHaveBeenCalledOnce();
    expect(t.reminders.cancel).toHaveBeenCalledOnce();
    expect(t.showAttention).toHaveBeenLastCalledWith(null);
    expect(t.files.size).toBe(0);
  });

  it('still runs when the reconcile fails', async () => {
    const t = setup();
    t.reconcilePhrase.mockRejectedValueOnce(new Error('idb closed'));
    await expect(t.controller.runIfDue({ now: NOW })).resolves.toMatchObject({
      status: 'backed-up'
    });
  });

  it('says so in the main view when this device has no recovery phrase', async () => {
    const t = setup({ phrase: null });
    await expect(t.controller.runIfDue({ now: NOW })).resolves.toEqual({
      status: 'skipped',
      reason: 'no-phrase'
    });
    expect(t.showAttention).toHaveBeenLastCalledWith({ kind: 'no-phrase' });
    expect(t.files.size).toBe(0);
  });

  it('reports a folder the app lost access to, with the code for the explanation', async () => {
    const t = setup();
    t.folder.writeFile.mockRejectedValueOnce(
      Object.assign(new Error('No access to this folder'), { code: 'ACCESS_DENIED' })
    );
    await expect(t.controller.runIfDue({ now: NOW })).resolves.toEqual({
      status: 'error',
      error: 'No access to this folder',
      code: 'ACCESS_DENIED'
    });
    expect(t.showAttention).toHaveBeenLastCalledWith({
      kind: 'failed',
      problem: 'no-access',
      detail: 'No access to this folder'
    });
    expect(t.prefs.loadState()).toMatchObject({
      lastBackupAt: null,
      lastErrorCode: 'ACCESS_DENIED'
    });
  });

  it('removes a file that fails the self-test and keeps the run due', async () => {
    const t = setup();
    (t.deps.verifyBackup as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('Backup self-test failed')
    );
    await expect(t.controller.runIfDue({ now: NOW })).resolves.toMatchObject({ status: 'error' });
    expect(t.files.size).toBe(0);
    expect(t.prefs.loadState().lastBackupAt).toBeNull();
  });

  it('does not run again within the cadence unless forced', async () => {
    const t = setup();
    await t.controller.runIfDue({ now: NOW });
    await expect(t.controller.runIfDue({ now: NOW + 60_000 })).resolves.toEqual({
      status: 'skipped',
      reason: 'not-due'
    });
    await expect(t.controller.runIfDue({ now: NOW + 60_000, force: true })).resolves.toMatchObject({
      status: 'backed-up'
    });
  });

  it('has nothing to do without a folder or without data', async () => {
    await expect(
      setup({ folderBookmark: null }).controller.runIfDue({ now: NOW })
    ).resolves.toEqual({
      status: 'skipped',
      reason: 'no-destination'
    });
    await expect(
      setup({ lastDataChangeAt: null }).controller.runIfDue({ now: NOW })
    ).resolves.toEqual({ status: 'skipped', reason: 'no-data' });
  });
});

describe('backUpNow', () => {
  it('forces a run and reports progress around it', async () => {
    const t = setup();
    await t.controller.runIfDue({ now: NOW });
    await expect(t.controller.backUpNow()).resolves.toMatchObject({ status: 'backed-up' });
    expect(t.setRunning.mock.calls).toEqual([[true], [false]]);
  });

  it('joins a run in progress instead of starting a second one', async () => {
    const t = setup();
    const [first, second] = [t.controller.backUpNow(), t.controller.backUpNow()];
    expect(second).toBe(first);
    await first;
    expect(t.deps.buildBackup).toHaveBeenCalledOnce();
    // The next click starts a new run.
    await t.controller.backUpNow();
    expect(t.deps.buildBackup).toHaveBeenCalledTimes(2);
  });
});

describe('pickFolder', () => {
  it('asks for a writable folder and remembers it, keeping the rest of the config', async () => {
    const t = setup();
    await expect(t.controller.pickFolder()).resolves.toEqual({ bookmark: 'new-uri', name: 'New' });
    expect(t.folder.pickDirectory).toHaveBeenCalledWith({ write: true });
    expect(t.prefs.loadConfig()).toMatchObject({
      enabled: true,
      folderBookmark: 'new-uri',
      folderName: 'New'
    });
    // Picking is not a backup.
    expect(t.files.size).toBe(0);
  });

  it('gives the access to the previous folder back, after the new one is stored', async () => {
    const t = setup();
    let storedAtRelease: string | undefined;
    t.folder.releaseDirectory.mockImplementationOnce(async () => {
      storedAtRelease = t.prefs.loadConfig().folderBookmark;
    });
    await t.controller.pickFolder();
    expect(t.folder.releaseDirectory).toHaveBeenCalledTimes(1);
    expect(t.folder.releaseDirectory).toHaveBeenCalledWith({ bookmark: 'tree-uri', write: true });
    expect(storedAtRelease).toBe('new-uri');
  });

  it('keeps the access when the same folder is picked again', async () => {
    const t = setup();
    // Android: the same folder comes back as the same tree Uri, and that is
    // the grant the pick has just renewed.
    t.folder.pickDirectory.mockResolvedValueOnce({ bookmark: 'tree-uri', name: 'Backups' });
    await expect(t.controller.pickFolder()).resolves.toEqual({
      bookmark: 'tree-uri',
      name: 'Backups'
    });
    expect(t.folder.releaseDirectory).not.toHaveBeenCalled();
  });

  it('releases nothing on the first pick', async () => {
    const t = setup({ folderBookmark: null });
    await t.controller.pickFolder();
    expect(t.folder.releaseDirectory).not.toHaveBeenCalled();
    expect(t.prefs.loadConfig().folderBookmark).toBe('new-uri');
  });

  it('keeps the access to a folder another part of the app still uses', async () => {
    const t = setup();
    t.deps.isFolderInUse = vi.fn(async (bookmark: string) => bookmark === 'tree-uri');
    await t.controller.pickFolder();
    expect(t.deps.isFolderInUse).toHaveBeenCalledWith('tree-uri');
    expect(t.folder.releaseDirectory).not.toHaveBeenCalled();
    expect(t.prefs.loadConfig().folderBookmark).toBe('new-uri');
  });

  it('keeps the new folder when the release fails', async () => {
    const t = setup();
    t.folder.releaseDirectory.mockRejectedValueOnce(new Error('RELEASE_FAILED'));
    await expect(t.controller.pickFolder()).resolves.toEqual({ bookmark: 'new-uri', name: 'New' });
    expect(t.prefs.loadConfig().folderBookmark).toBe('new-uri');
    expect(t.logger.warn).toHaveBeenCalled();
  });

  it('changes and releases nothing when the dialog is cancelled', async () => {
    const t = setup();
    t.folder.pickDirectory.mockResolvedValueOnce({ cancelled: true } as never);
    await expect(t.controller.pickFolder()).resolves.toBeNull();
    expect(t.prefs.loadConfig().folderBookmark).toBe('tree-uri');
    expect(t.folder.releaseDirectory).not.toHaveBeenCalled();
  });
});

describe('pickFolderAndBackUp', () => {
  it('asks for a writable folder, remembers it and backs up into it', async () => {
    const t = setup();
    await expect(t.controller.pickFolderAndBackUp()).resolves.toMatchObject({
      status: 'backed-up'
    });
    expect(t.folder.pickDirectory).toHaveBeenCalledWith({ write: true });
    expect(t.prefs.loadConfig()).toMatchObject({ folderBookmark: 'new-uri', folderName: 'New' });
    expect(t.folder.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ bookmark: 'new-uri' })
    );
    // The folder that stopped working goes back to the system.
    expect(t.folder.releaseDirectory).toHaveBeenCalledWith({ bookmark: 'tree-uri', write: true });
  });

  it('changes nothing when the dialog is cancelled', async () => {
    const t = setup();
    t.folder.pickDirectory.mockResolvedValueOnce({ cancelled: true } as never);
    await expect(t.controller.pickFolderAndBackUp()).resolves.toBeNull();
    expect(t.prefs.loadConfig().folderBookmark).toBe('tree-uri');
    expect(t.files.size).toBe(0);
  });

  it('lets a folder the system gave no access to reach the caller', async () => {
    const t = setup();
    t.folder.pickDirectory.mockRejectedValueOnce(new Error('PICK_FAILED'));
    await expect(t.controller.pickFolderAndBackUp()).rejects.toThrow('PICK_FAILED');
  });
});

describe('clearState (logout, local wipe)', () => {
  it('captures the folder bookmark before the prefs wipe removes it', async () => {
    const t = setup();
    await t.controller.clearState();
    // The SAF tree Uri is unrecoverable once the config entry is gone: a late
    // read would leave the persisted WRITE grant in the OS until uninstall.
    expect(t.events.indexOf('load-config')).toBeLessThan(t.events.indexOf('prefs-clear'));
    expect(t.folder.releaseDirectory).toHaveBeenCalledWith({ bookmark: 'tree-uri', write: true });
  });

  it('wipes config, state, the folder grant, the phrase and the reminders, in that order', async () => {
    const t = setup();
    await t.controller.runIfDue({ now: NOW });
    t.events.length = 0;

    await t.controller.clearState();

    expect(t.events.filter((e) => e !== 'load-config')).toEqual([
      'prefs-clear',
      'release',
      'vault-clear',
      'reminders-cancel'
    ]);
    expect(Object.keys(t.store.dump())).toEqual(['reborn_auth_credentials']);
    expect(t.showAttention).toHaveBeenLastCalledWith(null);
  });

  it('still wipes the phrase when releasing the folder fails', async () => {
    const t = setup();
    t.folder.releaseDirectory.mockRejectedValueOnce(new Error('bridge down'));
    await expect(t.controller.clearState()).resolves.toBeUndefined();
    expect(t.vault.clear).toHaveBeenCalledOnce();
    expect(t.reminders.cancel).toHaveBeenCalledOnce();
    expect(t.logger.error).toHaveBeenCalled();
  });

  it('releases nothing when no folder was picked', async () => {
    const t = setup({ folderBookmark: null });
    await t.controller.clearState();
    expect(t.folder.releaseDirectory).not.toHaveBeenCalled();
    expect(t.vault.clear).toHaveBeenCalledOnce();
  });

  it('never throws: a failing wipe must not block the logout', async () => {
    const t = setup();
    t.vault.clear.mockRejectedValueOnce(new Error('keychain locked'));
    await expect(t.controller.clearState()).resolves.toBeUndefined();
    expect(t.logger.error).toHaveBeenCalled();
  });
});

describe('migrateScope (local -> account upgrade)', () => {
  it('carries the config and the phrase over to the account scope', async () => {
    const t = setup();
    const store = memoryStore({
      ['reborn-task:autoBackup:config:' + LOCAL_ID]: '{"enabled":true,"folderBookmark":"tree-uri"}'
    });
    const controller = createAutoBackupController({ ...t.deps, prefs: boundPrefs(store) });
    await controller.migrateScope(LOCAL_ID, ACCOUNT);
    expect(store.dump()).toEqual({
      ['reborn-task:autoBackup:config:' + ACCOUNT]: '{"enabled":true,"folderBookmark":"tree-uri"}'
    });
    expect(t.vault.migrateScope).toHaveBeenCalledWith(LOCAL_ID, ACCOUNT);
  });

  it('does nothing without a previous scope or when it is the same one', async () => {
    const t = setup();
    await t.controller.migrateScope(null, ACCOUNT);
    await t.controller.migrateScope(ACCOUNT, ACCOUNT);
    expect(t.vault.migrateScope).not.toHaveBeenCalled();
  });
});
