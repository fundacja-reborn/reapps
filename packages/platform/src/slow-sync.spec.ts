import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recheckWhenSyncIsSlow, SLOW_SYNC_RECHECK_MS } from './slow-sync';

function syncingStore() {
  let value = false;
  const listeners = new Set<(v: boolean) => void>();
  return {
    subscribe(listener: (v: boolean) => void) {
      listeners.add(listener);
      listener(value);
      return () => listeners.delete(listener);
    },
    set(next: boolean) {
      value = next;
      for (const l of listeners) l(value);
    }
  };
}

describe('recheckWhenSyncIsSlow', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('checks connectivity when a sync is still running after the delay', () => {
    const syncing = syncingStore();
    const network = { refresh: vi.fn(async () => true) };
    recheckWhenSyncIsSlow(syncing, network);
    syncing.set(true);
    vi.advanceTimersByTime(SLOW_SYNC_RECHECK_MS - 1);
    expect(network.refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(network.refresh).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a sync that finishes in time', () => {
    const syncing = syncingStore();
    const network = { refresh: vi.fn(async () => true) };
    recheckWhenSyncIsSlow(syncing, network);
    syncing.set(true);
    vi.advanceTimersByTime(1000);
    syncing.set(false);
    vi.advanceTimersByTime(SLOW_SYNC_RECHECK_MS * 2);
    expect(network.refresh).not.toHaveBeenCalled();
  });

  it('checks once per sync, even when "running" is reported again', () => {
    const syncing = syncingStore();
    const network = { refresh: vi.fn(async () => true) };
    recheckWhenSyncIsSlow(syncing, network);
    syncing.set(true);
    vi.advanceTimersByTime(2000);
    syncing.set(true);
    vi.advanceTimersByTime(SLOW_SYNC_RECHECK_MS);
    expect(network.refresh).toHaveBeenCalledTimes(1);
  });

  it('stops after unsubscribe', () => {
    const syncing = syncingStore();
    const network = { refresh: vi.fn(async () => true) };
    const stop = recheckWhenSyncIsSlow(syncing, network);
    syncing.set(true);
    stop();
    vi.advanceTimersByTime(SLOW_SYNC_RECHECK_MS * 2);
    expect(network.refresh).not.toHaveBeenCalled();
  });
});
