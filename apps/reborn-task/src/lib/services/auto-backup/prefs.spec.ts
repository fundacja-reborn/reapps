/**
 * The auto-backup setup of re/task is keyed per user. The user id sits in a
 * different place of `reborn_auth_credentials` than in re/notes
 * (`user_profile.id`; the entry's own `id` is the constant `'currentUser'`),
 * so this pins the scope against the adapter that really writes the entry: a
 * scope of `'currentUser'` would hand the next account on the device the
 * previous one's folder and recovery phrase.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { AuthStorageAdapter } from '$lib/auth/adapters/authStorage';
import { LOCAL_MODE_KEY, LOCAL_USER_ID_KEY } from '$lib/stores/local-mode.store';
import {
	autoBackupPrefs,
	autoBackupScopeId,
	DEFAULT_TASK_AUTO_BACKUP_CONFIG,
	loadAutoBackupConfig,
	saveAutoBackupConfig
} from './prefs';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';
const LOCAL_ID = '33333333-3333-4333-8333-333333333333';

/** Credentials as the sign-in writes them (`AuthService.saveAuthCredentials`). */
async function signIn(userId: string): Promise<void> {
	const now = new Date().toISOString();
	await new AuthStorageAdapter().saveCredentials({
		id: 'currentUser',
		encrypted_master_key: 'iv:ciphertext',
		master_key_salt: 'salt',
		user_profile: { id: userId, username: 'smoke', created_at: now, updated_at: now }
	});
}

beforeEach(() => {
	localStorage.clear();
});

describe('auto-backup scope of re/task', () => {
	it('is the account user id, never the constant storage id of the credentials', async () => {
		await signIn(ACCOUNT_A);
		expect(autoBackupScopeId()).toBe(ACCOUNT_A);
	});

	it('is the local pseudo user id in local-only mode', () => {
		localStorage.setItem(LOCAL_MODE_KEY, '1');
		localStorage.setItem(LOCAL_USER_ID_KEY, LOCAL_ID);
		expect(autoBackupScopeId()).toBe(LOCAL_ID);
	});

	it('has no scope without a session', () => {
		expect(autoBackupScopeId()).toBeNull();
		expect(loadAutoBackupConfig()).toEqual(DEFAULT_TASK_AUTO_BACKUP_CONFIG);
	});

	it('keeps the setup under the re/task keys of that user', async () => {
		await signIn(ACCOUNT_A);
		saveAutoBackupConfig({ ...loadAutoBackupConfig(), enabled: true, folderBookmark: 'tree-uri' });
		expect(localStorage.getItem(`reborn-task:autoBackup:config:${ACCOUNT_A}`)).toContain(
			'"folderBookmark":"tree-uri"'
		);
	});

	it("never shows the next account the previous one's folder", async () => {
		await signIn(ACCOUNT_A);
		saveAutoBackupConfig({ ...loadAutoBackupConfig(), enabled: true, folderBookmark: 'folder-a' });
		// Session expiry, then another account signs in on the same device.
		await signIn(ACCOUNT_B);
		expect(loadAutoBackupConfig()).toEqual(DEFAULT_TASK_AUTO_BACKUP_CONFIG);
	});

	it('carries the setup from the local session to the account on upgrade', () => {
		localStorage.setItem(LOCAL_MODE_KEY, '1');
		localStorage.setItem(LOCAL_USER_ID_KEY, LOCAL_ID);
		saveAutoBackupConfig({ ...loadAutoBackupConfig(), enabled: true, folderBookmark: 'tree-uri' });

		autoBackupPrefs.migrateScope(LOCAL_ID, ACCOUNT_A);

		expect(localStorage.getItem(`reborn-task:autoBackup:config:${LOCAL_ID}`)).toBeNull();
		expect(localStorage.getItem(`reborn-task:autoBackup:config:${ACCOUNT_A}`)).toContain(
			'"enabled":true'
		);
	});
});
