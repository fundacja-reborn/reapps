import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';

/**
 * The auth guard's loop protection (a redirect in progress, too many
 * redirects) may only stop a second redirect. A session that passes must
 * pass at once: when the protection came first, a page opened within 500 ms
 * of a redirect was refused without a redirect of its own and the task page
 * stayed on "Task not found" (re/task on the Mac, a reminder clicked while
 * the app was closed).
 *
 * The guard decides on the session manager's state, not on the `session`
 * store, which attaches to the manager up to 100 ms late: a reload of an app
 * page in local-only mode reached the guard first, and the store's
 * placeholder sent the user to the sign-in page (found 2026-12-25).
 */

const { goto, session, manager } = vi.hoisted(() => ({
	goto: vi.fn(async () => undefined),
	session: { store: null as unknown as ReturnType<typeof writable> },
	manager: {
		/** What the session manager holds; `null` = there is no manager. */
		current: null as Record<string, unknown> | null
	}
}));

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/paths', () => ({ base: '' }));
vi.mock('$lib/utils/navigation', () => ({ goto }));
vi.mock('$lib/stores/auth.store', async () => {
	const { writable } = await import('svelte/store');
	session.store = writable({});
	return { session: session.store };
});
vi.mock('$lib/services/auth-operations.service', () => ({
	authOperationsService: {
		getSessionManager: () => {
			if (!manager.current) throw new Error('SessionManager not initialized');
			return { getCurrentSession: () => manager.current };
		}
	}
}));
vi.mock('@reborn/crypto', () => ({ cryptoManager: { isAppLockLocked: () => false } }));

const { authGuard } = await import('./auth');

const signedIn = {
	isInitialized: true,
	isLoading: false,
	isAuthenticated: true,
	hasE2E: true,
	isLocalOnly: false
};
const keyLocked = { ...signedIn, hasE2E: false };
const signedOut = { ...signedIn, isAuthenticated: false, hasE2E: false };
const localOnly = { ...signedOut, isLocalOnly: true, hasE2E: true };
/** What the `session` store holds until it attaches to the manager. */
const placeholder = { ...signedOut, isInitialized: false };
/** The first step of the start-up: initialized, nobody decided yet. */
const starting = { ...signedOut, isLoading: true };

describe('authGuard', () => {
	beforeEach(async () => {
		goto.mockClear();
		session.store.set(placeholder);
		// Let the 500 ms "redirect in progress" window of an earlier test close.
		await new Promise((resolve) => setTimeout(resolve, 520));
		window.history.replaceState(null, '', '/all');
	});

	it('lets a signed-in session with its key through', async () => {
		manager.current = signedIn;
		expect(await authGuard({ requireE2E: true })).toBe(true);
		expect(goto).not.toHaveBeenCalled();
	});

	it('sends a session without its key to the unlock screen', async () => {
		manager.current = keyLocked;
		expect(await authGuard({ requireE2E: true, returnTo: '/tasks/t1' })).toBe(false);
		expect(goto).toHaveBeenCalledWith('/auth/unlock?returnTo=%2Ftasks%2Ft1');
	});

	it('lets a session that passes through right after a redirect', async () => {
		// Start-up redirects a visitor who is not signed in...
		manager.current = signedOut;
		expect(await authGuard({ requireE2E: true, returnTo: '/all' })).toBe(false);
		expect(goto).toHaveBeenCalledTimes(1);

		// ...then, within 500 ms, a clicked reminder opens a task.
		manager.current = signedIn;
		expect(await authGuard({ requireE2E: true, returnTo: '/tasks/t1' })).toBe(true);
		expect(goto).toHaveBeenCalledTimes(1);
	});

	it('still does not redirect twice while a redirect is in progress', async () => {
		manager.current = signedOut;
		expect(await authGuard({ returnTo: '/all' })).toBe(false);
		expect(await authGuard({ returnTo: '/today' })).toBe(false);
		expect(goto).toHaveBeenCalledTimes(1);
	});

	describe('a reload in local-only mode', () => {
		it('passes on what the session manager holds, whatever the store still shows', async () => {
			// The store has not attached yet: not signed in, not local-only.
			session.store.set(placeholder);
			manager.current = localOnly;

			expect(await authGuard({ requireE2E: true, returnTo: '/all' })).toBe(true);
			expect(goto).not.toHaveBeenCalled();
		});

		it('waits for a start-up that has not decided yet', async () => {
			manager.current = starting;
			setTimeout(() => {
				manager.current = localOnly;
			}, 120);

			expect(await authGuard({ requireE2E: true, returnTo: '/all' })).toBe(true);
			expect(goto).not.toHaveBeenCalled();
		});

		it('does not wait once the start-up found nobody', async () => {
			manager.current = signedOut;
			const startedAt = Date.now();

			expect(await authGuard({ requireE2E: true, returnTo: '/all' })).toBe(false);

			// A wait would take the full 1.5 s: this session never becomes decided.
			expect(Date.now() - startedAt).toBeLessThan(1_000);
			expect(goto).toHaveBeenCalledWith('/auth/login?returnTo=%2Fall');
		});

		it('gives up on a start-up that never decides', async () => {
			manager.current = starting;

			expect(await authGuard({ requireE2E: true, returnTo: '/all' })).toBe(false);

			expect(goto).toHaveBeenCalledWith('/auth/login?returnTo=%2Fall');
		}, 5_000);
	});

	it('falls back to the store when there is no session manager', async () => {
		manager.current = null;
		session.store.set(signedIn);

		expect(await authGuard({ requireE2E: true })).toBe(true);
		expect(goto).not.toHaveBeenCalled();
	});
});
