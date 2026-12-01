import type { PlatformNetwork } from './types';

/**
 * How long (ms) a sync may run before connectivity is checked again. A normal
 * sync finishes well within it; a sync still running after it may be waiting
 * on a network that only looks connected.
 */
export const SLOW_SYNC_RECHECK_MS = 4000;

/** A Svelte-style readable of "a sync is running". */
export interface SyncingSource {
  subscribe(listener: (syncing: boolean) => void): () => void;
}

/**
 * Check connectivity again when a sync is still running after `afterMs`.
 *
 * A VPN whose tunnel has no upstream (Proton with airplane mode on) leaves the
 * device connected, so a sync starts and its requests get no answer. Without
 * this the offline state came only after the request timeout (15 s) plus a
 * probe, or never in the native shells (2026-12-01). With it: the probe
 * (3 s) runs a few seconds into the sync, and "offline" (which outranks
 * "syncing" in both apps' status) shows within about 7 s. When the network is
 * fine the probe answers and nothing changes.
 *
 * Returns the unsubscribe.
 */
export function recheckWhenSyncIsSlow(
  syncing: SyncingSource,
  network: Pick<PlatformNetwork, 'refresh'>,
  afterMs: number = SLOW_SYNC_RECHECK_MS
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const unsubscribe = syncing.subscribe((running) => {
    if (!running) {
      stop();
      return;
    }
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void network.refresh();
    }, afterMs);
  });
  return () => {
    stop();
    unsubscribe();
  };
}
