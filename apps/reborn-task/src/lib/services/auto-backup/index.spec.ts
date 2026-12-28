/**
 * The automatic backup of re/task runs through the shared controller of
 * `@reborn/backup`, whose native paths are tested there against fakes
 * (`controller.test.ts`: the gates of a run, the wipe order, "back up now").
 * `__REBORN_NATIVE__` is a compile-time define (false under vitest), so here:
 * what the web build does, and source-level pins of the wiring that only a
 * native build executes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
	backUpNow,
	clearAutoBackupState,
	migrateAutoBackupScope,
	pickBackupFolder,
	pickBackupFolderAndBackUp,
	runTaskAutoBackupIfDue
} from './index';

const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf-8');
const src = read('./index.ts');
const authOperations = read('../auth-operations.service.ts');
const lockPage = read('../../../routes/auth/lock/+page.svelte');
const layout = read('../../../routes/+layout.svelte');
const settingsPage = read('../../../routes/settings/backup/+page.svelte');

/** Each of `marks` must be in `text`, after the one before. */
function expectInOrder(text: string, marks: string[]): void {
	let last = -1;
	for (const mark of marks) {
		const at = text.indexOf(mark, last + 1);
		expect(at, mark).toBeGreaterThan(last);
		last = at;
	}
}

/** The body of a method of the auth service, up to the next doc comment. */
function method(name: string): string {
	const start = authOperations.indexOf(`async ${name}(`);
	expect(start, name).toBeGreaterThan(-1);
	const end = authOperations.indexOf('\n\t/**', start);
	return authOperations.slice(start, end === -1 ? undefined : end);
}

beforeEach(() => {
	localStorage.clear();
});

describe('auto-backup wiring of re/task (source-level)', () => {
	it('builds the shared controller on native builds only', () => {
		expect(src).toContain('__REBORN_NATIVE__ ? createController() : null');
		expect(src).toContain("app: 'reborn-task'");
	});

	it("seals the app's own portable backup with the recovery phrase", () => {
		expect(src).toContain('(await dataExportService.buildPortableBackup(phrase)).blob');
	});

	it('reaches the native bridges and the export only through lazy imports', () => {
		expect(src).not.toMatch(/^import .*native-folder-fs/m);
		expect(src).not.toMatch(/^import .*recovery-phrase-vault/m);
		expect(src).not.toMatch(/^import .*data-export\.service/m);
		expect(src).toContain("lazyFolderAccess(() => import('$lib/utils/native-folder-fs'))");
	});
});

describe('picking the backup folder', () => {
	// The controller stores the new folder and gives the access to the
	// previous one back to the system (`controller.test.ts`, "pickFolder"). A
	// page that asked the shell for a folder by itself would keep every folder
	// ever picked reachable until sign-out.
	it('goes through the shared controller, in Settings too', () => {
		const pick = src.slice(src.indexOf('export async function pickBackupFolder('));
		expect(pick.slice(0, 200)).toContain('return controller.pickFolder();');
		expect(settingsPage).toContain('picked = await pickBackupFolder();');
		expect(settingsPage).not.toContain('pickDirectory(');
	});
});

describe('the backup setup leaves the device with the account', () => {
	// The setup is keyed by the user id in `reborn_auth_credentials`, which
	// authLogout() removes: a wipe after it finds nothing to wipe and leaves
	// the folder grant and the recovery phrase to the next account.
	it.each(['logout', 'signOutLocally', 'logoutAllDevices'])(
		'%s wipes it before the credentials go',
		(name) => {
			expectInOrder(method(name), ['await this.clearAutoBackup();', 'await authLogout(']);
		}
	);

	it('wipes through the service, without failing the sign-out', () => {
		const helper = method('clearAutoBackup');
		expectInOrder(helper, [
			'try {',
			"await import('$lib/services/auto-backup')",
			'await clearAutoBackupState();',
			'} catch'
		]);
	});

	it('a passcode reset wipes it while the local markers still name the user', () => {
		const reset = lockPage.slice(lockPage.indexOf('async function handleReset'));
		expectInOrder(reset, ['await clearAutoBackupState();', 'clearLocalModeMarkers();']);
	});
});

describe('the backup setup follows the local session into the account', () => {
	it('reads the local scope before the account credentials land, then re-keys it', () => {
		expectInOrder(method('completeLocalUpgrade'), [
			'const localBackupScopeId = autoBackupScopeId();',
			'await storage.saveCredentials({',
			'await migrateAutoBackupScope(localBackupScopeId, user.id);',
			'clearLocalModeMarkers();'
		]);
	});
});

describe('when the backup runs', () => {
	it('after the unlock sync settled, whatever its result', () => {
		const effect = layout.slice(layout.indexOf('const runSync = async () => {'));
		// The promise of the catch never rejects, so its `then` always runs.
		expectInOrder(effect, [
			'const unlockSync = runSync().catch(',
			'void unlockSync.then(() => runTaskAutoBackupIfDue());'
		]);
	});

	it('on every return to the app, before the gate of the sync', () => {
		const resume = layout.slice(layout.indexOf('offResume = platform.lifecycle.onResume('));
		expectInOrder(resume, [
			'void runTaskAutoBackupIfDue();',
			'if (!$session?.isAuthenticated || !navigator.onLine) return;'
		]);
	});

	it('publishes a device-only phrase only after a pull that saw the server', () => {
		expect(layout.match(/if \(fetched\) markSettingsPullSucceeded\(\);/g)).toHaveLength(2);
		// Both settings pulls of the layout read `fetched`.
		expect(layout.match(/syncedSettings\.pullAndMerge\(\)/g)).toHaveLength(2);
		expect(layout.match(/fetched \} = await syncedSettings\.pullAndMerge\(\)/g)).toHaveLength(2);
	});
});

describe('auto-backup on the web build', () => {
	it('skips every run: there is no unattended write target', async () => {
		await expect(runTaskAutoBackupIfDue()).resolves.toEqual({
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
