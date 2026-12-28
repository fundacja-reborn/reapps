import { writable } from 'svelte/store';
import { browser } from '$app/environment';

/**
 * Local-only / no-account mode primitives for Reborn Task.
 *
 * The on/off marker and the device-scoped user id live in localStorage under
 * the SAME keys as reborn-notes, so entering local mode in one app is visible
 * to the other on the same origin (cross-app SSO), exactly like
 * `reborn_auth_credentials`. See planning/local-only-no-account-plan.md.
 *
 * `localOnly` is a one-way writable set by `authOperationsService`
 * (enterLocalMode / boot restore / upgrade / login) so the sync layer can gate
 * itself without importing the auth store - mirrors reborn-notes' `localOnly`
 * and avoids an auth <-> sync import cycle.
 */

export const LOCAL_MODE_KEY = 'reborn_local_mode';
export const LOCAL_USER_ID_KEY = 'reborn_local_user_id';

/** v4-shaped UUID matcher - mirrors the shape idb-cleanup's repairUserId expects. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Read or lazily create the device-scoped local user id. Used as `user_id` for
 * records created in local-only mode so FK-shaped fields and shadow-index
 * repair keep working before any server account exists.
 */
export function getOrCreateLocalUserId(): string {
	const existing = localStorage.getItem(LOCAL_USER_ID_KEY);
	if (existing && UUID_RE.test(existing)) return existing;
	const id = crypto.randomUUID();
	localStorage.setItem(LOCAL_USER_ID_KEY, id);
	return id;
}

/**
 * Synchronous snapshot of the persisted local-mode markers. A real account
 * session always wins over the marker, so callers must check for credentials
 * first (the boot path in `initializeAuth` does exactly that).
 */
export function readLocalModeFromStorage(): { active: boolean; userId: string | null } {
	if (!browser) return { active: false, userId: null };
	const active = localStorage.getItem(LOCAL_MODE_KEY) === '1';
	const userId = localStorage.getItem(LOCAL_USER_ID_KEY);
	return { active: active && !!userId && UUID_RE.test(userId), userId };
}

/** localStorage keys of an account session (`initializeAuth()` reads the same two). */
const ACCESS_TOKEN_KEY = 'access_token';
const CREDENTIALS_KEY = 'reborn_auth_credentials';

/**
 * What storage says before the session is restored: local-only mode is on and
 * no account session is stored. An account always wins over the marker, as in
 * `initializeAuth()`. False when storage cannot be read.
 */
export function startsInLocalMode(): boolean {
	if (!browser) return false;
	try {
		return readLocalModeFromStorage().active && !hasStoredAccount();
	} catch {
		return false;
	}
}

/** An access token, or a credentials entry with a user profile. */
function hasStoredAccount(): boolean {
	if (localStorage.getItem(ACCESS_TOKEN_KEY)) return true;
	const raw = localStorage.getItem(CREDENTIALS_KEY);
	if (!raw) return false;
	try {
		return !!(JSON.parse(raw) as { user_profile?: unknown } | null)?.user_profile;
	} catch {
		return false;
	}
}

/**
 * True in local-only / no-account mode. Read synchronously by the sync service
 * (`get(localOnly)`) to no-op every server round-trip - there is no session.
 *
 * It starts from storage, not from `false`: `initializeAuth()` restores the
 * mode only after an await, and the connectivity probe can answer before that
 * and start a push (`network.store.ts`). With `false` in that window the push
 * sent the operations of a user who has no account, the server answered 401
 * and the app showed "Session expired". `authOperationsService` still sets the
 * store on every change of mode (enter, boot restore, upgrade, sign-in).
 */
export const localOnly = writable(startsInLocalMode());

/** Clear the local-mode markers (called when upgrading to / logging into an account). */
export function clearLocalModeMarkers(): void {
	if (!browser) return;
	localStorage.removeItem(LOCAL_MODE_KEY);
	localStorage.removeItem(LOCAL_USER_ID_KEY);
}
