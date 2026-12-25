import { writable, derived, get } from 'svelte/store';
import { browser } from '$app/environment';
import { noteStore, folderStore, tagStore } from '@reborn/storage';
import type { SyncErrorCode } from '@reborn/types';
import { recheckWhenSyncIsSlow } from '@reborn/platform';
import {
  connectivity,
  connectivityStore,
  isOnline as connectivityIsOnline,
  checkOnline as checkConnectivityOnline
} from './connectivity.store';
import { appUpdateStore } from './app-update.store';

// ── Types ────────────────────────────────────────────────────────

export type SyncStatusType =
  | 'synced'
  | 'syncing'
  | 'offline'
  | 'error'
  // One or more records were permanently rejected by the server (a 4xx the
  // client can't fix by retrying) and dropped from the retry set. Distinct from
  // transient 'error': this needs user action (e.g. shrink an oversized note).
  | 'sync_error'
  | 'pending'
  | 'needs_sync'
  | 'session_expired'
  | 'local_only'
  // Native build below the server's min_build: its server traffic is paused
  // until the app is updated (update-pause.ts in @reborn/platform). Outranks
  // offline / errors, which the pause itself causes.
  | 'update_required';

export interface SyncStatusState {
  status: SyncStatusType;
  pendingCount: number;
  errorCount: number;
  lastSyncedAt: string | null;
}

// ── Online/offline ───────────────────────────────────────────────

// Re-export the active-probe connectivity store under the legacy `isOnline`
// name so consumers don't need to change. `navigator.onLine` is unreliable
// with a VPN tunnel (e.g. Proton in airplane mode), so we back this with a
// real HTTP probe - see `connectivity.store.ts`.
export const isOnline = connectivityIsOnline;

/** Synchronous helper to check current online status (probe-backed). */
export const checkOnline = checkConnectivityOnline;

// When connectivity transitions offline → online, kick off a sync just like
// the old `window.addEventListener('online')` handler did. CRITICAL: push
// BEFORE pull - parallel runs let pull overwrite still-pending offline edits.
if (browser && connectivityStore) {
  let wasOnline = connectivityStore.getState().status === 'online';
  connectivity.subscribe(($c) => {
    const nowOnline = $c.status === 'online';
    if (nowOnline && !wasOnline) {
      import('$lib/services/notes-sync.service').then(
        async ({
          pullFromServer,
          pushPendingItems,
          refreshStoresAfterPull,
          requestFullReconcileNextPull
        }) => {
          try {
            // Coming back online: we may have missed deletes while offline, so
            // force a full id reconcile (all_ids) on this pull, not a bare delta.
            requestFullReconcileNextPull();
            await pushPendingItems();
            const synced = await pullFromServer();
            if (synced) await refreshStoresAfterPull();
          } catch {
            // fire-and-forget
          }
        }
      );
    }
    wasOnline = nowOnline;
  });
}

// ── Sync progress (set by sync service) ─────────────────────────

export const isSyncing = writable(false);

// A sync still running after a few seconds may be waiting on a network that
// only looks connected (a VPN with no upstream): check connectivity then, so
// "offline" shows within seconds instead of after the request timeout.
if (browser && connectivityStore) recheckWhenSyncIsSlow(isSyncing, connectivityStore);
// Determinate progress for the notes phase of a pull (paginated delta sync):
// {done, total} as pages land, or null when no pull is counting. Set by
// notes-sync.service's pullNotes, cleared in runPullFromServer's finally. Read
// by SyncStatusFooter and the first-load placeholder to show "Syncing notes…
// 320/2000". A determinate counter is the key "is it frozen?" answer on a cold
// sync of a few-thousand-note account on native.
export const syncProgress = writable<{ done: number; total: number } | null>(null);
export const syncError = writable(false);
export const sessionExpired = writable(false);
/**
 * The session ended because the account was deleted from another device: the
 * refresh endpoint said so (`account_deleted`). A flavour of `sessionExpired`,
 * which is set with it, so everything that pauses for an expired session does
 * the same here; the banner, its dialog and the footer read this to say what
 * happened and to offer a sign-out instead of a password.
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
// True in local-only / no-account mode. Set by the auth store (one-way, like
// sessionExpired) to avoid an auth.store <-> sync-status.store import cycle.
// Takes precedence over every other status: there is no server session here.
export const localOnly = writable(false);
export const lastSyncedAt = writable<string | null>(null);
export const pendingCount = writable(0);
// Records permanently rejected by the server (sync_status: 'sync_error').
// Tracked separately from pendingCount because these will NOT retry on the next
// periodic sync - they wait for the user to edit the record (which re-marks it
// 'pending'). Currently only notes produce this state.
export const errorCount = writable(0);
// Per-note rejection reason, keyed by note id. Drives the per-note badge in the
// list without threading sync_status through the (decrypted) note index: it is
// rebuilt from IndexedDB on every refreshPendingCount(), which already runs
// after each push/pull.
export const syncErrorMap = writable<Map<string, SyncErrorCode>>(new Map());

// ── Count pending / errored items across all stores ──────────────

/** Content equality for the per-note error map (sizes first, then entries). */
function sameErrorCodes(
  a: Map<string, SyncErrorCode>,
  b: Map<string, SyncErrorCode>
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, code] of a) {
    if (b.get(id) !== code) return false;
  }
  return true;
}

export async function refreshPendingCount(): Promise<number> {
  try {
    // Notes read the metadata projection (id + sync_status live on the meta
    // row) - this runs after EVERY push/pull, so it must not deserialize
    // content blobs (DB v14 split). Folders/tags have no such split.
    const allItems: Array<
      Array<{ id: string; sync_status?: string; sync_error_code?: SyncErrorCode }>
    > = await Promise.all([noteStore.getAllMeta(), folderStore.getAll(), tagStore.getAll()]);
    let pending = 0;
    const errors = new Map<string, SyncErrorCode>();
    for (const items of allItems) {
      for (const i of items) {
        if (i.sync_status === 'pending') pending++;
        else if (i.sync_status === 'sync_error') errors.set(i.id, i.sync_error_code ?? 'rejected');
      }
    }
    pendingCount.set(pending);
    errorCount.set(errors.size);
    // syncErrorMap is read by a $derived in every visible NoteListItem. A
    // writable re-emits on every object set (new ref !== old), so publishing it
    // unconditionally would recompute every row's badge on each sync even when
    // nothing changed - wasted work, and it widens the window for Svelte's
    // benign `derived_inert` warning on a row that is mid-teardown. Publish only
    // when the error set actually changed.
    if (!sameErrorCodes(get(syncErrorMap), errors)) syncErrorMap.set(errors);
    return pending;
  } catch {
    return 0;
  }
}

// ── Derived unified status ───────────────────────────────────────

export const syncStatus = derived(
  [
    isOnline,
    isSyncing,
    syncError,
    sessionExpired,
    pendingCount,
    errorCount,
    lastSyncedAt,
    localOnly,
    appUpdateStore
  ],
  ([
    $isOnline,
    $isSyncing,
    $syncError,
    $sessionExpired,
    $pendingCount,
    $errorCount,
    $lastSyncedAt,
    $localOnly,
    $appUpdate
  ]): SyncStatusState => {
    let status: SyncStatusType;

    if ($localOnly) {
      // No account, no server: sync never runs, so this overrides everything.
      status = 'local_only';
    } else if ($appUpdate.paused) {
      status = 'update_required';
    } else if ($sessionExpired) {
      status = 'session_expired';
    } else if (!$isOnline) {
      status = 'offline';
    } else if ($isSyncing) {
      status = 'syncing';
    } else if ($errorCount > 0) {
      // Permanent rejections need user action (shrink/fix the record), so they
      // outrank a transient sync error and the pending count.
      status = 'sync_error';
    } else if ($syncError) {
      status = 'error';
    } else if ($pendingCount > 0) {
      status = 'pending';
    } else if ($lastSyncedAt === null) {
      status = 'needs_sync';
    } else {
      status = 'synced';
    }

    return {
      status,
      pendingCount: $pendingCount,
      errorCount: $errorCount,
      lastSyncedAt: $lastSyncedAt
    };
  }
);

// Shows the "syncing your notes" placeholder in the empty main area during the
// FIRST load (IndexedDB empty after a fresh login), so users don't think their
// notes were lost. A plain writable, NOT a derived on `isSyncing && lastSyncedAt
// === null`: that derived flipped false the instant the pull wrote `lastSyncedAt`
// - i.e. BEFORE refreshStoresAfterPull repopulated the in-memory stores - so the
// list flashed the empty "no notes" state for a beat between "pull done" and
// "notes rendered". Lifecycle (notes-sync.service): runPullFromServer sets it
// true at the start of a first-ever pull and clears it if that pull fails;
// refreshStoresAfterPull clears it once the stores actually hold the pulled
// data. A local -> account login sets it true up-front (notes-auth.service) to
// also cover the pre-pull window.
export const isInitialSync = writable(false);
