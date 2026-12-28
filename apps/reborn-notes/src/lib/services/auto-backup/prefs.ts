/**
 * Device-local config and runtime state of the automated backup in re/notes:
 * the shared prefs of `@reborn/backup` (why `localStorage`, why per user, why
 * never synced: `prefs.ts` there) under the `reborn-notes:autoBackup:*` keys.
 *
 * The scope is the account's user id, which re/notes keeps in the `id` of
 * `reborn_auth_credentials`, or the local-only pseudo user id.
 */

import {
  accountIdFromCredentialsId,
  createAutoBackupPrefs,
  DEFAULT_FOLDER_AUTO_BACKUP_CONFIG,
  type FolderAutoBackupConfig
} from '@reborn/backup';

export type { KeyValueStore } from '@reborn/backup';

/** The auto-backup config of re/notes: the shared tunables plus the chosen folder. */
export type NotesAutoBackupConfig = FolderAutoBackupConfig;

export const DEFAULT_NOTES_AUTO_BACKUP_CONFIG: NotesAutoBackupConfig =
  DEFAULT_FOLDER_AUTO_BACKUP_CONFIG;

/** The prefs of re/notes, as the shared controller takes them. */
export const autoBackupPrefs = createAutoBackupPrefs({
  app: 'reborn-notes',
  readAccountId: accountIdFromCredentialsId
});

export const autoBackupScopeId = autoBackupPrefs.scopeId;
export const loadAutoBackupConfig = autoBackupPrefs.loadConfig;
export const saveAutoBackupConfig = autoBackupPrefs.saveConfig;
export const loadAutoBackupState = autoBackupPrefs.loadState;
export const saveAutoBackupState = autoBackupPrefs.saveState;
export const setPhraseChangedNotice = autoBackupPrefs.setPhraseChangedNotice;
export const hasPhraseChangedNotice = autoBackupPrefs.hasPhraseChangedNotice;
export const clearPhraseChangedNotice = autoBackupPrefs.clearPhraseChangedNotice;
export const migrateAutoBackupPrefsScope = autoBackupPrefs.migrateScope;
export const clearAutoBackupPrefs = autoBackupPrefs.clear;
