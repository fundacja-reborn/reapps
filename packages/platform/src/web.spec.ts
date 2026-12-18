import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createWebPlatform } from './web';
import type { NetworkState, PlatformNetwork } from './types';

const noop = () => {
  /* intentionally empty */
};

function fakeNetwork(): PlatformNetwork {
  const state: NetworkState = { status: 'online', lastProbeAt: null };
  return {
    subscribe: (l) => {
      l(state);
      return noop;
    },
    getState: () => state,
    refresh: async () => true,
    markFailure: noop,
    destroy: noop
  };
}

// Minimal `document` stub so the web lifecycle can attach a visibilitychange
// listener under the node test environment (no jsdom dependency needed).
type Handler = () => void;
function installDocumentStub() {
  const listeners: Record<string, Handler[]> = {};
  const doc = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (type: string, cb: Handler) => {
      (listeners[type] ??= []).push(cb);
    },
    removeEventListener: noop
  };
  (globalThis as { document?: unknown }).document = doc;
  return {
    fire(type: string) {
      for (const cb of listeners[type] ?? []) cb();
    },
    setVisibility(v: DocumentVisibilityState) {
      doc.visibilityState = v;
    }
  };
}

describe('createWebPlatform', () => {
  let dom: ReturnType<typeof installDocumentStub>;

  beforeEach(() => {
    dom = installDocumentStub();
  });

  afterEach(() => {
    delete (globalThis as { document?: unknown }).document;
  });

  it('is not native and passes through the injected network store', () => {
    const network = fakeNetwork();
    const platform = createWebPlatform({ network });
    expect(platform.isNative).toBe(false);
    expect(platform.network).toBe(network);
  });

  it('fires onResume when the page becomes visible and onPause when hidden', () => {
    const platform = createWebPlatform({ network: fakeNetwork() });
    const onResume = vi.fn();
    const onPause = vi.fn();
    platform.lifecycle.onResume(onResume);
    platform.lifecycle.onPause(onPause);

    dom.setVisibility('hidden');
    dom.fire('visibilitychange');
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onResume).not.toHaveBeenCalled();

    dom.setVisibility('visible');
    dom.fire('visibilitychange');
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('stops calling a handler after its unsubscribe', () => {
    const platform = createWebPlatform({ network: fakeNetwork() });
    const onPause = vi.fn();
    const off = platform.lifecycle.onPause(onPause);

    dom.setVisibility('hidden');
    dom.fire('visibilitychange');
    expect(onPause).toHaveBeenCalledTimes(1);

    off();
    dom.fire('visibilitychange');
    expect(onPause).toHaveBeenCalledTimes(1);
  });

  it('never reports leaving: that moment exists in the mobile shells only', () => {
    const platform = createWebPlatform({ network: fakeNetwork() });
    const onLeaving = vi.fn();
    const off = platform.lifecycle.onLeaving(onLeaving);

    dom.setVisibility('hidden');
    dom.fire('visibilitychange');
    expect(onLeaving).not.toHaveBeenCalled();
    expect(() => off()).not.toThrow();
  });

  it('web back button is a no-op (does not throw)', () => {
    const platform = createWebPlatform({ network: fakeNetwork() });
    expect(() => platform.backButton.setHandler(() => 'handled')).not.toThrow();
    expect(() => platform.backButton.setHandler(null)).not.toThrow();
  });

  it('web deep links never fire and return a callable unsubscribe', () => {
    const platform = createWebPlatform({ network: fakeNetwork() });
    const onOpen = vi.fn();
    const off = platform.deepLinks.onOpen(onOpen);
    expect(onOpen).not.toHaveBeenCalled();
    expect(() => off()).not.toThrow();
  });

  it('has no launch link to wait for', async () => {
    const platform = createWebPlatform({ network: fakeNetwork() });
    await expect(platform.deepLinks.launchLinkDelivered()).resolves.toBeUndefined();
  });
});
