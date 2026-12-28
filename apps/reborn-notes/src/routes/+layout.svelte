<script lang="ts">
  import '../app.css';
  import { onMount, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import { Toaster, WhatsNewDialog } from '@reborn/ui';
  import { browser } from '$app/environment';
  import type { Snippet } from 'svelte';
  import { goto } from '$lib/utils/navigation';
  import { getShareBase } from '$lib/utils/share-base';
  import { shareDeepLinkToRoute } from '@reborn/platform';
  import { launchLinkFrom, openShareLink, shareLinkOpening } from '$lib/services/share-link';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { afterNavigate, onNavigate } from '$app/navigation';
  import { initializeStorage, isDatabaseInitialized } from '@reborn/storage';
  import { cryptoManager } from '@reborn/crypto';
  import { getSettings } from '$lib/utils/app-settings';
  import { appSettings } from '$lib/stores/app-settings.store';
  import { syncedSettings } from '$lib/services/synced-settings.service';
  import { foldersStore } from '$lib/stores/folders.store';
  import { tagsStore } from '$lib/stores/tags.store';
  import { savedSearchesStore } from '$lib/stores/saved-searches.store';
  import { notesStore } from '$lib/stores/notes.store';
  import { authStore } from '$lib/stores/auth.store';
  import { sharesStore } from '$lib/stores/shares.store';
  import { pullFromServer, pushPendingItems, refreshStoresAfterPull } from '$lib/services/notes-sync.service';
  import {
    initFolderSync,
    refreshFolderSyncStatus,
    runFolderSync
  } from '$lib/services/folder-sync.service';
  import { runNotesAutoBackupIfDue } from '$lib/services/auto-backup';
  import { verifyAndRebuildLocalShadowIndexes } from '$lib/services/shadow-index-reconciler.service';
  import { noteIndex } from '$lib/services/note-index.svelte';
  import { cleanupNullFkFields } from '$lib/services/idb-cleanup.service';
  import {
    refreshPendingCount,
    isOnline,
    sessionExpired,
    accountDeleted,
    localOnly
  } from '$lib/stores/sync-status.store';
  import { platform } from '$lib/platform';
  import { initI18n, setLocale, locale, t } from '$lib/stores/i18n.store';
  import { reAuthenticate, verifyTotpForReauth } from '$lib/services/notes-auth.service';
  import { SessionExpiredBanner, RequireSessionModal } from '@reborn/ui';
  import InitialSyncBanner from '$lib/components/sync/InitialSyncBanner.svelte';
  import PeriodicDuplicatesDialog from '$lib/components/notes/PeriodicDuplicatesDialog.svelte';
  import PeriodicFolderDuplicatesDialog from '$lib/components/notes/PeriodicFolderDuplicatesDialog.svelte';
  import LocalModeWelcome from '$lib/components/LocalModeWelcome.svelte';
  import UpdateRequiredGate from '$lib/components/layout/UpdateRequiredGate.svelte';
  import UpdatePausedBanner from '$lib/components/layout/UpdatePausedBanner.svelte';
  import { appUpdateStore } from '$lib/stores/app-update.store';
  import { checkNativeUpdateGate } from '$lib/utils/native-app-update';
  import { purgeNativeExports } from '$lib/utils/native-file-export';
  import {
    canOpenSettingsFrom,
    localizeDesktopMenu,
    onDesktopMenuSettings,
    onDesktopMenuNewNote,
    onDesktopMenuBackupNow,
    isNotesView,
    setNewNotePending
  } from '$lib/utils/desktop-menu';
  import { hideNativeSplash } from '$lib/utils/native-splash';
  import {
    appLockCurtain,
    dropAppLockCurtain,
    initAppLock,
    settleAppLockCurtain,
    shouldLockOnResume
  } from '$lib/services/app-lock.service';
  import { initWebLock } from '$lib/services/web-lock.service';
  import { createLogger } from '@reborn/utils';
  import { applyDocumentLocale, readDirectionOverride, type ReleasePlatform } from '@reborn/i18n';
  import { whatsNew } from '$lib/stores/whats-new.svelte';
  import { resolveWhatsNewPlatform } from '$lib/utils/whats-new-platform';
  import { markWhatsNewSeen, maybeShowWhatsNew } from '$lib/services/whats-new.service';
  import { applyNoteLeading, applyTextSize, devicePrefs } from '$lib/stores/device-prefs.store';
  import { applyNoteFont, loadNoteFonts } from '$lib/utils/note-font';

  const logger = createLogger('notes:layout');

  let { children }: { children: Snippet } = $props();

  // What's new dialog: platform drives release-notes filtering; the website
  // changelog (English + /pl only) backs the "Full changelog" link.
  const SITE_URL = (import.meta.env.PUBLIC_SITE_URL as string | undefined) ?? 'https://reapps.eu';
  /** The document title of every page that does not set one of its own. */
  const APP_TITLE = 're/notes';
  const changelogHref = $derived(`${SITE_URL}${$locale === 'pl' ? '/pl' : ''}/changelog`);
  let wnPlatform = $state<ReleasePlatform>('web');
  let wnPlatformReady = $state(false);

  let appReady = $state(false);
  let initTimeout = $state(false);
  // Measured height of the top banner stack (session-expired + initial-sync).
  // Exposed as --rn-banner-h so the viewport-height containers (main page
  // panels, settings roots) can subtract it: the banners sit in normal flow
  // ABOVE 100dvh layouts, so without the correction they push the bottom edge
  // (IconNav avatar) off screen - on iOS the safe-area inset makes a banner
  // taller and the clip obvious, but the overflow exists on web too. The two
  // banners are mutually exclusive in practice (session-expired vs first sync),
  // but measuring the wrapper sums them correctly if both ever show. 0 when none.
  let bannerStackHeight = $state(0);
  let hasTriggeredInitialSync = $state(false);

  // Public read-only share view (/s/<slug>): needs no storage, no auth and no
  // key, so it renders without waiting for the boot (the same bypass as
  // hooks.client.ts and init() below, guideline 59 rule #12). Read from the
  // route, not once at startup: a native shell boots at its start route and the
  // share link navigates here a moment later, while init() is still running.
  // Held back until appReady, the page mounted after that navigation had ended,
  // so its afterNavigate never ran and the share stayed on "Loading..." (cold
  // start from a link, 2026-12-18).
  const isPublicShareRoute = $derived(
    ($page?.url?.pathname ?? '').startsWith(`${base || ''}/s/`)
  );
  // A share link is on its way (share-link.ts) and no key is in memory: the
  // app is locked or signed out, and the guard below holds its redirect for the
  // link. Nothing of the app is rendered meanwhile. On a cold start the splash
  // stays until the share view; on a return from the background that re-locked
  // the app, the notes that were on screen go at once, as they do when the lock
  // screen takes over.
  const waitsForShareLink = $derived($shareLinkOpening && !$authStore.hasE2E);
  // What mounts the content below: the share view, or the booted app / the 2s net.
  const canRender = $derived(
    isPublicShareRoute || ((appReady || initTimeout) && !waitsForShareLink)
  );

  // App Lock curtain (app-lock.service): up from the moment the app leaves the
  // foreground until the resume handler below has decided whether to re-lock,
  // so the notes that were on screen do not show for a moment in front of the
  // lock screen. It hides the app's own content only: a lock or login screen
  // and the public share view may be seen, and take it down.
  const isAuthPath = $derived(($page?.url?.pathname ?? '').startsWith(`${base || ''}/auth/`));
  const curtainUp = $derived($appLockCurtain && !isAuthPath && !isPublicShareRoute);
  $effect(() => {
    if ($appLockCurtain && (isAuthPath || isPublicShareRoute)) dropAppLockCurtain();
  });

  // Native: drop the held system splash the moment the shell can paint -
  // appReady (populated first paint), the 2s initTimeout net or the public
  // share view, i.e. exactly the condition that mounts the app shell below.
  // Effects run after the DOM update, so by the time hide() crosses the bridge
  // the shell (or the auth-guard redirect target) is already rendering; the
  // config fade-out masks the handoff. If this never runs (JS dead), the
  // config's launchShowDuration auto-hide is the fallback. See native-splash.ts.
  $effect(() => {
    if (!__REBORN_NATIVE__) return;
    if (canRender) void hideNativeSplash();
  });

  // Auth guard - blocked until onMount finishes initialization (appReady).
  // Uses untrack on goto() to prevent reactive dependency on navigation result.
  $effect(() => {
    if (!browser || !appReady) return;
    const path = $page.url.pathname;
    const basePath = base || '';
    const isAuthRoute =
      path === `${basePath}/auth/login` ||
      path.startsWith(`${basePath}/auth/login`) ||
      path.startsWith(`${basePath}/auth/register`) ||
      path.startsWith(`${basePath}/auth/unlock`) ||
      path.startsWith(`${basePath}/auth/lock`) ||
      path.startsWith(`${basePath}/auth/applock`) ||
      path.startsWith(`${basePath}/auth/2fa`);

    // The public read-only share view (isPublicShareRoute) needs no account.

    // A share link on its way goes first. The router keeps one navigation at a
    // time, so a redirect issued now would replace the link's and the user
    // would get the lock screen and then their notes instead of the share
    // (2026-12-18). The lock itself is not held back: the index is cleared as
    // always, only the navigation waits. When the link has landed the route is
    // public and nothing is left to do; when it was given up, the flag drops
    // and this effect runs again.
    const linkOpening = $shareLinkOpening;
    const toLockScreen = (target: string) => {
      untrack(() => noteIndex.clear());
      if (linkOpening) return;
      untrack(() => {
        goto(target);
      });
    };

    // A local passcode wrap = local data locked behind a passcode on this
    // origin. Route to the lock screen first, before any account / local-mode
    // decision - a sync, race-free check (the wrap is cleared whenever an
    // account key is set, so its presence unambiguously means local-only +
    // locked) so a still-resolving auth store can't flash the login or unlock
    // form instead of the lock screen.
    if (cryptoManager.isLocalPasscodeLocked() && !isAuthRoute && !isPublicShareRoute) {
      toLockScreen('/auth/lock');
      return;
    }

    if (
      !$authStore.isAuthenticated &&
      !$authStore.isLocalOnly &&
      !isAuthRoute &&
      !isPublicShareRoute
    ) {
      toLockScreen('/auth/login');
      return;
    }

    // Native App Lock: key is in the vault but gated behind a biometric prompt
    // (cold start, or resume after the idle timeout). Route to the biometric
    // lock screen before the password-unlock check below, so an account user
    // gets Face ID / fingerprint, not the password form. Inert on web (no
    // vault) and when App Lock is off. See guideline 66.
    if (cryptoManager.isAppLockLocked() && !isAuthRoute && !isPublicShareRoute) {
      toLockScreen('/auth/applock');
      return;
    }

    if ($authStore.isAuthenticated && !$authStore.hasE2E && !isAuthRoute && !isPublicShareRoute) {
      toLockScreen('/auth/unlock');
      return;
    }
  });

  // What's new: once the app is unlocked and showing content - never over a
  // lock/auth screen - open the dialog for a highlighted update or light the
  // unread dot (avatar menu, Settings row) for a smaller one. Mirrors the guard
  // above: account user with the E2E key, or local-only, and not gated behind a
  // passcode / App Lock. maybeShowWhatsNew opens at most once and the baseline
  // moves only when the dialog is shown, so a still-locked session never burns
  // the prompt.
  $effect(() => {
    if (!browser || !appReady || !wnPlatformReady) return;
    const unlocked = ($authStore.isAuthenticated && $authStore.hasE2E) || $authStore.isLocalOnly;
    if (!unlocked) return;
    if (cryptoManager.isLocalPasscodeLocked() || cryptoManager.isAppLockLocked()) return;
    maybeShowWhatsNew('notes', wnPlatform);
  });

  // Any way the dialog opens (automatically, avatar menu, Settings) counts as
  // seen: advance the baseline and put the unread dot out.
  $effect(() => {
    if (!whatsNew.open) return;
    untrack(() => markWhatsNewSeen('notes'));
  });

  // Re-decrypt all stores when E2E key becomes available (e.g. after unlock/login flow).
  // Also triggers pull from server - covers the case where onMount already ran
  // before authentication completed (login → goto('/') stays within the same SPA session).
  $effect(() => {
    if (!browser) return;
    if (!$authStore.hasE2E) {
      // Locked (or not yet unlocked): allow the NEXT unlock to re-hydrate. The
      // root layout never remounts on a soft lock -> unlock (the lock screen
      // lives under it), so without resetting this one-shot flag the cleared
      // noteIndex would stay empty after a local passcode unlock until a hard
      // reload. Resetting here makes runSync() rebuild on re-unlock. See
      // guideline 64 (local passcode lock/unlock).
      hasTriggeredInitialSync = false;
      return;
    }
    if (hasTriggeredInitialSync) return; // onMount already kicked off a pull

    hasTriggeredInitialSync = true;
    const runSync = async () => {
      // Re-initialize storage if the connection was terminated
      // (e.g. user deleted IndexedDB in DevTools while the app was open).
      // initializeStorage() is idempotent - safe to call unconditionally.
      if (!isDatabaseInitialized()) {
        await initializeStorage('notes');
      }
      // Pull E2E synced settings now that the master key is available.
      // Re-init appSettings so theme/locale reflect the server state.
      // Local-only mode has no server account: skip the settings pull (it would
      // just fail auth and log a warning). Local IDB stays the source of truth.
      if (!get(authStore).isLocalOnly) {
        try {
          const { applied, fetched } = await syncedSettings.pullAndMerge();
          if (applied) await appSettings.refresh();
          if (fetched) {
            // Definitive server view obtained - unlock the phrase-publish
            // branch of the auto-backup reconcile (it must never publish on
            // "field absent locally", which a failed pull also looks like).
            const { markSettingsPullSucceeded } = await import(
              '$lib/services/auto-backup/phrase-sync'
            );
            markSettingsPullSucceeded();
          }
        } catch (err: unknown) {
          logger.warn('Synced settings pull on E2E unlock failed', err);
        }
      }
      // Build NoteIndex FIRST (in parallel with folders/tags), then refresh notesStore
      await Promise.all([
        foldersStore.refresh(),
        tagsStore.refresh(),
        savedSearchesStore.refresh(),
        noteIndex.build()
      ]);
      notesStore.refresh();
      // Push pending offline edits BEFORE pull - otherwise pullFromServer's
      // version checks could mask unsynced local changes on the next write.
      await pushPendingItems().catch(() => {});
      const synced = await pullFromServer();
      if (synced) {
        // Repair any shadow-index drift from earlier pulls where crypto wasn't
        // ready when metadata_encrypted was decoded. sync_version guard in
        // pullNotes hides this corruption forever otherwise; run before the
        // post-pull refresh so the rebuilt noteIndex sees the fixed rows.
        await verifyAndRebuildLocalShadowIndexes().catch((err) =>
          logger.warn('Shadow-index reconcile failed', err)
        );
        await refreshStoresAfterPull();
      }
      // Live folder sync: scan the linked local directory once the unlock
      // sync settled. No-ops unless configured + auto-sync enabled.
      void runFolderSync('auto');
      // Automated backup: write an encrypted snapshot to the user's folder if
      // due. Native-only and internally gated (enabled + folder + cadence +
      // unchanged-skip), so firing blind here is safe and a no-op on web.
      void runNotesAutoBackupIfDue();
    };
    // fire-and-forget: initial sync, errors handled by sync service
    runSync().catch(() => {});
  });

  // ── Cross-device freshness: "user is active" pull triggers ──────────────
  // One shared 30s cooldown for both activity triggers below (tab-return
  // visibility + in-app navigation), so a nav right after a tab-return - or a
  // burst of navigations - coalesces into a single delta pull instead of
  // hammering the server. Push-before-pull with the same auth/online guards as
  // the periodic interval; a pure delta pull (no forced reconcile), cheap on
  // large accounts (guideline 36 rule 18.e).
  let lastActivitySyncAt = 0;
  const ACTIVITY_SYNC_DEBOUNCE_MS = 30_000;
  function activitySync(): void {
    if (!browser) return;
    if (!navigator.onLine) return;
    if (!($authStore.isAuthenticated && $authStore.hasE2E)) return;
    const now = Date.now();
    if (now - lastActivitySyncAt < ACTIVITY_SYNC_DEBOUNCE_MS) return;
    lastActivitySyncAt = now;
    pushPendingItems().catch(() => {});
    pullFromServer()
      .then(async (synced) => {
        if (synced) await refreshStoresAfterPull();
      })
      .catch(() => {});
  }

  // Pull on in-app navigation (web + native). SvelteKit client-side navigation
  // fires no visibilitychange, so without this an actively-used tab/app shows a
  // peer device's edits only after the 5-min interval - the user navigates
  // around (opens a folder, switches notes) but never tab-switches. Opening a
  // new view is a strong "I'm looking now" signal. Cooldown-gated by activitySync
  // (shared with tab-return). Skip the initial load (`type === 'enter'`; in this
  // client-rendered app its `from` is not null, only `from.url` is): the boot
  // sync in onMount already covers it. Guard-gated inside activitySync, so a nav
  // on an auth/lock screen is a no-op. See guideline 36.
  afterNavigate((nav) => {
    if (nav.type === 'enter') return;
    activitySync();
  });

  // A page that names itself (<svelte:head><title>) leaves its name on the
  // document when it goes: Svelte sets document.title and puts nothing back, so
  // the next page without a title of its own kept it, in the tab and in what a
  // screen reader hears after a navigation ("Automatic backup - re/notes" over the
  // list). Before the next page is drawn the title goes back to the app's own;
  // a page with a title sets it again as it mounts. The same page with other
  // parameters is left alone: it is not mounted again, so nothing would set its
  // title back.
  onNavigate((nav) => {
    if (nav.from?.route.id !== nav.to?.route.id) document.title = APP_TITLE;
  });

  onMount(() => {
    if (!browser) return;

    // Timeout fallback - show app even if initialization stalls (e.g. slow IndexedDB)
    const timeoutId = setTimeout(() => {
      initTimeout = true;
    }, 2000);

    // Web App Lock (opt-in, off by default): idle timer + cross-tab lock.
    // The controller installs nothing while the lock is off. Skipped on the
    // public share view, which never holds a key. No-op on native.
    if (!window.location.pathname.startsWith(`${base || ''}/s/`)) {
      initWebLock();
    }

    // Media query listener for system color scheme changes
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSchemeChange = () => applyTheme('system');

    const init = async () => {
      // Public read-only share view (/s/[slug]) bypass: no auth, no IndexedDB,
      // no sync needed. The snapshot page fetches its own ciphertext and
      // decrypts client-side with the URL-fragment key. Without this guard,
      // initializeStorage() would create an empty Reborn_notes_DB in the
      // visitor's browser - bloat + storage pollution for anonymous viewers.
      // The theme-flash inline script in app.html has already applied the
      // right dark/light class from localStorage + prefers-color-scheme, so
      // we don't need appSettings.init() either. See guideline 59.
      const basePath = base || '';
      if (window.location.pathname.startsWith(`${basePath}/s/`)) {
        appReady = true;
        return;
      }

      // 1. Wait for CryptoManager to restore key from sessionStorage (if any)
      await cryptoManager.waitForRestore();

      // 2. Initialize IndexedDB storage (notes, folders, settings)
      if (!isDatabaseInitialized()) {
        try {
          await initializeStorage('notes');
        } catch (e: unknown) {
          logger.error('Failed to initialize storage:', e);
        }
      }

      //    Project the linked-directory configs into folderSyncStatus now
      //    that IndexedDB is open (fire-and-forget; nothing below waits on
      //    it). This used to run inside initFolderSync(), wired in onMount
      //    before init() settles, and raced the DB open on a cold start:
      //    getAll() soft-returns [] on a not-yet-open database and nothing
      //    re-projected afterwards, so the folder tree occasionally lost its
      //    sync markers for the whole session while the settings page (which
      //    refreshes on mount) still listed every link.
      void refreshFolderSyncStatus();

      // 2a. Initialize SSO auth state AFTER storage is ready and BEFORE the
      //     cleanup migration - cleanup repairs malformed user_id in legacy
      //     local records, which needs the current account's UUID.
      //     (reads shared localStorage from reborn-task if same origin)
      authStore.initialize();

      // 2b. One-shot cleanup of legacy null FK fields + malformed user_id in
      //     IDB. Idempotent and gated by a versioned localStorage flag - runs
      //     once per browser profile per migration version. Awaited so it
      //     completes before sync touches the same records. Bounded by local
      //     IDB size (typically <1s). Re-runs on next boot if user_id repair
      //     was skipped because auth wasn't ready.
      await cleanupNullFkFields(get(authStore).userId);

      // 3. Wire the shares store so the per-note badge / IconNav badge stay in
      //    sync across lock/unlock cycles. init() is idempotent and self-guards
      //    on crypto.isInitialized() - safe to call here even on a fresh app
      //    boot before the user has unlocked their master key. See guideline 59.
      sharesStore.init();

      // 4. Refresh base stores, and for a returning unlocked user build the
      //    NoteIndex + hydrate notesStore, all BEFORE flipping appReady. The
      //    appReady gate both unblocks the auth-guard $effect AND mounts the
      //    shell, so mounting it against an empty index paints a momentary
      //    "No notes" empty state for a user who actually has notes - the loader
      //    hands control to an empty shell. Building first makes the shell paint
      //    populated. The unauth / locked paths build nothing and fall straight
      //    through to appReady, so the guard still redirects them to
      //    login/lock/unlock without added delay. try/finally guarantees
      //    appReady even if a refresh/build rejects, so a storage error can't
      //    strand the boot behind the loader (the 2s initTimeout is only the
      //    last-resort net). See guideline 61 (Fix 7).
      try {
        await Promise.all([foldersStore.refresh(), tagsStore.refresh(), savedSearchesStore.refresh()]);
        if ($authStore.isAuthenticated && $authStore.hasE2E) {
          hasTriggeredInitialSync = true; // prevent $effect from duplicating pull
          // Build NoteIndex (data already in IndexedDB from init above), then
          // hydrate the list synchronously so the shell mounts with notes.
          await noteIndex.build();
          notesStore.refresh();
        }
      } finally {
        // 5. Mark app as ready - unblocks auth guard $effect + mounts the shell.
        appReady = true;
      }

      // 6. Background sync for an authenticated + E2E user - runs after the
      //    shell is up (the index it needs was already built above).
      if ($authStore.isAuthenticated && $authStore.hasE2E) {
        // Push pending offline edits BEFORE pull - guarantees local unsynced
        // changes reach the server before we merge the remote state in.
        pushPendingItems()
          .catch(() => {})
          .then(() => pullFromServer())
          .then(async (synced) => {
            if (synced) {
              // See $effect runSync above for why shadow-index reconcile runs
              // here too: cold-start unlock with corrupted IDB rows from a
              // previous session needs the same self-healing path.
              await verifyAndRebuildLocalShadowIndexes().catch((err) =>
                logger.warn('Shadow-index reconcile failed', err)
              );
              await refreshStoresAfterPull();
            }
          })
          .catch(() => {
            /* offline - local data remains */
          })
          .finally(() => {
            // Live folder sync: scan the linked local directory after the
            // boot sync settles (also offline - the import is local-first).
            void runFolderSync('auto');
          });
      }

      // Initialize pending sync count after stores are loaded
      void refreshPendingCount();

      // i18n is initialized in +layout.ts (before render)

      // Pull E2E synced settings before applying theme/locale so a fresh
      // device sees the user's preferences instead of IDB defaults.
      if (cryptoManager.isInitialized() && !$authStore.isLocalOnly) {
        try {
          const { fetched } = await syncedSettings.pullAndMerge();
          if (fetched) {
            // Same unlock-path signal as in runSync: a definitive server view
            // permits the phrase-publish branch of the auto-backup reconcile.
            const { markSettingsPullSucceeded } = await import(
              '$lib/services/auto-backup/phrase-sync'
            );
            markSettingsPullSucceeded();
          }
        } catch (err: unknown) {
          logger.warn('Synced settings pull failed - falling back to local IDB', err);
        }
      }

      try {
        await appSettings.init();
        const settings = await getSettings();

        if (settings?.language) {
          await setLocale(settings.language);
        }
      } catch {
        // Fallback: use system preference
        applyTheme('system');
      }

      // Watch system color scheme changes
      mediaQuery.addEventListener('change', handleSchemeChange);
    };

    init().catch((e) => {
      logger.error('Initialization failed:', e);
    });

    // What's new: resolve the platform so both the Settings dialog and the
    // auto-open effect filter release notes correctly. The dialog itself is
    // opened by the unlock-gated $effect above, never on a fixed timer.
    void resolveWhatsNewPlatform().then((p) => {
      wnPlatform = p;
      wnPlatformReady = true;
    });

    // Initialize network monitoring (sets up online/offline listeners)
    const unsubscribeNetwork = isOnline.subscribe(() => {});

    // Live folder sync triggers (visibility + interval). All conditions
    // (support, config, auth, cooldown) are re-validated inside each run,
    // so this is safe to wire before storage/auth finish initializing. The
    // status projection is NOT done here - init() step 2 does it once the
    // database is open (see initFolderSync for the boot race this avoids).
    const cleanupFolderSync = initFolderSync();

    // Periodic sync every 5 minutes when online and authenticated
    const syncInterval = setInterval(
      () => {
        if ($authStore.isAuthenticated && $authStore.hasE2E && navigator.onLine) {
          // fire-and-forget: periodic sync, errors handled internally
          pushPendingItems().catch(() => {});
          pullFromServer()
            .then(async (synced) => {
              if (synced) await refreshStoresAfterPull();
            })
            .catch(() => {});
        }
      },
      5 * 60 * 1000
    );

    // Tab-return / foreground sync (web + installed PWA). On mobile the user
    // leaves and re-enters the app dozens of times a day; without this they see
    // stale data (a peer device's edits) until the 5-min interval fires. Routes
    // through activitySync (shared 30s cooldown with the in-app navigation sync).
    //
    // Native drives the same refresh through platform.lifecycle.onResume below
    // (visibilitychange is unreliable under capacitor://), so this listener is
    // dead-code-eliminated from the native bundle to avoid a double sync on resume.
    let offForegroundSync: (() => void) | undefined;
    if (!__REBORN_NATIVE__) {
      const onForegroundSync = () => {
        if (document.visibilityState !== 'visible') return;
        activitySync();
      };
      document.addEventListener('visibilitychange', onForegroundSync);
      offForegroundSync = () => document.removeEventListener('visibilitychange', onForegroundSync);
    }

    // In-app activity sync (web + native). The notes shell is a single route
    // ('/'), so switching notes (activeNoteId store) or IconNav sections
    // (activeSection page state, plus folder/tag/saved-search sub-selections)
    // changes STATE, not the URL - afterNavigate and visibilitychange never fire
    // for them, so those views showed a peer's edits only after the 5-min
    // interval. A capture-phase pointerdown on the document is a robust "user is
    // actively using the app" signal that can't miss a particular view-state
    // variable, and it fires under capacitor:// too. Cooldown-gated by
    // activitySync (shared 30s), so a burst of taps coalesces into a single delta
    // pull; passive + capture so it never interferes with any handler. See
    // guideline 36.
    const onPointerActivity = () => activitySync();
    document.addEventListener('pointerdown', onPointerActivity, { capture: true, passive: true });

    // Native: there is no Service Worker under capacitor://, so returning to the
    // foreground (App 'resume') drives the sync that the SW + online-transition
    // handler cover on web. Push BEFORE pull (same ordering as everywhere else)
    // so a pull can't overwrite still-pending offline edits. Native-only -> the
    // whole block is dead-code-eliminated from the web bundle.
    let offResume: (() => void) | undefined;
    let offDeepLink: (() => void) | undefined;
    let offMenuSettings: (() => void) | undefined;
    let offMenuNewNote: (() => void) | undefined;
    let offMenuBackupNow: (() => void) | undefined;
    let deferredBootTimer: ReturnType<typeof setTimeout> | undefined;
    if (__REBORN_NATIVE__) {
      // App Lock: start tracking background time so a resume after the idle
      // timeout re-locks (wires platform.lifecycle.onPause once).
      initAppLock();

      offResume = platform.lifecycle.onResume(() => {
        // App Lock first: if the app was backgrounded past the idle timeout,
        // re-lock and show the biometric screen instead of syncing while
        // unlocked. No-op when App Lock is off.
        if (shouldLockOnResume()) {
          authStore.lockAppNow();
          // The guard clears the index on its way to a lock screen; with a
          // share on screen it has no way to go, so clear it here.
          noteIndex.clear();
          // A share link tapped in another app brings the app back and arrives
          // in the same moment, before or after this event. The lock screen
          // must not take its place: not while the link is on its way (the
          // guard holds its redirect too) and not once the share is on screen.
          // The share view is public and stays; the app is locked behind it
          // and the guard shows the lock screen on the way out.
          if (!isPublicShareRoute && !$shareLinkOpening) void goto('/auth/applock');
          // The curtain stays until the lock screen or the share has the screen.
          settleAppLockCurtain(true);
          return;
        }
        // Still unlocked: show the app again.
        settleAppLockCurtain(false);
        // Min-version gate re-check (throttled internally, fail-open).
        void checkNativeUpdateGate();
        if (__REBORN_DESKTOP__) {
          // Desktop resumes each time the window gets the focus back, which
          // can be dozens of times an hour, so the sync takes the shared 30s
          // cooldown of activitySync instead of pulling on every app switch.
          activitySync();
        } else if ($authStore.isAuthenticated && $authStore.hasE2E) {
          pushPendingItems().catch(() => {});
          pullFromServer()
            .then(async (synced) => {
              if (synced) await refreshStoresAfterPull();
            })
            .catch(() => {});
        }
        // Folder sync on return-to-foreground: native has no SW-driven foreground
        // sync and may not fire visibilitychange reliably under capacitor://, so
        // the lifecycle resume is the dependable signal. runFolderSync re-validates
        // support/auth/cooldown/single-flight internally, so firing blind is safe.
        void runFolderSync('auto');
        // Same for the automated backup: gated internally, safe to fire blind.
        void runNotesAutoBackupIfDue();
      });

      // Inbound App Links to a public share (https://<host>/notes/s/<slug>#k=...):
      // route into the in-app read-only viewer, keeping the key fragment
      // client-side (shareDeepLinkToRoute takes only links under this build's
      // share base, strips it and preserves #...).
      // The URL carries the decryption key, so it is never logged. The auth
      // guard $effect treats `/s/` as public, so this works locked or unlocked;
      // openShareLink keeps the guard's and the App Lock's own navigations
      // from replacing this one (share-link.ts).
      offDeepLink = platform.deepLinks.onOpen((url) => {
        const route = shareDeepLinkToRoute(url, getShareBase());
        if (route) void openShareLink(route);
      });
      // Cold start: the guard above and the lock screen wait until the link
      // that started the app, if any, has gone through the handler above.
      launchLinkFrom(platform.deepLinks.launchLinkDelivered());

      // Desktop app menu: "Settings..." (Cmd+,) opens the settings, except on
      // the sign-in and lock screens, where it does nothing.
      if (__REBORN_DESKTOP__) {
        offMenuSettings = onDesktopMenuSettings(() => {
          if (!appReady || !canOpenSettingsFrom(get(page).url.pathname, base || '')) return;
          void goto('/settings');
        });
        // "New Note" (Cmd+N): the notes view creates it itself when it is open
        // (+page.svelte). From another screen (Settings) open the notes view
        // and leave it a flag; not from the sign-in, lock or share screens.
        offMenuNewNote = onDesktopMenuNewNote(() => {
          const pathname = get(page).url.pathname;
          if (!appReady || !canOpenSettingsFrom(pathname, base || '')) return;
          if (isNotesView(pathname, base || '')) return;
          setNewNotePending();
          void goto('/');
        });
        // "Back Up Now": a backup right away, answered with a toast (and, when
        // it fails, by the notice above the sync status); without automatic
        // backup set up, the backup settings. Not from the sign-in, lock or
        // share screens.
        offMenuBackupNow = onDesktopMenuBackupNow(() => {
          if (!appReady || !canOpenSettingsFrom(get(page).url.pathname, base || '')) return;
          void (async () => {
            const [{ backUpNow }, { announceBackupNow }] = await Promise.all([
              import('$lib/services/auto-backup'),
              import('$lib/services/auto-backup/announce')
            ]);
            announceBackupNow(await backUpNow());
          })();
        });
      }

      // Deferred a few seconds so neither competes with the boot path
      // (guideline 61 rule): the first check of the min-version gate (Faza 5,
      // plan D5; later checks ride the resume handler above) and the sweep of
      // files earlier runs exported through the share sheet (audit 015 N4; an
      // export this run already made stays).
      deferredBootTimer = setTimeout(() => {
        void checkNativeUpdateGate();
        void purgeNativeExports({ earlierRunsOnly: true });
      }, 3000);
    }

    return () => {
      clearTimeout(timeoutId);
      clearInterval(syncInterval);
      offForegroundSync?.();
      document.removeEventListener('pointerdown', onPointerActivity, { capture: true });
      if (deferredBootTimer) clearTimeout(deferredBootTimer);
      unsubscribeNetwork();
      cleanupFolderSync();
      offResume?.();
      offDeepLink?.();
      offMenuSettings?.();
      offMenuNewNote?.();
      offMenuBackupNow?.();
      mediaQuery.removeEventListener('change', handleSchemeChange);
    };
  });

  // Keep <html lang> and <html dir> in sync with the UI locale. The server
  // already rendered both (%lang% / %dir% in app.html), so the first paint is
  // in the right direction; this follows later locale changes (and fixes up
  // native, whose prerendered shell always starts as en/ltr). `?dir=rtl`
  // forces RTL for smoke-testing the layout before an RTL locale ships.
  const dirOverride = browser ? readDirectionOverride(window.location.search) : null;
  $effect(() => {
    if (browser && $locale) {
      applyDocumentLocale($locale, dirOverride);
    }
  });

  // Desktop app menu (macOS) in the app's language: sent once the translations
  // are loaded and again on every language change ($t follows the locale).
  $effect(() => {
    if (!__REBORN_DESKTOP__) return;
    if (!appReady || !$locale) return;
    void localizeDesktopMenu($t);
  });

  // Text size (this device only, issue #511): interface scale as `font-size: N%`
  // on <html> and the note text multiplier as `--rn-note-scale`. Runs on the
  // first mount, while the static #app-loading overlay still covers the page,
  // so the app never paints at the default size first.
  $effect(() => {
    if (!browser) return;
    applyTextSize(document.documentElement, $devicePrefs);
  });

  // Note font (this device only, issue #546): `--rn-note-font` on <html>, read
  // by the Live Preview editor, the preview and the note title. Loading every
  // file of the chosen fonts here (not just what the first note needs) puts
  // them in the service worker's font cache while online, so the choice keeps
  // working offline. Nothing is fetched at the default.
  $effect(() => {
    if (!browser) return;
    const fonts = {
      noteFont: $devicePrefs.noteFont,
      noteArabicFont: $devicePrefs.noteArabicFont
    };
    applyNoteFont(document.documentElement, fonts);
    void loadNoteFonts(fonts);
  });

  // Line spacing of note content (this device only, issue #546):
  // `--rn-note-leading` on <html> = the chosen line spacing times the extra
  // line height the chosen note font asks for.
  $effect(() => {
    if (!browser) return;
    applyNoteLeading(document.documentElement, {
      noteLineSpacing: $devicePrefs.noteLineSpacing,
      noteFont: $devicePrefs.noteFont,
      noteArabicFont: $devicePrefs.noteArabicFont
    });
  });

  // iOS Safari safety net + visual-viewport tracker.
  //
  // Safety net: app.css locks <html>/<body> with position:fixed, but if Safari
  // ever ends up with non-zero scrollTop on the document element (race during
  // font load, focus before stylesheet apply, …), the app header would slide
  // off-screen. Reset document scroll on every window scroll / vv resize.
  //
  // Visual-viewport tracker: when the soft keyboard opens on iOS Safari, the
  // layout viewport doesn't shrink (100dvh stays full size) and Safari may
  // "page-shift" the layout viewport upward to keep the focused contenteditable
  // visible - pushing our sticky header above the visible area. Mirror the
  // current visualViewport state into CSS vars so the mobile note panel can
  // size itself to vv.height and counter-translate by vv.offsetTop, keeping
  // the header anchored to the top of the visible area regardless of caret
  // position. Used in apps/reborn-notes/src/routes/+page.svelte (mobile root).
  $effect(() => {
    if (!browser) return;
    const root = document.documentElement;
    const vv = window.visualViewport;

    const update = () => {
      // Public share view (/s/[slug]) opts out of the body scroll-lock so the
      // page can use the native browser scrollbar. Skip the safety reset and
      // visual-viewport tracking here - none of it applies to the read-only
      // share page (no contenteditable, no keyboard, no mobile note panel).
      if (root.classList.contains('share-view')) return;

      if (root.scrollTop !== 0) root.scrollTop = 0;
      if (document.body.scrollTop !== 0) document.body.scrollTop = 0;

      if (!vv) return;
      // Round to integers - sub-pixel jitter from iOS during scroll causes
      // useless reflows.
      const h = Math.round(vv.height);
      const offsetTop = Math.round(vv.offsetTop);
      const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      root.style.setProperty('--rn-vv-height', `${h}px`);
      root.style.setProperty('--rn-vv-offset-top', `${offsetTop}px`);
      root.style.setProperty('--rn-keyboard-inset', `${inset}px`);
    };

    update();
    window.addEventListener('scroll', update, { passive: true });
    // window 'resize' too: in a desktop browser visualViewport.resize fires on a
    // window resize, but the macOS "Designed for iPad" shell (and iPad Stage
    // Manager) can resize the window WITHOUT a reliable vv 'resize', leaving
    // --rn-keyboard-inset / --rn-vv-* stale. Refresh on the window event as well.
    window.addEventListener('resize', update);
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
    };
  });

  function applyTheme(theme: 'light' | 'dark' | 'system') {
    const root = document.documentElement;
    if (theme === 'system') {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      root.classList.toggle('dark', prefersDark);
    } else {
      root.classList.toggle('dark', theme === 'dark');
    }
    // Cache for inline script in app.html
    try {
      localStorage.setItem('reborn-notes-theme', theme);
    } catch {
      /* */
    }
  }
</script>

{#if canRender}
  <!-- `svelte-app-ready` lets the inline loading indicator in app.html hide
       itself via `body:has(.svelte-app-ready) #app-loading`. `display: contents`
       keeps the wrapper transparent to the layout flow.

       There is intentionally no {:else} branch: while !appReady we render
       nothing, so the static #app-loading overlay from app.html stays visible
       until content mounts. A second Svelte loader here used to swap #app-loading
       out for a differently styled spinner (different color and background),
       producing a visible mid-boot flash. -->
  <div
    class="svelte-app-ready"
    style="display: contents; --rn-banner-h: {bannerStackHeight}px"
  >
    <div bind:clientHeight={bannerStackHeight}>
      {#if __REBORN_NATIVE__}
        <UpdatePausedBanner />
      {/if}
      <!-- Not while the update pause holds the server traffic: signing in
           again could not get through (UpdatePausedBanner says why). -->
      <SessionExpiredBanner
        visible={$sessionExpired && navigator.onLine && !$localOnly && !$appUpdateStore.paused}
        accountDeleted={$accountDeleted}
        username={$authStore.username ?? ''}
        onReAuth={reAuthenticate}
        onVerifyTotp={verifyTotpForReauth}
        onSignOut={() => authStore.logout()}
      />
      <InitialSyncBanner />
    </div>
    <RequireSessionModal
      accountDeleted={$accountDeleted}
      username={$authStore.username ?? ''}
      onReAuth={reAuthenticate}
      onVerifyTotp={verifyTotpForReauth}
      onSignOut={() => authStore.logout()}
    />
    {@render children()}
    <Toaster />
    <WhatsNewDialog
      bind:open={whatsNew.open}
      app="notes"
      platform={wnPlatform}
      fullChangelogHref={changelogHref}
    />
    <LocalModeWelcome />
    <PeriodicDuplicatesDialog />
    <PeriodicFolderDuplicatesDialog />
    {#if __REBORN_NATIVE__}
      <UpdateRequiredGate />
    {/if}
  </div>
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
       meta, #FFD43B). The shells run edge-to-edge (enforced on Android
       15+/16; iOS always worked this way), so the bar's "background" is
       whatever the app draws beneath it - this fixed band, sized by the top
       safe-area inset (0 in landscape), is that background. Icon contrast
       comes from native-system-bars.ts. Rendered outside the app-ready gate
       so the bar is branded from first paint, and above UpdateRequiredGate
       (z-100) because it stands in for a system surface. -->
  <div
    class="pointer-events-none fixed inset-x-0 top-0 z-[110] h-[env(safe-area-inset-top,0px)] bg-[#FFD43B]"
    aria-hidden="true"
  ></div>
{/if}
