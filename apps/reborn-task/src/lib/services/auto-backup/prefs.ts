/**
 * Device-local config and runtime state of the automated backup in re/task:
 * the shared prefs of `@reborn/backup` (why `localStorage`, why per user, why
 * never synced: `prefs.ts` there) under the `reborn-task:autoBackup:*` keys.
 *
 * The scope is the account's user id or the local-only pseudo user id. re/task
 * keeps the account id in `user_profile.id` of `reborn_auth_credentials`: the
 * entry's own `id` is the constant `'currentUser'` there (`@reborn/auth`), so
 * reading it as re/notes does would put every account of the device under one
 * scope.
 */

import {
	accountIdFromUserProfile,
	createAutoBackupPrefs,
	DEFAULT_FOLDER_AUTO_BACKUP_CONFIG,
	type FolderAutoBackupConfig
} from '@reborn/backup';

/** The auto-backup config of re/task: the shared tunables plus the chosen folder. */
export type TaskAutoBackupConfig = FolderAutoBackupConfig;

export const DEFAULT_TASK_AUTO_BACKUP_CONFIG: TaskAutoBackupConfig =
	DEFAULT_FOLDER_AUTO_BACKUP_CONFIG;

/** The prefs of re/task, as the shared controller takes them. */
export const autoBackupPrefs = createAutoBackupPrefs({
	app: 'reborn-task',
	readAccountId: accountIdFromUserProfile
});

export const autoBackupScopeId = autoBackupPrefs.scopeId;
export const loadAutoBackupConfig = autoBackupPrefs.loadConfig;
export const saveAutoBackupConfig = autoBackupPrefs.saveConfig;
export const loadAutoBackupState = autoBackupPrefs.loadState;
export const saveAutoBackupState = autoBackupPrefs.saveState;
export const setPhraseChangedNotice = autoBackupPrefs.setPhraseChangedNotice;
export const hasPhraseChangedNotice = autoBackupPrefs.hasPhraseChangedNotice;
export const clearPhraseChangedNotice = autoBackupPrefs.clearPhraseChangedNotice;
