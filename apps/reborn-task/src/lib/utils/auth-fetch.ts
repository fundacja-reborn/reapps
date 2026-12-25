import { createAuthFetch } from '@reborn/auth';
import { accountDeleted, sessionExpired } from '$lib/stores/session-expired.store';
import { API_BASE } from '$lib/utils/api-base';
import { IS_NATIVE } from '$lib/utils/native-client';
import { persistNativeRefreshToken, readNativeRefreshToken } from '$lib/utils/native-auth-storage';
import { adoptNativeSessionId } from '$lib/utils/native-session';

/**
 * App-level singleton of the authenticated fetch wrapper.
 *
 * - Sends `Authorization: Bearer <access_token>` from `localStorage`.
 * - On 401 from any non-auth endpoint, single-flight refresh (cross-tab via
 *   Web Locks API) and retry the original request once with the new token.
 * - On refresh failure, marks `sessionExpired` so the SessionExpiredBanner
 *   prompts the user to re-authenticate (master key is preserved). When the
 *   server answers that the account was deleted, `accountDeleted` as well.
 *
 * Use this wrapper for any direct `fetch()` to the app's API. The same
 * `refresh()` instance is also wired into the `@reborn/api-client` used by
 * sync services (`onUnauthorized`) and into `AuthApiAdapter.refreshToken()`,
 * so all refresh paths share one in-tab single-flight promise.
 *
 * Native shell: the refresh token lives in the Keychain / Keystore (it cannot
 * ride the cross-origin httpOnly cookie) and goes to the dedicated body-token
 * endpoint; the rotated token is persisted back. Web keeps the cookie-based
 * endpoint with no refreshTokenStore - `IS_NATIVE` folds to false there, so
 * the native branch is dead-code-eliminated.
 */
export const authFetch = createAuthFetch({
	refreshUrl: IS_NATIVE ? `${API_BASE}/auth/refresh-native` : `${API_BASE}/auth/refresh`,
	refreshTokenStore: IS_NATIVE
		? { get: readNativeRefreshToken, set: persistNativeRefreshToken }
		: undefined,
	// Native: a refresh can attach a session the shell has not heard of (a token
	// without one gets it then). Keep its id and send the device label, so the
	// device is "This session" in Settings -> Sessions and not an unknown device
	// among the others. The label waits for the next unlock when the key is locked.
	onSessionId: IS_NATIVE
		? (sessionId) => {
				if (!adoptNativeSessionId(sessionId)) return;
				void import('$lib/services/device-info.service')
					.then(({ sendEncryptedDeviceInfo }) => sendEncryptedDeviceInfo())
					.catch(() => {});
			}
		: undefined,
	onSessionExpired: () => sessionExpired.set(true),
	// The account was deleted from another device. Still an ended session (so
	// both flags), but no password brings it back: the banner offers a sign-out.
	onAccountDeleted: () => {
		accountDeleted.set(true);
		sessionExpired.set(true);
	}
});
