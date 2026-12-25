import { get, writable } from 'svelte/store';

export const sessionExpired = writable(false);

/**
 * The session ended because the account was deleted from another device: the
 * refresh endpoint said so (`account_deleted`). A flavour of `sessionExpired`,
 * which is set with it, so everything that pauses for an expired session does
 * the same here; the banner, its dialog and the sync status read this to say
 * what happened and to offer a sign-out instead of a password.
 *
 * It stays set for as long as the page lives, and keeps `sessionExpired` set
 * with it: start-up and sign-in code clear `sessionExpired` freely, and after
 * that the refresh wrapper answers from its memo without asking the server
 * again, so the reason would be lost. Nothing can bring this session back;
 * both flags go with the page at sign-out (hard redirect).
 */
export const accountDeleted = writable(false);

sessionExpired.subscribe((expired) => {
	if (!expired && get(accountDeleted)) sessionExpired.set(true);
});
