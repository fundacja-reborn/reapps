import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { ACCOUNT_LOCAL_STORAGE } from '@reborn/storage';

/**
 * re/notes and re/task share one account and, on the web, one origin. Signing
 * out of re/task (or deleting the account in it) cleared only its own
 * database: what re/notes kept of the same account stayed in the browser, and
 * so did `reborn_user_settings`, which nothing ever removed (audit 2026-12-25).
 *
 * Source-level, like native-sign-out.regression.spec.ts: the auth service
 * pulls in IndexedDB, crypto and SvelteKit modules that are impractical to
 * mount here. The clean-up itself is tested in @reborn/storage
 * (peer-app-data.spec.ts).
 */

const SRC = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(SRC, path), 'utf-8');

function between(src: string, from: string, to: string): string {
	const start = src.indexOf(from);
	expect(start, `not found: ${from}`).toBeGreaterThan(-1);
	const end = src.indexOf(to, start + from.length);
	expect(end, `not found after ${from}: ${to}`).toBeGreaterThan(start);
	return src.slice(start, end);
}

describe('signing out removes the account from this device, not only from re/task', () => {
	const deviceHalf = between(
		read('lib/services/auth-operations.service.ts'),
		'private async clearDeviceAfterSignOut()',
		'async logoutAllDevices()'
	);

	it('clears what re/notes keeps, after its own data and before the hard redirect', () => {
		const own = deviceHalf.indexOf('await clearAllUserData()');
		const other = deviceHalf.indexOf("await clearPeerAppData('task')");
		const redirect = deviceHalf.indexOf('window.location.href = ');
		expect(own).toBeGreaterThan(-1);
		expect(other, "await clearPeerAppData('task') missing").toBeGreaterThan(own);
		expect(redirect, 'hard redirect missing').toBeGreaterThan(other);
	});

	it('removes its own account entries in localStorage', () => {
		expect(deviceHalf).toContain("clearAccountLocalStorage('task')");
	});

	it('a failure of its own clear does not skip the other app', () => {
		// Two separate try blocks: the first catch comes before the second try.
		const own = deviceHalf.indexOf('await clearAllUserData()');
		const other = deviceHalf.indexOf("await clearPeerAppData('task')");
		const inBetween = deviceHalf.slice(own, other);
		const firstCatch = inBetween.indexOf('} catch (error: unknown) {');
		const secondTry = inBetween.lastIndexOf('try {');
		expect(firstCatch).toBeGreaterThan(-1);
		expect(secondTry).toBeGreaterThan(firstCatch);
	});
});

describe('the shared list names the key this app writes', () => {
	it('reborn_user_settings', () => {
		expect(read('lib/auth/adapters/authStorage.ts')).toContain(
			"SETTINGS_KEY = 'reborn_user_settings'"
		);
		expect(ACCOUNT_LOCAL_STORAGE.task.keys).toEqual(['reborn_user_settings']);
		expect(ACCOUNT_LOCAL_STORAGE.task.prefixes).toEqual([]);
	});
});
