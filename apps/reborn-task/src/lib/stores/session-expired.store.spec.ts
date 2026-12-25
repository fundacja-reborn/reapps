import { describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { accountDeleted, sessionExpired } from './session-expired.store';

/**
 * Start-up and sign-in code clear `sessionExpired` at will (initializeAuth, the
 * login page, a storage event). For an ordinary expiry that is right. For a
 * deleted account it used to lose the reason: the refresh wrapper then answers
 * from its memo, the server is not asked again, and the banner fell back to
 * "Session expired - click to sign in again" (found in the browser, 2026-12-25).
 */
describe('session-expired store', () => {
	it('an ordinary expiry can be cleared', () => {
		sessionExpired.set(true);
		sessionExpired.set(false);
		expect(get(sessionExpired)).toBe(false);
		expect(get(accountDeleted)).toBe(false);
	});

	it('a deleted account keeps the session ended, whoever clears the flag', () => {
		accountDeleted.set(true);
		sessionExpired.set(true);

		sessionExpired.set(false);

		expect(get(sessionExpired)).toBe(true);
		expect(get(accountDeleted)).toBe(true);
	});
});
