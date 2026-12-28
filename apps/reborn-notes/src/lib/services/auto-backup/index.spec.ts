/**
 * The wipe path of the auto-backup setup (`clearAutoBackupState`) used to be
 * pinned here at source level, because `__REBORN_NATIVE__` is a compile-time
 * define (false under vitest) and the native branch could not run. The path
 * now lives in the shared controller of `@reborn/backup`, where it runs for
 * real against fakes (`controller.test.ts`: the folder bookmark is read
 * before the prefs wipe, the grant is released with `write: true`, a failed
 * release does not block the vault wipe).
 *
 * What stays pinned here is that re/notes goes through that controller, on
 * native builds only, and what the web build does instead.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// The backup builder pulls the auth store (SvelteKit modules) - not under test.
vi.mock('$lib/services/export-import.service', () => ({ buildEncryptedBackup: vi.fn() }));
vi.mock('./watermark', () => ({ getLastDataChangeAt: vi.fn(async () => null) }));

import {
  backUpNow,
  clearAutoBackupState,
  migrateAutoBackupScope,
  pickBackupFolder,
  pickBackupFolderAndBackUp,
  runNotesAutoBackupIfDue
} from './index';

const src = readFileSync(resolve(__dirname, './index.ts'), 'utf-8');
const settingsPage = readFileSync(
  resolve(__dirname, '../../../routes/settings/backup/+page.svelte'),
  'utf-8'
);

describe('auto-backup wiring of re/notes (source-level)', () => {
  it('builds the shared controller on native builds only', () => {
    expect(src).toContain('__REBORN_NATIVE__ ? createController() : null');
    expect(src).toContain("app: 'reborn-notes'");
  });

  it('leaves the wipe to the controller, which knows its order', () => {
    const fn = src.slice(src.indexOf('export async function clearAutoBackupState'));
    expect(fn).toContain('await controller.clearState()');
  });

  it('reaches the native bridges only through lazy imports', () => {
    expect(src).not.toMatch(/^import .*native-folder-fs/m);
    expect(src).not.toMatch(/^import .*recovery-phrase-vault/m);
    expect(src).toContain("lazyFolderAccess(() => import('$lib/utils/native-folder-fs'))");
  });
});

describe('picking the backup folder', () => {
  // The controller stores the new folder and gives the access to the previous
  // one back to the system (`controller.test.ts`, "pickFolder"). A page that
  // asked the shell for a folder by itself would keep every folder ever
  // picked reachable until sign-out.
  it('goes through the shared controller, in Settings too', () => {
    const pick = src.slice(src.indexOf('export async function pickBackupFolder('));
    expect(pick.slice(0, 200)).toContain('return controller.pickFolder();');
    expect(settingsPage).toContain('picked = await pickBackupFolder();');
    expect(settingsPage).not.toContain('pickDirectory(');
  });

  it('keeps the access a linked sync folder still lives on', () => {
    // Android: the same folder is the same tree Uri and one persisted grant.
    expect(src).toContain('isFolderInUse: async (bookmark) =>');
    expect(src).toContain(
      "(await import('$lib/services/folder-sync.service')).isLinkedFolderBookmark(bookmark)"
    );
    expect(src).not.toMatch(/^import .*folder-sync\.service/m);
  });
});

describe('auto-backup on the web build', () => {
  it('skips every run: there is no unattended write target', async () => {
    await expect(runNotesAutoBackupIfDue()).resolves.toEqual({
      status: 'skipped',
      reason: 'no-destination'
    });
    await expect(backUpNow()).resolves.toEqual({ status: 'skipped', reason: 'no-destination' });
    await expect(pickBackupFolderAndBackUp()).resolves.toBeNull();
    await expect(pickBackupFolder()).resolves.toBeNull();
  });

  it('wipes and migrates without throwing', async () => {
    await expect(clearAutoBackupState()).resolves.toBeUndefined();
    await expect(migrateAutoBackupScope('local', 'account')).resolves.toBeUndefined();
    await expect(migrateAutoBackupScope(null, 'account')).resolves.toBeUndefined();
  });
});
