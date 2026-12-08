// First on purpose: the desktop shell's HTTP transport must be in place before
// any other module loads (see the module).
import '$lib/platform/desktop-transport';
// Then the update pause, which wraps it (see the module).
import '$lib/platform/update-pause-transport';
import type { HandleClientError } from '@sveltejs/kit';
import { createLogger, LoggerGlobal, LOG_LEVELS, preventSafariFocusZoom } from '@reborn/utils';
import { initializeStorage } from '@reborn/storage';

// Enable debug logs only in Vite dev server (import.meta.hot is stripped in production builds).
if (import.meta.hot) {
  LoggerGlobal.setMinLevel(LOG_LEVELS.DEBUG);
}
import { cryptoManager } from '@reborn/crypto';
import { base } from '$app/paths';
import { authOperationsService } from '$lib/services/auth-operations.service';
import { sessionExpired } from '$lib/stores/session-expired.store';
import { trashManagementService } from '$lib/services/trash-management.service';
import { recurrenceService } from '$lib/services/recurrence.service';
import { pushNotificationService } from '$lib/services/push-notification.service';
import { startSwUpdateWatcher } from '$lib/services/sw-update.service';
import { startPwaInstallPrompt } from '$lib/services/pwa-install.service';
import { initWebLock } from '$lib/services/web-lock.service';
import { createNativeMasterKeyVault } from '$lib/utils/native-master-key-vault';
import { applyNativeStatusBarStyle } from '$lib/utils/native-shell';

const logger = createLogger('hooks.client');

// Public read-only share view (/s/<slug>) runs before the layout's onMount
// bypass, so we have to short-circuit storage/session init here too. Without
// this guard, initializeStorage('task') below would allocate an empty
// Reborn_task_DB in every anonymous visitor's browser, and the session
// manager would attach SSO listeners that the snapshot view never needs.
// See guideline 59.
const isPublicShareRoute =
	typeof window !== 'undefined' &&
	window.location.pathname.startsWith(`${base}/s/`);

// Safari on iPhone / iPad zooms into a focused field whose text is under 16 px
// (the sidebar search, "Add task") and stays zoomed. This adds maximum-scale=1
// to the viewport in Safari only, where pinch zoom still works; other iOS
// browsers would lose pinch zoom with it (see the function). No-op elsewhere,
// and in the native shells, whose template has the limit already.
preventSafariFocusZoom();

// Native (Capacitor): persist the master key through the device vault (Android
// Keystore / iOS Keychain-wrapped) instead of an extractable CryptoKey in
// IndexedDB, so kill / reopen restores it without the password. Must be wired
// BEFORE the first waitForRestore() call anywhere - the restoration source is
// decided when the lazy restore runs. Deliberately outside the
// isPublicShareRoute guard: the injection is pure state (no IO, guideline 59
// rule #12) and a session entered via a share deep link must still use the
// vault once the user navigates into the app. Same wiring as re/notes.
if (__REBORN_NATIVE__) {
	cryptoManager.setMasterKeyVault(createNativeMasterKeyVault());

	// The shell must not run a Service Worker: assets are bundled locally, so a
	// SW adds only a cache layer that can serve a stale shell after a store
	// update (and its Web Push path has no addressee there). Registration is
	// off for native builds (svelte.config.js `serviceWorker.register`); this
	// sweep removes any SW a dev build registered before (`https://localhost`
	// is SW-capable on Android; on iOS the API is absent, hence the guard).
	if ('serviceWorker' in navigator) {
		void navigator.serviceWorker
			.getRegistrations()
			.then((registrations) => {
				for (const registration of registrations) void registration.unregister();
			})
			.catch(() => {});
	}

	// Best-effort storage durability: iOS can evict WKWebView website data
	// (IndexedDB) under disk pressure. Eviction stays survivable - the server
	// holds all encrypted data and the master key / refresh token live in the
	// Keychain / Keystore, so recovery is a silent re-sync (guideline 04).
	void navigator.storage?.persist?.()?.catch(() => {});

	// Status-bar icons over the brand band the root layout paints behind the
	// transparent system bar (PWA parity). Cosmetic fire-and-forget. The
	// desktop shell has no system status bar (its title bar is native chrome).
	if (!__REBORN_DESKTOP__) void applyNativeStatusBarStyle();
}

// Eagerly construct the session manager singleton at module load time so that
// `auth.store.ts` (which retries on a short interval) can attach immediately
// instead of racing `initializeAuth()` behind the 5s i18n timeout in +layout.ts.
if (!isPublicShareRoute) {
	try {
		authOperationsService.getSessionManager();
	} catch (error: unknown) {
		logger.error('Failed to eagerly initialize session manager:', error);
	}

	// Kick off lazy master-key restoration as early as possible so the
	// layout's awaited waitForRestore() resolves immediately on cold start.
	// Restoration is now lazy on @reborn/crypto import (guideline 59 rule
	// #12) - the call here puts us back at the pre-share-snapshot timing
	// for normal routes.
	void cryptoManager.waitForRestore().catch(() => {});

	// Web App Lock (opt-in, off by default): idle timer + cross-tab lock. The
	// controller installs nothing while the lock is off.
	initWebLock();
}

// ---------------------------------------------------------------------------
// Client-side error handler - detect offline chunk-loading failures
// ---------------------------------------------------------------------------
export const handleError: HandleClientError = ({ error }) => {
	const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;

	const isDynamicImportFailure =
		error instanceof TypeError &&
		(/dynamically imported module/i.test(error.message) ||
			/failed to fetch/i.test(error.message));

	if (isDynamicImportFailure && isOffline) {
		logger.warn('Offline navigation - dynamic import failed');
		return {
			message: 'You are offline - this page is not yet available.',
			isOffline: true
		};
	}

	logger.error('Unhandled client error:', error);
	return {
		message: (error as Error)?.message ?? 'An unexpected error occurred.'
	};
};

// Start watching for service worker updates - shows a toast when a new
// version is deployed so the user can reload to pick up fresh code.
// Skipped on /s/<slug> - service worker is bypassed there per rule #9, and
// SSO logout/unlock listeners + storage init have no addressee in the
// anonymous snapshot viewer. Web-PWA-only flows: in the native shell code
// updates arrive via the store, never via a SW swap, and
// `beforeinstallprompt` never fires inside a webview - so the native build
// drops both watchers.
if (!isPublicShareRoute && !__REBORN_NATIVE__) {
	startSwUpdateWatcher();
	startPwaInstallPrompt();
}

// ---------------------------------------------------------------------------
// Cross-app SSO logout detection
// ---------------------------------------------------------------------------
// The `storage` event fires ONLY in other tabs/windows on the same origin -
// never in the tab that changed localStorage. When the user logs out in
// reborn-notes (or another Task tab), this listener detects the removal of
// `reborn_auth_credentials` and immediately hard-redirects to /auth/login.
// Hard redirect avoids stale in-memory state (SessionManager, CryptoManager,
// decrypted stores) that would otherwise cause broken UI.
const CREDENTIALS_KEY = 'reborn_auth_credentials';

if (!isPublicShareRoute) {
	window.addEventListener('storage', (e) => {
		if (e.key !== CREDENTIALS_KEY) return;

		if (e.newValue === null) {
			// Credentials removed → cross-app (or cross-tab) logout.
			// Clear local state BEFORE the redirect so the next login doesn't
			// find stale ciphertexts in IndexedDB encrypted under a previous
			// user's master key - that caused AES-GCM OperationError on decrypt.
			logger.info('Cross-app logout detected via storage event - redirecting to login');
			sessionExpired.set(false);
			cryptoManager.clearMasterKey();
			cryptoManager.clearWebLock();
			// Fire-and-forget - the hard redirect below completes the logout even
			// if the IDB clear is still in flight.
			import('@reborn/storage')
				.then(({ clearAllUserData }) => clearAllUserData())
				.catch((err) => logger.error('Failed to clear IndexedDB on cross-app logout:', err))
				.finally(() => {
					window.location.href = `${base}/auth/login`;
				});
			return;
		}

		if (e.oldValue === null) {
			// Credentials appeared (was absent, now present) → cross-app login
			// Redirect to E2E unlock - master key must be decrypted with the user's password
			logger.info('Cross-app login detected via storage event - redirecting to unlock');
			window.location.href = `${base}/auth/unlock`;
		}
	});

	// ---------------------------------------------------------------------------
	// Cross-app E2E unlock (BroadcastChannel)
	// ---------------------------------------------------------------------------
	// When the peer app (reborn-notes) calls setMasterKey() it broadcasts an
	// `unlocked` event over the `reborn_e2e` channel. The master key already lives
	// in the shared origin IndexedDB, so this tab can flip hasE2E and bounce off
	// /auth/unlock without a second password prompt. The matching `cleared` event
	// is defense-in-depth - the primary logout path is the storage listener above.
	cryptoManager.subscribeToKeyEvents((event) => {
		if (event === 'locked') {
			// Peer app locked the local passcode - lock here too (key is memory-only
			// per context, so we clear ours and show the lock screen).
			cryptoManager.lockLocal({ broadcast: false });
			authOperationsService.getSessionManager().setSession({ hasE2E: false });
			const path = window.location.pathname;
			if (!path.includes('/auth/')) {
				window.location.href = `${base}/auth/lock`;
			}
			return;
		}
		if (event === 'unlocked') {
			if (!cryptoManager.isInitialized()) return;
			logger.info('Cross-app E2E unlock detected - flipping hasE2E');
			authOperationsService.getSessionManager().setSession({ hasE2E: true });
			const path = window.location.pathname;
			if (path.includes('/auth/unlock')) {
				window.location.href = `${base}/`;
			}
			return;
		}
		// event === 'cleared'
		const stillAuthenticated = !!localStorage.getItem(CREDENTIALS_KEY);
		if (stillAuthenticated && !cryptoManager.isInitialized()) {
			logger.info('Cross-app key cleared without logout - flipping hasE2E to false');
			authOperationsService.getSessionManager().setSession({ hasE2E: false });
		}
	});
}

// ---------------------------------------------------------------------------
// Initialize storage when the app starts
// ---------------------------------------------------------------------------
if (!isPublicShareRoute) {
	logger.info('Initializing storage on app startup');

	initializeStorage('task')
		.then(async () => {
			logger.info('Storage initialized successfully');

			// Auto-purge old trash items
			try {
				const purgedCount = await trashManagementService.purgeOldTasks();
				if (purgedCount > 0) {
					logger.info(`Auto-purged ${purgedCount} old tasks from trash`);
				}
			} catch (error: unknown) {
				logger.error('Failed to auto-purge old tasks:', error);
				// Don't throw - this is not critical for app startup
			}

			// Start recurrence service
			try {
				recurrenceService.start();
				logger.info('Recurrence service started');
			} catch (error: unknown) {
				logger.error('Failed to start recurrence service:', error);
				// Don't throw - this is not critical for app startup
			}

			// Sync scheduled push notifications.
			//
			// The service worker is killed by the browser after ~30s of inactivity,
			// so any in-memory schedule is lost. To recover we re-push the schedule
			// from the main thread on three triggers:
			//   1. Whenever the decrypted task store changes (edits, sync pulls)
			//   2. When the tab becomes visible (user returns after the SW was idle)
			//   3. Periodically every 15 minutes while the tab is open
			//
			// Web only: Web Push needs a Service Worker, which the native shell does
			// not run (reminders there are planned as device-local notifications).
			if (!__REBORN_NATIVE__ && pushNotificationService.isSupported()) {
				try {
					const { tasks } = await import('$lib/stores/decrypted-tasks.store');
					const { getSetting } = await import('$lib/utils/app-settings');
					const { appSettings } = await import('$lib/stores/app-settings.store');
					const { get } = await import('svelte/store');
					const {
						DEFAULT_NOTIFICATION_LEAD_MINUTES,
						DEFAULT_NOTIFICATION_ALL_DAY_TIME
					} = await import('$lib/services/push-notification.service');

					// Best-effort idempotent re-subscribe at app start. `subscribe()` is
					// internally guarded against permission!=granted, so this is a no-op
					// for users who never enabled notifications. The important case it
					// fixes: VAPID key rotation on the server invalidates every existing
					// subscription (FCM returns 403); `subscribe()` detects the
					// applicationServerKey mismatch and transparently re-subscribes the
					// browser under the current key, saving the new subscription to the
					// server. Without this call the recovery would only trigger when the
					// user visits /settings/notifications - we want it for every active
					// session so silent breakage self-heals.
					if (Notification.permission === 'granted') {
						pushNotificationService.subscribe().catch((err) => {
							logger.warn('Startup push re-subscribe failed:', err);
						});
					}

					const readTimingOptions = async () => ({
						leadMinutes:
							(await getSetting('notification_lead_minutes')) ?? DEFAULT_NOTIFICATION_LEAD_MINUTES,
						allDayTime:
							(await getSetting('notification_all_day_time')) ?? DEFAULT_NOTIFICATION_ALL_DAY_TIME,
						backgroundDelivery: (await getSetting('notification_background_delivery')) ?? true
					});

					const syncIfEnabled = async () => {
						const enabled = await getSetting('notifications_enabled');
						if (!enabled) return;
						const opts = await readTimingOptions();
						await pushNotificationService.syncScheduledNotifications(get(tasks), opts);
					};

					// Debounce sync triggered by tasks store changes. Initial sync pulls
					// fan out tens to hundreds of decrypted-task updates in quick
					// succession (each list/tag/task arrives separately), and we would
					// otherwise POST /api/notifications/schedule once per update,
					// blowing past the 60/min rate limit on first load. 1s coalesces
					// the burst into a single sync against the final task set.
					const TASK_SYNC_DEBOUNCE_MS = 1000;
					let taskSyncTimer: ReturnType<typeof setTimeout> | null = null;
					tasks.subscribe(() => {
						if (taskSyncTimer !== null) clearTimeout(taskSyncTimer);
						taskSyncTimer = setTimeout(() => {
							taskSyncTimer = null;
							void syncIfEnabled();
						}, TASK_SYNC_DEBOUNCE_MS);
					});

					// Re-sync when notification timing settings change so the user sees
					// the new schedule immediately without waiting for the next trigger.
					// Includes notification_background_delivery so toggling the server-
					// assisted opt-in immediately pushes (or clears) the server schedule.
					let lastLead: number | undefined;
					let lastAllDay: string | undefined;
					let lastBackground: boolean | undefined;
					appSettings.subscribe(($settings) => {
						if (!$settings) return;
						const lead = $settings.notification_lead_minutes;
						const allDay = $settings.notification_all_day_time;
						const background = $settings.notification_background_delivery;
						if (
							lastLead === undefined &&
							lastAllDay === undefined &&
							lastBackground === undefined
						) {
							lastLead = lead;
							lastAllDay = allDay;
							lastBackground = background;
							return;
						}
						if (
							lead !== lastLead ||
							allDay !== lastAllDay ||
							background !== lastBackground
						) {
							lastLead = lead;
							lastAllDay = allDay;
							lastBackground = background;
							void syncIfEnabled();
						}
					});

					document.addEventListener('visibilitychange', () => {
						if (document.visibilityState === 'visible') {
							void syncIfEnabled();
						}
					});

					const FIFTEEN_MINUTES = 15 * 60 * 1000;
					setInterval(() => {
						void syncIfEnabled();
					}, FIFTEEN_MINUTES);

					logger.info('Push notification sync registered');
				} catch (error: unknown) {
					logger.error('Failed to register push notification sync:', error);
					// Don't throw - not critical
				}
			}

			// Native shells: reminders are device-local notifications planned from
			// the decrypted tasks (guideline 61, "Przypomnienia lokalne"); the Mac
			// through its own notification center, with a generic text.
			if (__REBORN_NATIVE__) {
				const { startNativeReminderSync } = await import('$lib/services/native-reminder-sync');
				await startNativeReminderSync();
			}
		})
		.catch((error) => {
			logger.error('Failed to initialize storage:', error);
			// Don't throw - app should still try to work
		});
}
