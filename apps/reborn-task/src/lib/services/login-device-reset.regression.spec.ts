import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * A sign-in clears the previous account's local data BEFORE its session
 * exists (found on the Android emulator, 2026-12-26).
 *
 * The session starts the first sync: the root layout reacts to `hasE2E` and
 * pulls. The clear used to sit in onStorageInit('login'), which AuthService
 * calls after the session. On a phone the native clean-up before the clear
 * takes long enough for the pull to store the account's lists and its first
 * tasks, and the clear then wiped them store by store. In 2 sign-ins of 6 the
 * device was left without its lists until the next sync, and once, with no
 * list at all, it made a new default list and pushed it to the account.
 *
 * The order itself is tested against the shared service
 * (packages/auth, AuthService.before-login-session.spec.ts). Source-level
 * here, like native-sign-out.regression.spec.ts: the auth service pulls in
 * IndexedDB, crypto and SvelteKit modules that are impractical to mount.
 * What is pinned: re/task hands its reset to that hook, the reset awaits the
 * clear, and the callback after the session no longer clears on top of it.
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

const service = () => read('lib/services/auth-operations.service.ts');

describe('sign-in: the local data is cleared before the session', () => {
	it('the auth service gets the reset as its before-session hook', () => {
		const init = between(service(), 'initializeAuthService(', ');');
		expect(init).toContain('this.resetDeviceForLogin.bind(this)');

		const wrapper = read('lib/auth/authService.ts');
		const construction = between(wrapper, 'new AuthService(', ');');
		expect(construction).toContain('onBeforeLoginSession');
	});

	it('the reset awaits the clear and only then counts as done', () => {
		const reset = between(
			service(),
			'private async resetDeviceForLogin()',
			'* Initialize storage callback'
		);
		const traces = reset.indexOf('await clearNativeAccountTraces()');
		const clear = reset.indexOf('await clearAllUserData()');
		const done = reset.indexOf('this.deviceResetForLogin = true');
		expect(traces, 'native traces are not awaited').toBeGreaterThan(-1);
		expect(clear, 'the clear is not awaited').toBeGreaterThan(traces);
		expect(done, 'the reset is marked done before the clear').toBeGreaterThan(clear);
		// A database this page has not opened yet is opened, not skipped.
		expect(reset).toContain("await initializeStorage('task')");
	});

	it('the callback after the session clears only when the reset did not run', () => {
		const storageInit = between(service(), 'private async onStorageInit(', '// Import only stores');
		const clear = storageInit.indexOf('clearAllUserData()');
		const guard = storageInit.indexOf('if (!alreadyReset) {');
		expect(guard, 'the fallback guard is missing').toBeGreaterThan(-1);
		expect(clear, 'the clear is outside the fallback guard').toBeGreaterThan(guard);
		// One clear in the callback, the one inside the guard.
		expect(storageInit.match(/await clearAllUserData\(\)/g)).toHaveLength(1);
		// The marker is spent by the sign-in that set it.
		expect(storageInit).toContain('this.deviceResetForLogin = false');
	});
});
