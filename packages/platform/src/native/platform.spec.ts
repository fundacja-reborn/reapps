import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkState } from '../types';

type Listener = (payload: unknown) => void | Promise<void>;
const appListeners = new Map<string, Listener>();
let networkListener: Listener | null = null;
let launchUrl: string | null = null;
const exitApp = vi.fn();

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async (event: string, listener: Listener) => {
      appListeners.set(event, listener);
      return { remove: async () => appListeners.delete(event) };
    },
    getLaunchUrl: async () => (launchUrl ? { url: launchUrl } : undefined),
    exitApp: () => exitApp()
  }
}));

vi.mock('@capacitor/network', () => ({
  Network: {
    getStatus: async () => ({ connected: true }),
    addListener: async (_event: string, listener: Listener) => {
      networkListener = listener;
      return { remove: async () => (networkListener = null) };
    }
  }
}));

import { createCapacitorPlatform } from './platform';

/** Wait until the lazily wired plugin listener for `event` is registered. */
const wired = (event: string) => vi.waitFor(() => expect(appListeners.has(event)).toBe(true));

/**
 * A platform whose back button (wired at construction) is already listening.
 * Vitest can hand a CONCURRENT dynamic import of a mocked module the real
 * package, so each test lets one wiring finish before starting the next.
 */
async function createPlatform() {
  const platform = createCapacitorPlatform();
  await wired('backButton');
  return platform;
}

describe('createCapacitorPlatform', () => {
  beforeEach(() => {
    appListeners.clear();
    networkListener = null;
    launchUrl = null;
  });

  it('reports device connectivity and its changes', async () => {
    const platform = createCapacitorPlatform();
    const seen: string[] = [];
    platform.network.subscribe((state) => seen.push(state.status));
    await vi.waitFor(() => expect(networkListener).not.toBeNull());
    networkListener?.({ connected: false });
    expect(seen).toEqual(['unknown', 'online', 'offline']);
    expect(platform.network.getState().status).toBe('offline');
    platform.network.destroy();
  });

  describe('with a probe of the remote API', () => {
    /** A probe whose result the test sets; refresh() / markFailure() are counted. */
    function fakeProbe(initial: NetworkState['status'] = 'unknown') {
      let state: NetworkState = { status: initial, lastProbeAt: null };
      const listeners = new Set<(s: NetworkState) => void>();
      const probe = {
        subscribe(listener: (s: NetworkState) => void) {
          listeners.add(listener);
          listener(state);
          return () => listeners.delete(listener);
        },
        getState: () => state,
        refresh: vi.fn(async () => state.status !== 'offline'),
        markFailure: vi.fn(),
        destroy: vi.fn(),
        set(status: NetworkState['status']) {
          state = { status, lastProbeAt: Date.now() };
          for (const l of listeners) l(state);
        }
      };
      return probe;
    }

    it('follows the probe while the system says connected (a VPN with no upstream)', async () => {
      const probe = fakeProbe();
      const platform = createCapacitorPlatform({ probe });
      await vi.waitFor(() => expect(networkListener).not.toBeNull());
      // The system answered "connected": the probe is asked to check.
      expect(probe.refresh).toHaveBeenCalled();
      probe.set('online');
      expect(platform.network.getState().status).toBe('online');
      probe.set('offline');
      expect(platform.network.getState().status).toBe('offline');
      platform.network.destroy();
    });

    it('is offline when the system says so, whatever the probe', async () => {
      const probe = fakeProbe('online');
      const platform = createCapacitorPlatform({ probe });
      await vi.waitFor(() => expect(networkListener).not.toBeNull());
      networkListener?.({ connected: false });
      expect(platform.network.getState().status).toBe('offline');
      probe.set('online');
      expect(platform.network.getState().status).toBe('offline');
      platform.network.markFailure();
      expect(probe.markFailure).not.toHaveBeenCalled();
      platform.network.destroy();
    });

    it('re-checks the API on a system change, a failed request and a resume', async () => {
      const probe = fakeProbe('online');
      const platform = createCapacitorPlatform({ probe });
      await vi.waitFor(() => expect(networkListener).not.toBeNull());
      probe.refresh.mockClear();
      networkListener?.({ connected: true });
      expect(probe.refresh).toHaveBeenCalledTimes(1);
      platform.network.markFailure();
      expect(probe.markFailure).toHaveBeenCalledTimes(1);
      await wired('appStateChange');
      appListeners.get('appStateChange')?.({ isActive: true });
      await vi.waitFor(() => expect(probe.refresh).toHaveBeenCalledTimes(2));
      platform.network.destroy();
    });
  });

  it('maps appStateChange to resume and pause', async () => {
    const platform = await createPlatform();
    const events: string[] = [];
    platform.lifecycle.onResume(() => events.push('resume'));
    const offPause = platform.lifecycle.onPause(() => events.push('pause'));
    await wired('appStateChange');
    appListeners.get('appStateChange')?.({ isActive: false });
    appListeners.get('appStateChange')?.({ isActive: true });
    offPause();
    appListeners.get('appStateChange')?.({ isActive: false });
    expect(events).toEqual(['pause', 'resume']);
  });

  it('reports leaving on the earliest signal of each system', async () => {
    const platform = await createPlatform();
    const events: string[] = [];
    platform.lifecycle.onPause(() => events.push('pause'));
    const offLeaving = platform.lifecycle.onLeaving(() => events.push('leaving'));
    await wired('pause');
    // Android: onPause comes while the app is still on screen, the stop later.
    appListeners.get('pause')?.(undefined);
    expect(events).toEqual(['leaving']);
    // iOS sends this one first (willResignActive); on Android it is the stop.
    // Either way leaving is told before the pause handlers run.
    appListeners.get('appStateChange')?.({ isActive: false });
    expect(events).toEqual(['leaving', 'leaving', 'pause']);
    // Coming back is no departure.
    appListeners.get('appStateChange')?.({ isActive: true });
    expect(events).toHaveLength(3);
    offLeaving();
    appListeners.get('pause')?.(undefined);
    expect(events).toHaveLength(3);
  });

  describe('back button', () => {
    const historyBack = vi.fn();
    /** Open overlay layers the stubbed document reports, before and after BACK. */
    let openLayers: number[] = [];

    beforeEach(() => {
      exitApp.mockClear();
      historyBack.mockClear();
      openLayers = [];
      vi.stubGlobal('window', { history: { state: null, back: historyBack } });
      vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0));
      vi.stubGlobal('KeyboardEvent', class {
        constructor(readonly type: string) {}
      });
      vi.stubGlobal('HTMLElement', class {});
      vi.stubGlobal('document', {
        activeElement: null,
        body: { dispatchEvent: () => true },
        querySelectorAll: () => ({ length: openLayers.shift() ?? 0 })
      });
      return () => vi.unstubAllGlobals();
    });

    const press = (canGoBack: boolean) => appListeners.get('backButton')?.({ canGoBack });

    it('closes an open overlay without asking the app or navigating', async () => {
      const platform = await createPlatform();
      const handler = vi.fn(() => 'exit' as const);
      platform.backButton.setHandler(handler);
      openLayers = [1, 0];
      await press(true);
      expect(handler).not.toHaveBeenCalled();
      expect(exitApp).not.toHaveBeenCalled();
      expect(historyBack).not.toHaveBeenCalled();
    });

    it('does nothing more when the app handled the press', async () => {
      const platform = await createPlatform();
      platform.backButton.setHandler(() => 'handled');
      await press(true);
      expect(exitApp).not.toHaveBeenCalled();
      expect(historyBack).not.toHaveBeenCalled();
    });

    it('exits on request even with webview history left', async () => {
      const platform = await createPlatform();
      platform.backButton.setHandler(() => 'exit');
      await press(true);
      expect(exitApp).toHaveBeenCalledOnce();
      expect(historyBack).not.toHaveBeenCalled();
    });

    it('walks the history by default and exits when none is left', async () => {
      const platform = await createPlatform();
      platform.backButton.setHandler(() => 'default');
      await press(true);
      expect(historyBack).toHaveBeenCalledOnce();
      platform.backButton.setHandler(null);
      await press(false);
      expect(exitApp).toHaveBeenCalledOnce();
    });
  });

  it('delivers the cold-start launch URL once, then warm opens', async () => {
    launchUrl = 'https://reapps.eu/task/s/abc#k=1';
    const platform = await createPlatform();
    const urls: string[] = [];
    platform.deepLinks.onOpen((url) => urls.push(url));
    await vi.waitFor(() => expect(urls).toHaveLength(1));
    // The same launch URL reported again right away is the cold-start echo.
    appListeners.get('appUrlOpen')?.({ url: launchUrl });
    appListeners.get('appUrlOpen')?.({ url: 'https://reapps.eu/task/s/def#k=2' });
    expect(urls).toEqual(['https://reapps.eu/task/s/abc#k=1', 'https://reapps.eu/task/s/def#k=2']);
  });

  it('reports the launch link as delivered only after the handlers got it', async () => {
    launchUrl = 'https://reapps.eu/task/s/abc#k=1';
    const platform = await createPlatform();
    const order: string[] = [];
    platform.deepLinks.onOpen(() => order.push('link'));
    await platform.deepLinks.launchLinkDelivered().then(() => order.push('delivered'));
    expect(order).toEqual(['link', 'delivered']);
  });

  it('reports the launch link as delivered when no link started the app', async () => {
    const platform = await createPlatform();
    const urls: string[] = [];
    platform.deepLinks.onOpen((url) => urls.push(url));
    await expect(platform.deepLinks.launchLinkDelivered()).resolves.toBeUndefined();
    expect(urls).toEqual([]);
    // The listener of warm opens is in place by then.
    expect(appListeners.has('appUrlOpen')).toBe(true);
  });

  it('asks the system for the launch link once, however many ask', async () => {
    launchUrl = 'https://reapps.eu/task/s/abc#k=1';
    const platform = await createPlatform();
    const urls: string[] = [];
    platform.deepLinks.onOpen((url) => urls.push(url));
    await Promise.all([
      platform.deepLinks.launchLinkDelivered(),
      platform.deepLinks.launchLinkDelivered()
    ]);
    platform.deepLinks.onOpen(() => undefined);
    await platform.deepLinks.launchLinkDelivered();
    expect(urls).toEqual(['https://reapps.eu/task/s/abc#k=1']);
  });
});
