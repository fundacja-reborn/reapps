import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';

/**
 * The auth guard's loop protection (a redirect in progress, too many
 * redirects) may only stop a second redirect. A session that passes must
 * pass at once: when the protection came first, a page opened within 500 ms
 * of a redirect was refused without a redirect of its own and the task page
 * stayed on "Task not found" (re/task on the Mac, a reminder clicked while
 * the app was closed).
 */

const { goto, session } = vi.hoisted(() => ({
	goto: vi.fn(async () => undefined),
	session: { store: null as unknown as ReturnType<typeof writable> }
}));

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/paths', () => ({ base: '' }));
vi.mock('$lib/utils/navigation', () => ({ goto }));
vi.mock('$lib/stores/auth.store', async () => {
	const { writable } = await import('svelte/store');
	session.store = writable({});
	return { session: session.store };
});
vi.mock('@reborn/crypto', () => ({ cryptoManager: { isAppLockLocked: () => false } }));

const { authGuard } = await import('./auth');

const signedIn = { isInitialized: true, isAuthenticated: true, hasE2E: true, isLocalOnly: false };
const keyLocked = { ...signedIn, hasE2E: false };
const signedOut = { ...signedIn, isAuthenticated: false, hasE2E: false };

describe('authGuard', () => {
	beforeEach(async () => {
		goto.mockClear();
		// Let the 500 ms "redirect in progress" window of an earlier test close.
		await new Promise((resolve) => setTimeout(resolve, 520));
		window.history.replaceState(null, '', '/all');
	});

	it('lets a signed-in session with its key through', async () => {
		session.store.set(signedIn);
		expect(await authGuard({ requireE2E: true })).toBe(true);
		expect(goto).not.toHaveBeenCalled();
	});

	it('sends a session without its key to the unlock screen', async () => {
		session.store.set(keyLocked);
		expect(await authGuard({ requireE2E: true, returnTo: '/tasks/t1' })).toBe(false);
		expect(goto).toHaveBeenCalledWith('/auth/unlock?returnTo=%2Ftasks%2Ft1');
	});

	it('lets a session that passes through right after a redirect', async () => {
		// Start-up redirects while the session store still trails the session...
		session.store.set(signedOut);
		expect(await authGuard({ requireE2E: true, returnTo: '/all' })).toBe(false);
		expect(goto).toHaveBeenCalledTimes(1);

		// ...then, within 500 ms, a clicked reminder opens a task.
		session.store.set(signedIn);
		expect(await authGuard({ requireE2E: true, returnTo: '/tasks/t1' })).toBe(true);
		expect(goto).toHaveBeenCalledTimes(1);
	});

	it('still does not redirect twice while a redirect is in progress', async () => {
		session.store.set(signedOut);
		expect(await authGuard({ returnTo: '/all' })).toBe(false);
		expect(await authGuard({ returnTo: '/today' })).toBe(false);
		expect(goto).toHaveBeenCalledTimes(1);
	});
});
