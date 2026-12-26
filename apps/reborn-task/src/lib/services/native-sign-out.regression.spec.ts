import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

/**
 * Audit 015 N3 + N4 - which paths clear what the phone keeps of the account:
 * reminders (planned and shown, with task titles) and files exported through
 * the share sheet. All of it goes through `clearNativeAccountTraces`
 * (native-account-cleanup.spec.ts), the phone halves are tested against
 * mocked plugins (native-reminders.spec.ts, @reborn/platform shell.spec.ts).
 *
 * Source-level, like start-page.regression.spec.ts in re/notes: the auth
 * service and the pages pull in IndexedDB, crypto and SvelteKit modules that
 * are impractical to mount here, and under vitest the native build flag is
 * the web's `false`. What is pinned: each path awaits the clean-up before its
 * hard redirect, and nothing calls half of it directly.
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

/** The clean-up is awaited, and before the hard redirect that drops the page. */
function expectCleanupBeforeRedirect(body: string): void {
	const cleanup = body.indexOf('await clearNativeAccountTraces()');
	const redirect = body.indexOf('window.location.href = ');
	expect(cleanup, 'await clearNativeAccountTraces() missing').toBeGreaterThan(-1);
	expect(redirect, 'hard redirect missing').toBeGreaterThan(cleanup);
}

const service = () => read('lib/services/auth-operations.service.ts');

/** The device half shared by every sign-out: tokens, traces, local data, redirect. */
const deviceHalf = () =>
	between(service(), 'private async clearDeviceAfterSignOut()', 'async logoutAllDevices()');
const DEVICE_HALF_CALL = 'await this.clearDeviceAfterSignOut()';

describe('the account leaves the device: reminders and exported files go', () => {
	it('the device half of a sign-out cleans up before its hard redirect', () => {
		expectCleanupBeforeRedirect(deviceHalf());
	});

	it('logout', () => {
		expect(between(service(), 'async logout() {', 'async signOutLocally()')).toContain(
			DEVICE_HALF_CALL
		);
	});

	it('logout everywhere', () => {
		expect(between(service(), 'async logoutAllDevices() {', 'async unlockE2E(')).toContain(
			DEVICE_HALF_CALL
		);
	});

	it('sign-out with no server call (account deleted, password changed)', () => {
		expect(
			between(service(), 'async signOutLocally() {', 'private async clearDeviceAfterSignOut()')
		).toContain(DEVICE_HALF_CALL);
	});

	it("another account's login replaces the previous one's data", () => {
		// Before the session of the new account (login-device-reset.regression.spec.ts).
		const loginWipe = between(
			service(),
			'private async resetDeviceForLogin()',
			'await clearAllUserData();'
		);
		expect(loginWipe).toContain('await clearNativeAccountTraces()');
		// The fallback for a path that skipped the reset cleans up as well.
		const fallback = between(service(), 'if (!alreadyReset) {', 'clearAllUserData();');
		expect(fallback).toContain('await clearNativeAccountTraces()');
	});

	it('account deletion', () => {
		const page = read('routes/settings/security/delete-account/+page.svelte');
		expect(between(page, 'async function handleDelete()', '</script>')).toContain(
			'await authOperationsService.signOutLocally()'
		);
	});

	it('passcode reset (local-only data wipe)', () => {
		const page = read('routes/auth/lock/+page.svelte');
		expectCleanupBeforeRedirect(between(page, 'async function handleReset()', '</script>'));
	});

	it('the clean-up covers both reminders and exports', () => {
		const cleanup = read('lib/services/native-account-cleanup.ts');
		expect(cleanup).toMatch(
			/Promise\.all\(\[cancelNativeReminders\(\), purgeNativeExports\(\)\]\)/
		);
	});

	it('no sign-out path calls only half of it', () => {
		// The definitions, the clean-up itself and the export wrapper.
		const allowed = new Set([
			'lib/services/native-reminders.ts',
			'lib/services/native-account-cleanup.ts',
			'lib/utils/download.ts'
		]);
		const offenders = sourceFiles(SRC)
			.filter((file) => !allowed.has(file))
			.filter((file) => /\b(cancelNativeReminders|purgeExportCache)\(/.test(read(file)));
		expect(offenders).toEqual([]);
	});
});

/**
 * Account-deletion audit, 2026-12-25. The delete-account and password pages
 * each carried their own copy of the sign-out and both left `access_token` in
 * localStorage. With the credentials gone, the next start took the leftover
 * token for a session and showed an unlock screen with no username, for an
 * account that could not be unlocked (after a deletion: no longer existed).
 */
describe('a sign-out leaves no session behind', () => {
	it('the device half drops the access token', () => {
		expect(deviceHalf()).toContain("localStorage.removeItem('access_token')");
	});

	it('a password change signs the device out through the service', () => {
		const page = read('routes/settings/security/password/+page.svelte');
		expect(between(page, 'async function handleSubmit()', '</script>')).toContain(
			'await authOperationsService.signOutLocally()'
		);
	});

	it('no page signs out by hand', () => {
		// The auth layer's logout clears the key and the stored credentials only.
		// Pages reach it through authOperationsService, which does the rest.
		const offenders = sourceFiles(SRC)
			.filter((file) => file.startsWith('routes/'))
			.filter((file) => read(file).includes("from '$lib/auth'"));
		expect(offenders).toEqual([]);
	});
});

describe('start-up sweep of exported files', () => {
	it('runs deferred, in the native branch, and spares an export of this run', () => {
		const layout = read('routes/+layout.svelte');
		const native = between(layout, 'if (__REBORN_NATIVE__) {\n\t\t\t// App Lock', 'return () => {');
		const timer = between(native, 'deferredBootTimer = setTimeout(', '}, 3000);');
		expect(timer).toContain('void purgeNativeExports({ earlierRunsOnly: true })');
	});
});

describe('locking the app keeps the reminders (guideline 66, decided 2026-12-07)', () => {
	it('lockNow neither ends reminders nor removes exports', () => {
		const lockNow = between(
			read('lib/services/app-lock.service.ts'),
			'export function lockNow(): void {',
			'\n}'
		);
		expect(lockNow).not.toMatch(/clearNativeAccountTraces|cancelNativeReminders|purge/);
	});
});

/** `.ts` / `.svelte` sources under src/, relative to it, specs excluded. */
function sourceFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			out.push(...sourceFiles(path));
		} else if (/\.(ts|svelte)$/.test(name) && !/\.(spec|test)\.ts$/.test(name)) {
			out.push(relative(SRC, path));
		}
	}
	return out.sort();
}
