<script lang="ts">
	import '../app.css';
	import { onMount, untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { base } from '$app/paths';
	import { page } from '$app/stores';
	import { afterNavigate, onNavigate } from '$app/navigation';
	import { t, locale } from '$lib/stores/i18n.store';
	import { session } from '$lib/stores/auth.store';
	import { get } from 'svelte/store';
	import { isOnline } from '$lib/stores/network.store';
	import { accountDeleted, sessionExpired } from '$lib/stores/session-expired.store';
	import { readLocalModeFromStorage } from '$lib/stores/local-mode.store';
	import { syncService } from '$lib/services/sync.service';
	import { authOperationsService } from '$lib/services/auth-operations.service';
	import { SessionExpiredBanner, RequireSessionModal } from '@reborn/ui';
	import LocalModeWelcome from '$lib/components/LocalModeWelcome.svelte';
	import { Toaster, WhatsNewDialog } from '@reborn/ui';
	import type { Snippet } from 'svelte';
	import { initializeStorage, isDatabaseInitialized } from '@reborn/storage';
	import { cryptoManager } from '@reborn/crypto';
	import { createLogger } from '@reborn/utils';
	import { appSettings } from '$lib/stores/app-settings.store';
	import { syncedSettings } from '$lib/services/synced-settings.service';
	import { runTaskAutoBackupIfDue } from '$lib/services/auto-backup';
	import { markSettingsPullSucceeded } from '$lib/services/auto-backup/phrase-sync';
	import { taskTitleIndex } from '$lib/services/task-title-index.svelte';
	import { taskCounts } from '$lib/stores/task-counts.store';
	import { sharesStore } from '$lib/stores/shares.store';
	import { whatsNew } from '$lib/stores/whats-new.svelte';
	import { markWhatsNewSeen, maybeShowWhatsNew } from '$lib/services/whats-new.service';
	import { resolveWhatsNewPlatform } from '$lib/utils/whats-new-platform';
	import { applyDocumentLocale, readDirectionOverride, type ReleasePlatform } from '@reborn/i18n';
	import { shareDeepLinkToRoute } from '@reborn/platform';
	import { launchLinkFrom, openShareLink, shareLinkOpening } from '$lib/services/share-link';
	import { platform } from '$lib/platform';
	import { goto } from '$lib/utils/navigation';
	import { getShareBase } from '$lib/utils/share-base';
	import {
		canOpenSettingsFrom,
		isTaskView,
		localizeDesktopMenu,
		onDesktopMenuBackupNow,
		onDesktopMenuNewTask,
		onDesktopMenuSettings,
		setNewTaskPending
	} from '$lib/utils/desktop-menu';
	import { hideNativeSplash } from '$lib/utils/native-shell';
	import { checkNativeUpdateGate } from '$lib/utils/native-app-update';
	import { purgeNativeExports } from '$lib/utils/download';
	import { onReminderTap } from '$lib/services/native-reminders';
	import { createPendingTaskOpener } from '$lib/services/reminder-open';
	import {
		appLockCurtain,
		dropAppLockCurtain,
		initAppLock,
		lockNow,
		settleAppLockCurtain,
		shouldLockOnResume
	} from '$lib/services/app-lock.service';
	import UpdateRequiredGate from '$lib/components/layout/UpdateRequiredGate.svelte';
	import UpdatePausedBanner from '$lib/components/layout/UpdatePausedBanner.svelte';
	import { appUpdateStore } from '$lib/stores/app-update.store';

	const logger = createLogger('Layout');

	let { children }: { children: Snippet } = $props();

	// "Sign out" in the session dialogs. A deleted account has no session left
	// to end and no server to push to, so it takes the local-only path.
	function signOutOfThisDevice(): Promise<void> {
		return get(accountDeleted)
			? authOperationsService.signOutLocally()
			: authOperationsService.logout();
	}

	// What's new dialog: release notes are filtered by the platform the app runs
	// on (web, android, ios, macos), resolved once at start-up; the auto-open
	// waits for it. The website changelog (English + /pl only) backs the "Full
	// changelog" link.
	let wnPlatform = $state<ReleasePlatform>('web');
	let wnPlatformReady = $state(false);
	const SITE_URL = (import.meta.env.PUBLIC_SITE_URL as string | undefined) ?? 'https://reapps.eu';
	/** The document title of every page that does not set one of its own. */
	const APP_TITLE = 're/task';
	const changelogHref = $derived(`${SITE_URL}${$locale === 'pl' ? '/pl' : ''}/changelog`);

	// Track initialization timeout
	let initTimeout = $state(false);

	// Measured height of the top banners (update pause, session expired or
	// account deleted). They sit in normal flow above the viewport-height shell,
	// so the shell subtracts this height (--rn-banner-h, the name the shared
	// settings layout already reads). Without it a banner pushed the bottom of
	// the app off screen (the avatar menu on a phone) and, in the wide layout,
	// covered the top of the fixed sidebar. 0 when no banner is shown.
	let bannerStackHeight = $state(0);

	// Native: a clicked reminder opens its task once the app can show it - after
	// start-up (storage and the decrypted stores) and while the key is unlocked,
	// outside the sign-in and lock screens. The click may arrive while the app
	// starts (it started the app) or while App Lock takes over on the return.
	let startupDone = false;
	const reminderTask = createPendingTaskOpener({
		canOpen: () =>
			startupDone &&
			cryptoManager.isInitialized() &&
			!!get(session)?.hasE2E &&
			!get(page).url.pathname.startsWith(`${base}/auth/`),
		currentTaskId: () => get(page).params.taskId ?? null,
		open: (taskId) => void goto(`/tasks/${encodeURIComponent(taskId)}`)
	});
	if (__REBORN_NATIVE__) afterNavigate(() => reminderTask.poke());

	// A page that names itself (<svelte:head><title>) leaves its name on the
	// document when it goes: Svelte sets document.title and puts nothing back, so
	// the next page without a title of its own kept it, in the tab and in what a
	// screen reader hears after a navigation ("Automatic backup - re/task" over the
	// list). Before the next page is drawn the title goes back to the app's own;
	// a page with a title sets it again as it mounts. The same page with other
	// parameters is left alone: it is not mounted again, so nothing would set its
	// title back.
	onNavigate((nav) => {
		if (nav.from?.route.id !== nav.to?.route.id) document.title = APP_TITLE;
	});

	// Native: drop the held system splash the moment the shell can paint (the
	// app-ready gate below opens). A no-op once hidden; if this never runs, the
	// splash plugin's own launchShowDuration auto-hide is the fallback. The web
	// build folds `__REBORN_NATIVE__` to false and drops the effect body.
	// A share link on its way with no key in memory (share-link.ts; at a cold
	// start also "not known yet whether a link started the app"): the lock or
	// sign-in screen that the start route went to is about to be replaced by
	// the share, so the splash stays over it and goes on the share view.
	$effect(() => {
		if (!__REBORN_NATIVE__) return;
		const waitsForShareLink = $shareLinkOpening && !$session?.hasE2E;
		if (isPublicShareRoute || (($session?.isInitialized || initTimeout) && !waitsForShareLink)) {
			void hideNativeSplash();
		}
	});
	// One-shot guard of the hasE2E effect below, which is the ONLY place that
	// starts the initial pull on a cold start. Only that effect may set it:
	// onMount's init() used to set it too ("E2E already active on mount") without
	// starting a sync, so whenever init() finished before the effect first saw
	// hasE2E, the pull was skipped until the 5-minute periodic sync.
	let hasTriggeredInitialSync = $state(false);

	// Public read-only share view (/s/[slug]) - no auth, no IndexedDB, no sync.
	// Used both to short-circuit init() and to unblock the loading-screen gate
	// (which otherwise waits for $session.isInitialized that never fires for
	// anonymous visitors). See guideline 59 for rationale.
	const isPublicShareRoute = $derived(
		($page?.url?.pathname ?? '').startsWith(`${base || ''}/s/`)
	);

	// App Lock curtain (app-lock.service): up from the moment the app leaves the
	// foreground until the resume handler below has decided whether to re-lock,
	// so the tasks that were on screen do not show for a moment in front of the
	// lock screen. It hides the app's own content only: a lock or login screen
	// and the public share view may be seen, and take it down.
	const isAuthPath = $derived(($page?.url?.pathname ?? '').startsWith(`${base || ''}/auth/`));
	const curtainUp = $derived($appLockCurtain && !isAuthPath && !isPublicShareRoute);
	$effect(() => {
		if ($appLockCurtain && (isAuthPath || isPublicShareRoute)) dropAppLockCurtain();
	});

	// Desktop app menu (macOS) in the app's language: sent once the translations
	// are loaded and again on every language change ($t follows the locale).
	$effect(() => {
		if (!__REBORN_DESKTOP__) return;
		if (!$locale) return;
		void localizeDesktopMenu($t);
	});

	// Keep <html lang> and <html dir> in sync with the UI locale. The server
	// already rendered both (%lang% / %dir% in app.html), so the first paint is
	// in the right direction; this follows later locale changes. `?dir=rtl`
	// forces RTL for smoke-testing the layout before an RTL locale ships.
	const dirOverride = browser ? readDirectionOverride(window.location.search) : null;
	$effect(() => {
		if (browser && $locale) {
			applyDocumentLocale($locale, dirOverride);
		}
	});

	// Reset sync flag when user logs out - allows re-sync for next login.
	// Defensive: even though logout now uses hard redirect (which clears all
	// in-memory state), this handles edge cases like internal navigation.
	$effect(() => {
		if (browser && $session?.isInitialized && !$session?.isAuthenticated) {
			hasTriggeredInitialSync = false;
		}
	});

	// Native App Lock (soft lock, no page load): the key left memory and hasE2E
	// dropped, so the next biometric unlock must re-decrypt the stores and pull
	// - the same path as after a password unlock. Web locks reload the page.
	$effect(() => {
		if (!__REBORN_NATIVE__) return;
		if (browser && $session?.isInitialized && !$session?.hasE2E) {
			hasTriggeredInitialSync = false;
		}
	});

	// Re-decrypt stores and pull from server when E2E key becomes available.
	// Covers the cold start with a restored key, cross-app login (storage event
	// → /auth/unlock → E2E unlocked) and any other path where hasE2E flips to
	// true after layout already mounted.
	// `$session` can trail the SessionManager: auth.store.ts attaches to it on a
	// 100 ms retry timer, and +layout.ts stops waiting for the auth bootstrap
	// after 3 s. On a fast load this effect therefore first sees hasE2E only
	// after onMount's init() has finished - it must still run then.
	// syncService.initialSync() reuses in-flight promises, so concurrent calls
	// from onStorageInit or unlockE2E safely deduplicate.
	$effect(() => {
		if (!browser || !$session?.hasE2E) return;
		if (hasTriggeredInitialSync) return;

		hasTriggeredInitialSync = true;
		// The start-up sync counts as running from the moment the key is there,
		// before anything below is read. After a sign-in the app is on screen
		// while these steps still load the lists and the task index (about
		// 0.1 s on a phone); announced only after them, the views said "No
		// tasks" and the footer "Synced" for that long, with the account's
		// tasks still on the server. Untracked: the progress store notifies its
		// subscribers inside this call, and whatever they read must not become
		// a dependency of this effect.
		if (navigator.onLine) untrack(() => syncService.announceInitialSync());
		const runSync = async () => {
			if (!isDatabaseInitialized()) {
				await initializeStorage('task');
			}
			const { refreshDecryptedLists, taskListStore } =
				await import('$lib/stores/decrypted-lists.store');
			const { refreshDecryptedSubtasks } = await import('$lib/stores/decrypted-subtasks.store');
			const { subtaskStore } = await import('@reborn/storage');

			// Lists and subtasks first, read from IndexedDB: the decrypted stores
			// only see what the encrypted ones hold in memory, and after an App
			// Lock unlock or a fast cold start nothing may have loaded those yet.
			// The task index below then puts the tasks on screen together with
			// their list names instead of one step ahead of them.
			await Promise.all([
				taskListStore.loadLists(),
				subtaskStore.refreshItems().then(() => refreshDecryptedSubtasks())
			]);
			await taskTitleIndex.rebuild();

			if (navigator.onLine) {
				// Announced at the top already; said again for a network that
				// came back during the steps above. The settings pull below is
				// the first request of the start-up sync, and with an empty local
				// database the lists would say "No tasks" and the footer "Synced"
				// until initialSync() starts.
				syncService.announceInitialSync();

				// Pull E2E synced settings now that the master key is available.
				// Re-init appSettings so theme/locale reflect the server state.
				try {
					const { applied, fetched } = await syncedSettings.pullAndMerge();
					if (applied) await appSettings.refresh();
					// A definitive server view: the automatic backup may now publish
					// a recovery phrase this device alone holds. Never on "the field
					// is absent locally", which a failed pull looks like too.
					if (fetched) markSettingsPullSucceeded();
				} catch (err: unknown) {
					logger.warn('Synced settings pull on E2E unlock failed', err);
				}

				await syncService.initialSync();
				// Refresh all stores after pull from server
				await taskListStore.loadLists();
				await Promise.all([refreshDecryptedLists(), refreshDecryptedSubtasks()]);
				await taskTitleIndex.rebuild();
				taskCounts.refresh();
			} else {
				// The network went away during the steps above: no sync will end
				// the progress announced at the top.
				syncService.retractAnnouncement();
			}
		};
		const unlockSync = runSync().catch((err) => {
			logger.error('Sync-on-E2E-unlock failed:', err);
			// A step before initialSync() failed, so the sync announced at the
			// top never started. (After a sync that did start this does nothing:
			// that one ended its own progress.)
			syncService.retractAnnouncement();
		});
		// Automatic backup: an encrypted copy into the user's folder if one is
		// due, once the unlock sync has settled (also offline, in local-only
		// mode and after a failed sync: the copy is of what this device holds).
		// Native-only and gated inside (on / folder / cadence / unchanged), so
		// firing blind is safe and a no-op on web.
		void unlockSync.then(() => runTaskAutoBackupIfDue());
	});

	// What's new: once the app is unlocked (the E2E key is available, so the user
	// is past login/unlock and looking at content), never over a lock/auth
	// screen, open the dialog for a highlighted update or light the unread dot
	// (avatar menu, Settings row) for a smaller one, among the notes for this
	// platform. maybeShowWhatsNew opens at most once and the baseline moves only
	// when the dialog is shown.
	$effect(() => {
		if (!browser || !$session?.hasE2E || !wnPlatformReady) return;
		maybeShowWhatsNew('task', wnPlatform);
	});

	// Any way the dialog opens (automatically, avatar menu, Settings) counts as
	// seen: advance the baseline and put the unread dot out.
	$effect(() => {
		if (!whatsNew.open) return;
		untrack(() => markWhatsNewSeen('task'));
	});

	// Initialize dark mode based on user preference or system setting
	onMount(() => {
		logger.info('Component mounted');

		void resolveWhatsNewPlatform().then((p) => {
			wnPlatform = p;
			wnPlatformReady = true;
		});

		// Initialize network monitoring (this sets up online/offline listeners)
		const unsubscribe = isOnline.subscribe(() => {});

		// Set timeout to show app even if initialization fails
		// 2 second timeout - enough for database initialization
		const timeoutId = setTimeout(() => {
			logger.info('Initialization timeout - showing app anyway');
			initTimeout = true;
		}, 2000);

		// Set up periodic bidirectional sync every 5 minutes when online
		const syncInterval = setInterval(
			() => {
				if ($session?.isAuthenticated && navigator.onLine) {
					logger.debug('Running periodic sync');
					syncService.periodicSync().catch((error) => {
						logger.error('Periodic sync failed:', error);
					});
				}
			},
			5 * 60 * 1000
		);

		// Sync when user returns to this tab (debounce 30s)
		let lastPeriodicSyncTimestamp = 0;
		const VISIBILITY_SYNC_DEBOUNCE_MS = 30_000;

		const handleVisibilityChange = () => {
			if (
				document.visibilityState === 'visible' &&
				navigator.onLine &&
				$session?.isAuthenticated
			) {
				const now = Date.now();
				if (now - lastPeriodicSyncTimestamp >= VISIBILITY_SYNC_DEBOUNCE_MS) {
					lastPeriodicSyncTimestamp = now;
					logger.debug('Tab became visible - running periodic sync');
					syncService.periodicSync().catch((error) => {
						logger.error('Visibility sync failed:', error);
					});
				}
			}
		};
		document.addEventListener('visibilitychange', handleVisibilityChange);

		// Native shell: no Service Worker drives foreground sync there and the
		// webview may not fire visibilitychange reliably on app switch, so the
		// platform lifecycle resume is the dependable signal - same as re/notes.
		// Native-only -> the whole block is dead-code-eliminated from the web
		// bundle.
		let offResume: (() => void) | undefined;
		let offDeepLink: (() => void) | undefined;
		let offReminderTap: (() => void) | undefined;
		let offMenuSettings: (() => void) | undefined;
		let offMenuNewTask: (() => void) | undefined;
		let offMenuBackupNow: (() => void) | undefined;
		let deferredBootTimer: ReturnType<typeof setTimeout> | undefined;
		if (__REBORN_NATIVE__) {
			// App Lock: track background time so a resume past the idle timeout
			// re-locks (wires platform.lifecycle.onPause once).
			initAppLock();

			offResume = platform.lifecycle.onResume(() => {
				// App Lock first: re-lock and show the biometric screen instead of
				// syncing while unlocked. No-op when App Lock is off.
				if (shouldLockOnResume()) {
					lockNow();
					// A share link tapped in another app brings the app back and
					// arrives in the same moment, before or after this event. The
					// lock screen must not take its place: not while the link is on
					// its way (the guards of the app and settings layouts hold their
					// redirects too) and not once the share is on screen, where
					// returnTo would also drop the key in the fragment. The share
					// view is public and stays; the app is locked behind it and the
					// guards show the lock screen on the way out.
					if (!isPublicShareRoute && !$shareLinkOpening) {
						const path = window.location.pathname;
						void goto(`/auth/applock?returnTo=${encodeURIComponent(path)}`);
					}
					// The curtain stays until the lock screen or the share has the screen.
					settleAppLockCurtain(true);
					return;
				}
				// Still unlocked: show the app again.
				settleAppLockCurtain(false);
				// Min-version gate re-check (throttled internally, fail-open).
				void checkNativeUpdateGate();
				// Automatic backup on return to the app: gated inside, safe to
				// fire blind. Before the sync gate below - a backup needs neither
				// an account nor the network.
				void runTaskAutoBackupIfDue();
				if (!$session?.isAuthenticated || !navigator.onLine) return;
				// Desktop resumes each time the window gets the focus back, which
				// can be dozens of times an hour, so the sync takes the 30s
				// cooldown of the tab-visibility sync instead of pulling on every
				// app switch (as re/notes). A phone resume is a real return to
				// the app and always syncs.
				const now = Date.now();
				if (__REBORN_DESKTOP__ && now - lastPeriodicSyncTimestamp < VISIBILITY_SYNC_DEBOUNCE_MS) {
					return;
				}
				lastPeriodicSyncTimestamp = now;
				syncService.periodicSync().catch((error) => {
					logger.error('Resume sync failed:', error);
				});
			});

			// Inbound App Links / Universal Links to a public share
			// (https://<host>/task/s/<slug>#k=...): route into the in-app read-only
			// viewer, keeping the key fragment client-side. Only links under this
			// build's share base are taken. The URL carries the decryption key, so
			// it is never logged. openShareLink keeps the app's own navigations
			// (auth guards, App Lock, start route) from replacing this one
			// (share-link.ts).
			offDeepLink = platform.deepLinks.onOpen((url) => {
				const route = shareDeepLinkToRoute(url, getShareBase());
				if (route) void openShareLink(route);
			});
			// Cold start: the lock screens and the splash wait until the link that
			// started the app, if any, has gone through the handler above.
			launchLinkFrom(platform.deepLinks.launchLinkDelivered());

			// A tapped task reminder (device-local notification) opens its task,
			// also when the tap started the app (the plugin holds it until now);
			// `reminderTask` waits until the app can show it.
			offReminderTap = onReminderTap((taskId) => reminderTask.request(taskId));

			// Deferred a few seconds so neither competes with the boot path
			// (guideline 61): the first min-version check (later checks ride
			// resume) and the sweep of files earlier runs exported through the
			// share sheet (audit 015 N4; an export this run already made stays).
			deferredBootTimer = setTimeout(() => {
				void checkNativeUpdateGate();
				void purgeNativeExports({ earlierRunsOnly: true });
			}, 3000);

			// Desktop app menu: "Settings..." (Cmd+,) opens the settings and
			// "New Task" (Cmd+N) the quick-add, except on the sign-in, lock and
			// share screens, where they do nothing. In the task views the
			// (app) layout answers "New Task" itself; from another screen
			// (Settings) open the task views and leave it a flag.
			if (__REBORN_DESKTOP__) {
				const menuReady = () =>
					($session?.isInitialized ?? false) &&
					canOpenSettingsFrom(get(page).url.pathname, base || '');
				offMenuSettings = onDesktopMenuSettings(() => {
					if (menuReady()) void goto('/settings');
				});
				offMenuNewTask = onDesktopMenuNewTask(() => {
					if (!menuReady() || isTaskView(get(page).route.id)) return;
					setNewTaskPending();
					void goto('/all');
				});
				// "Back Up Now": a backup right away, answered with a toast (and,
				// when it fails, by the notice above the sync status); without
				// automatic backup set up, the backup settings.
				offMenuBackupNow = onDesktopMenuBackupNow(() => {
					if (!menuReady()) return;
					void (async () => {
						const [{ backUpNow }, { announceBackupNow }] = await Promise.all([
							import('$lib/services/auto-backup'),
							import('$lib/services/auto-backup/announce')
						]);
						announceBackupNow(await backUpNow());
					})();
				});
			}
		}

		// The key is back and the hasE2E effect has not run yet, so the first
		// sync of this session is about to start. Count it as running before
		// init() puts the task index on screen: an account without tasks would
		// otherwise see "No tasks", then "Syncing your tasks", then "No tasks"
		// again on every start. Reads the effect's one-shot flag and never sets
		// it: once the effect has run, the sync reports for itself.
		const announceStartupSync = () => {
			if (hasTriggeredInitialSync) return;
			if (!cryptoManager.isInitialized() || !navigator.onLine) return;
			// Local-only mode never syncs. The sync service checks its own store,
			// which the auth boot may not have set yet this early: the marker in
			// localStorage is already there.
			if (readLocalModeFromStorage().active) return;
			syncService.announceInitialSync();
		};

		const init = async () => {
			// Public read-only share view (/s/[slug]) bypass: skip auth/storage/sync
			// init entirely. The snapshot page fetches its own ciphertext and decrypts
			// client-side with the URL-fragment key. Without this guard,
			// initializeStorage() would create an empty Reborn_task_DB in the
			// visitor's browser. The theme-flash inline script in app.html has
			// already applied dark/light from localStorage + prefers-color-scheme,
			// so appSettings.init() is also unnecessary. See guideline 59.
			const basePath = base || '';
			if (window.location.pathname.startsWith(`${basePath}/s/`)) {
				return;
			}

			// i18n is initialized in +layout.ts (before render) - no need to repeat here

			// Wait for CryptoManager to restore key from sessionStorage (if any)
			// Without this, refreshDecrypted*() runs before isInitialized() is true
			// and sets decrypted stores to [] (race condition on hard refresh)
			await cryptoManager.waitForRestore();

			// Ensure database is initialized
			if (!isDatabaseInitialized()) {
				logger.info('Database not initialized, initializing now...');
				try {
					await initializeStorage('task');
					logger.info('Database initialized successfully');

					// Force refresh of all stores after initialization.
					// offlineOperationsStore must be refreshed on cold start so its reactive
					// writable reflects rows persisted in IndexedDB - otherwise pending-count
					// indicators show 0 until the first local mutation triggers a refresh.
					const { taskStore, listStore, subtaskStore, offlineOperationsStore } =
						await import('@reborn/storage');
					await Promise.all([
						taskStore.refreshItems(),
						listStore.refreshItems(),
						subtaskStore.refreshItems(),
						offlineOperationsStore.refreshItems()
					]);
					logger.info('All stores refreshed after initialization');

					// Also refresh decrypted stores
					const { refreshDecryptedLists } = await import('$lib/stores/decrypted-lists.store');
					const { refreshDecryptedSubtasks } = await import('$lib/stores/decrypted-subtasks.store');
					await Promise.all([refreshDecryptedLists(), refreshDecryptedSubtasks()]);
					logger.info('Decrypted stores refreshed');

					// If the restored master key doesn't match the ciphertexts in IDB
					// (e.g. cross-app login after account switch), wipe local data and
					// re-pull from server. No-op on the happy path.
					const recovered = await authOperationsService.recoverFromKeyMismatch();
					if (recovered) {
						await Promise.all([refreshDecryptedLists(), refreshDecryptedSubtasks()]);
					}

					// Build task index cache (blocking - stores read from index)
					announceStartupSync();
					await taskTitleIndex.build();
				} catch (error: unknown) {
					logger.error('Failed to initialize database:', error);
				}
			} else {
				logger.info('Database already initialized');

				// Refresh decrypted stores on mount even if database was already initialized.
				// Also refresh offlineOperationsStore so pending-count indicators are accurate
				// on cold start (derived stores feed SyncStatusIndicator / SyncStatusFooter).
				const { refreshDecryptedLists } = await import('$lib/stores/decrypted-lists.store');
				const { refreshDecryptedSubtasks } = await import('$lib/stores/decrypted-subtasks.store');
				const { listStore, subtaskStore, offlineOperationsStore } = await import('@reborn/storage');

				// The decrypted stores read the encrypted ones from memory, not from
				// IndexedDB, so load those first. This is the usual cold start
				// (hooks.client.ts opened the database already): without the load
				// the lists decrypted to nothing here, the task index below put the
				// tasks on screen without their list names, and the names arrived a
				// moment later and moved every row.
				await Promise.all([
					listStore.refreshItems(),
					subtaskStore.refreshItems(),
					offlineOperationsStore.refreshItems()
				]);
				await Promise.all([refreshDecryptedLists(), refreshDecryptedSubtasks()]);
				logger.info('Decrypted stores refreshed on mount');

				// If the restored master key doesn't match the ciphertexts in IDB
				// (e.g. cross-app login after account switch), wipe local data and
				// re-pull from server. No-op on the happy path.
				const recovered = await authOperationsService.recoverFromKeyMismatch();
				if (recovered) {
					await Promise.all([refreshDecryptedLists(), refreshDecryptedSubtasks()]);
				}

				// Build task index cache (blocking - stores read from index)
				announceStartupSync();
				await taskTitleIndex.build();
			}

			// Pull E2E synced settings BEFORE applying theme/locale - so the
			// freshly logged-in / cross-device session sees the user's preferences
			// rather than IDB defaults. Master key must already be unlocked.
			if (cryptoManager.isInitialized()) {
				try {
					const { fetched } = await syncedSettings.pullAndMerge();
					// As in the unlock sync: the pull saw the server.
					if (fetched) markSettingsPullSucceeded();
				} catch (error: unknown) {
					logger.warn('Synced settings pull failed - falling back to local IDB', error);
				}
			}

			// Wire the shares store so the per-task badge / IconNav badge stay in
			// sync across lock/unlock cycles. init() is idempotent and self-guards
			// on crypto.isInitialized(). See guideline 59.
			sharesStore.init();

			// Initialize app settings (includes theme application)
			try {
				await appSettings.init();
				logger.info('App settings initialized');
			} catch (error: unknown) {
				logger.error('Failed to initialize app settings:', error);
				// Fall back to localStorage cache (written by applyTheme)
				const savedTheme = localStorage.getItem('reborn-task-theme');
				const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;

				if (savedTheme === 'dark' || (savedTheme !== 'light' && prefersDark)) {
					document.documentElement.classList.add('dark');
				} else {
					document.documentElement.classList.remove('dark');
				}
			}
		};

		init()
			.catch((error) => {
				logger.error('Initialization failed:', error);
			})
			.finally(() => {
				startupDone = true;
				reminderTask.poke();
			});

		return () => {
			clearTimeout(timeoutId);
			clearInterval(syncInterval);
			document.removeEventListener('visibilitychange', handleVisibilityChange);
			if (deferredBootTimer) clearTimeout(deferredBootTimer);
			offResume?.();
			offDeepLink?.();
			offReminderTap?.();
			offMenuSettings?.();
			offMenuNewTask?.();
			offMenuBackupNow?.();
			unsubscribe();
		};
	});
</script>

<svelte:head>
	<title>{APP_TITLE}</title>
	<meta name="description" content="Zero-knowledge task management with E2E encryption" />
	<link rel="icon" type="image/svg+xml" href="{base}/favicon.svg" />
</svelte:head>

<!-- No {:else} branch: while the session is not yet initialized we render
     nothing, so the static #app-loading overlay from app.html stays visible
     until the content wrapper below (with .svelte-app-ready) mounts and hides
     it via `body:has(.svelte-app-ready) #app-loading`. A second Svelte loader
     here used to swap #app-loading out for a differently styled spinner,
     producing a visible mid-boot flash. -->
{#if $session?.isInitialized || initTimeout || isPublicShareRoute}
	<div bind:clientHeight={bannerStackHeight}>
		{#if __REBORN_NATIVE__}
			<UpdatePausedBanner />
		{/if}
		<!-- Not while the update pause holds the server traffic: signing in again
		     could not get through (UpdatePausedBanner says why). -->
		<SessionExpiredBanner
			visible={$sessionExpired && navigator.onLine && !$appUpdateStore.paused}
			accountDeleted={$accountDeleted}
			username={$session?.user?.username ?? ''}
			onReAuth={(password) => authOperationsService.reAuthenticate(password)}
			onVerifyTotp={(challengeToken, code) =>
				authOperationsService.verifyTotpForReauth(challengeToken, code)}
			onSignOut={signOutOfThisDevice}
		/>
	</div>
	<RequireSessionModal
		accountDeleted={$accountDeleted}
		username={$session?.user?.username ?? ''}
		onReAuth={(password) => authOperationsService.reAuthenticate(password)}
		onVerifyTotp={(challengeToken, code) =>
			authOperationsService.verifyTotpForReauth(challengeToken, code)}
		onSignOut={signOutOfThisDevice}
	/>
	<div
		class="svelte-app-ready min-h-[calc(100vh-var(--rn-banner-h,0px))] bg-background text-foreground transition-colors"
		style="--rn-banner-h: {bannerStackHeight}px"
	>
		{#if children}
			{@render children()}
		{/if}
	</div>
	<LocalModeWelcome />
	<Toaster />
	<WhatsNewDialog
		bind:open={whatsNew.open}
		app="task"
		platform={wnPlatform}
		fullChangelogHref={changelogHref}
	/>
	{#if __REBORN_NATIVE__}
		<UpdateRequiredGate />
	{/if}
{/if}

{#if __REBORN_NATIVE__ && curtainUp}
	<!-- App Lock curtain: an empty surface over everything the app shows,
	     toasts and dialogs included, from the moment it leaves the foreground
	     until the resume handler has decided whether to re-lock. It starts below
	     the status bar so the brand strip does not blink on the way back.
	     Outside the app-ready gate: nothing below depends on it. -->
	<div
		class="fixed inset-x-0 top-[env(safe-area-inset-top,0px)] bottom-0 z-[2147483646] bg-background"
		aria-hidden="true"
		data-app-lock-curtain
	></div>
{/if}

{#if __REBORN_NATIVE__}
	<!-- Brand strip behind the transparent system status bar (PWA parity: on
	     the installed web app Chrome paints this area from the theme-color
	     meta, #43a047). The shells run edge-to-edge (enforced on Android
	     15+/16; iOS always worked this way), so the bar's "background" is
	     whatever the app draws beneath it - this fixed band, sized by the top
	     safe-area inset (0 in landscape), is that background. Light icons come
	     from native-shell.ts. Rendered outside the app-ready gate so the bar is
	     branded from first paint, and above UpdateRequiredGate (z-100) because
	     it stands in for a system surface. -->
	<div
		class="pointer-events-none fixed inset-x-0 top-0 z-[110] h-[env(safe-area-inset-top,0px)] bg-[#43a047]"
		aria-hidden="true"
	></div>
{/if}
