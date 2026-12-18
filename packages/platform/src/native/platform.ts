/**
 * Capacitor implementation of the `@reborn/platform` interfaces, shared by the
 * re/notes and re/task shells (promoted from re/notes when re/task became the
 * second native app).
 *
 * Each plugin is loaded with a dynamic `import()` inside the capability that
 * needs it, so nothing Capacitor-specific runs until the app's selector picks
 * this implementation - and on the web build the selector folds
 * `__REBORN_NATIVE__` to false, leaves `createCapacitorPlatform` unreferenced
 * and the bundler drops this module, plugins included.
 *
 * The plugin imports are not on the hot startup path (listeners are wired
 * lazily, after boot), which is why dynamic imports are safe here - unlike the
 * secure-storage bridge (see `./secure-storage.ts`, boot-wedge lesson).
 */
import type {
  BackButtonOutcome,
  NetworkState,
  Platform,
  PlatformBackButton,
  PlatformDeepLinks,
  PlatformLifecycle,
  PlatformNetwork
} from '../types';

/**
 * Device connectivity in the shell. `@capacitor/network` gives the system's
 * view: "not connected" is trusted at once (airplane mode). "Connected" is not
 * proof: a VPN whose tunnel has no upstream (Proton with airplane mode on, kill
 * switch) keeps the system connected while nothing gets through, and sync
 * waited on requests that never came back (2026-12-01).
 *
 * With a `probe` (an HTTP check of the remote API: the app passes
 * `getConnectivity` from `@reborn/api-client`, as the desktop shell does), a
 * connected system follows the probe; every system change, `refresh()` and
 * failed request re-checks it. The probe goes to the remote API, never to the
 * shell's own origin, whose local assets answer regardless of upstream.
 * Without a probe: the system state alone.
 */
class NativeNetwork implements PlatformNetwork {
  /** The system's view; null until the plugin answered. */
  private connected: boolean | null = null;
  private state: NetworkState = { status: 'unknown', lastProbeAt: null };
  private listeners = new Set<(state: NetworkState) => void>();
  private removeListener: (() => void) | null = null;
  private readonly removeProbeListener: (() => void) | null;

  constructor(private readonly probe: PlatformNetwork | null = null) {
    this.removeProbeListener = probe ? probe.subscribe(() => this.publish()) : null;
    void this.init();
  }

  private async init(): Promise<void> {
    try {
      const { Network } = await import('@capacitor/network');
      const status = await Network.getStatus();
      this.setConnected(status.connected);
      const handle = await Network.addListener('networkStatusChange', (s) =>
        this.setConnected(s.connected)
      );
      this.removeListener = () => void handle.remove();
    } catch {
      // Plugin load failed: stay 'unknown', which isOnline treats as online
      // (optimistic) - the same seed the web probe uses before its first round-trip.
    }
  }

  /** A system state came in: connected means "check that it really is". */
  private setConnected(connected: boolean): void {
    this.connected = connected;
    if (connected) void this.probe?.refresh();
    this.publish();
  }

  private publish(): void {
    let status: NetworkState['status'];
    let lastProbeAt: number | null;
    if (this.connected === false || !this.probe) {
      status = this.connected === null ? 'unknown' : this.connected ? 'online' : 'offline';
      lastProbeAt = this.connected === null ? null : Date.now();
    } else {
      ({ status, lastProbeAt } = this.probe.getState());
    }
    const changed = status !== this.state.status;
    this.state = { status, lastProbeAt };
    if (changed) for (const listener of [...this.listeners]) listener(this.state);
  }

  subscribe(listener: (state: NetworkState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): NetworkState {
    return this.state;
  }

  async refresh(): Promise<boolean> {
    try {
      const { Network } = await import('@capacitor/network');
      this.connected = (await Network.getStatus()).connected;
    } catch {
      // Keep the last known system state.
    }
    if (this.connected === false || !this.probe) {
      this.publish();
      return this.state.status !== 'offline';
    }
    const ok = await this.probe.refresh();
    this.publish();
    return ok;
  }

  markFailure(): void {
    // A failed request while the system says "connected": check the API.
    if (this.connected !== false) this.probe?.markFailure();
  }

  destroy(): void {
    this.removeListener?.();
    this.removeListener = null;
    this.removeProbeListener?.();
    this.listeners.clear();
  }
}

/** App foreground/background via `@capacitor/app` `appStateChange`. */
function createNativeLifecycle(): PlatformLifecycle {
  const resume = new Set<() => void>();
  const pause = new Set<() => void>();
  const leaving = new Set<() => void>();
  let wired = false;

  // Snapshot so a handler that unsubscribes mid-iteration is safe.
  const fire = (handlers: Set<() => void>) => {
    for (const handler of [...handlers]) handler();
  };

  const ensureWired = async () => {
    if (wired) return;
    wired = true;
    try {
      const { App } = await import('@capacitor/app');
      // `appStateChange` is not the same moment on the two systems. iOS sends
      // `false` on willResignActive, while the app is still on screen. Android
      // sends it from onStop, once the activity is hidden; its earlier signal
      // is the `pause` event (onPause), which iOS sends only from
      // didEnterBackground. Together the two give "about to leave, can still
      // paint" on both: whichever comes first, the other is a repeat.
      await App.addListener('appStateChange', ({ isActive }) => {
        if (!isActive) fire(leaving);
        fire(isActive ? resume : pause);
      });
      await App.addListener('pause', () => fire(leaving));
    } catch {
      wired = false; // let a later subscriber retry if the plugin failed to load
    }
  };

  return {
    onResume(handler) {
      void ensureWired();
      resume.add(handler);
      return () => resume.delete(handler);
    },
    onPause(handler) {
      void ensureWired();
      pause.add(handler);
      return () => pause.delete(handler);
    },
    onLeaving(handler) {
      void ensureWired();
      leaving.add(handler);
      return () => leaving.delete(handler);
    }
  };
}

/**
 * Overlay surfaces that BACK should close before it means anything else.
 * bits-ui stamps `data-state` on the content node of every layer it renders,
 * so the open ones are addressable without each component opting in.
 */
const OPEN_OVERLAY_SELECTOR = ['dialog', 'alertdialog', 'menu', 'listbox']
  .map((role) => `[role="${role}"][data-state="open"]`)
  .join(',');

/**
 * Close the front-most open overlay, Android's meaning of BACK when a modal is
 * up. Without it the gesture falls straight through to history/exitApp: the
 * first-run "What's new" dialog stays on screen while the app navigates
 * underneath it - or the app simply quits.
 *
 * Every overlay we render comes from bits-ui, which closes on a document-level
 * Escape keydown, so one synthetic Escape reaches all of them without each
 * dialog registering a handler. Reports success only when a layer actually
 * went away - a deliberately non-dismissible surface (blocking gate, dialog
 * mid-delete) keeps its `data-state="open"` and BACK falls through to its
 * normal meaning instead of turning into a dead key. Counting layers rather
 * than testing for any-open keeps stacked overlays (a select inside a dialog)
 * closing one at a time.
 */
async function dismissTopOverlay(): Promise<boolean> {
  if (typeof document === 'undefined') return false;
  const before = document.querySelectorAll(OPEN_OVERLAY_SELECTOR).length;
  if (before === 0) return false;

  const target =
    document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
  );

  // Svelte applies the close on a microtask and bits-ui flips data-state as the
  // exit animation starts, so the re-read has to wait a frame - a synchronous
  // one would always still see the old state.
  await new Promise((resolve) => requestAnimationFrame(resolve));
  return document.querySelectorAll(OPEN_OVERLAY_SELECTOR).length < before;
}

/**
 * Android hardware back via `@capacitor/app` `backButton`. Order: close the
 * front-most overlay, else ask the app's handler, else walk the history.
 */
function createNativeBackButton(): PlatformBackButton {
  let handler: (() => BackButtonOutcome) | null = null;
  let wired = false;

  const ensureWired = async () => {
    if (wired) return;
    wired = true;
    try {
      const { App } = await import('@capacitor/app');
      await App.addListener('backButton', async ({ canGoBack }) => {
        // A modal is up: BACK closes it and means nothing else - the app's
        // handler must not navigate underneath a dialog still on screen.
        if (await dismissTopOverlay()) return;
        const outcome = handler ? handler() : 'default';
        if (outcome === 'handled') return;
        // At a mobile-history "guard" root (an app marks it with
        // `history.state._rn === 'guard'` - re/notes' +page.svelte trampoline)
        // or with no webview history, exit. Otherwise walk back, which drives
        // the app's existing popstate navigation.
        const atRoot =
          typeof window !== 'undefined' &&
          (window.history.state as { _rn?: string } | null)?._rn === 'guard';
        if (outcome === 'exit' || atRoot || !canGoBack) {
          void App.exitApp();
        } else {
          window.history.back();
        }
      });
    } catch {
      wired = false;
    }
  };

  void ensureWired();

  return {
    setHandler(next) {
      handler = next;
      void ensureWired();
    }
  };
}

/**
 * Inbound App Links via `@capacitor/app` `appUrlOpen` (warm opens) plus the
 * cold-start launch URL (`getLaunchUrl`). The full URL - fragment included - is
 * handed to subscribers; the consumer maps it to an in-app route.
 */
function createNativeDeepLinks(): PlatformDeepLinks {
  const handlers = new Set<(url: string) => void>();
  // One wiring for all subscribers. It settles after the launch URL, if any,
  // went to the handlers: launchLinkDelivered() hands that moment out.
  let wiring: Promise<void> | null = null;
  // Cold-start de-dupe: getLaunchUrl() and an appUrlOpen event can both report
  // the same launch URL within a few ms. Drop an identical URL seen inside a
  // short window; a genuine later re-open of the same link still goes through.
  let last = { url: '', at: 0 };

  const emit = (url: string) => {
    const now = Date.now();
    if (url === last.url && now - last.at < 1500) {
      last = { url, at: now };
      return;
    }
    last = { url, at: now };
    for (const handler of [...handlers]) handler(url);
  };

  const ensureWired = (): Promise<void> => {
    wiring ??= (async () => {
      try {
        const { App } = await import('@capacitor/app');
        await App.addListener('appUrlOpen', (event) => emit(event.url));
        const launch = await App.getLaunchUrl();
        if (launch?.url) emit(launch.url);
      } catch {
        wiring = null; // let a later subscriber retry if the plugin failed to load
      }
    })();
    return wiring;
  };

  return {
    onOpen(handler) {
      void ensureWired();
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    launchLinkDelivered: () => ensureWired()
  };
}

/** Assemble the Capacitor platform. Network is device-based, so no options needed. */
/** Options of {@link createCapacitorPlatform}. */
export interface CapacitorPlatformOptions {
  /**
   * HTTP check of the remote API (the app's `getConnectivity` bound to the
   * API's `/health`). Without it connectivity is the system's view alone, which
   * a VPN with no upstream reports as online.
   */
  probe?: PlatformNetwork;
}

export function createCapacitorPlatform(options: CapacitorPlatformOptions = {}): Platform {
  const network = new NativeNetwork(options.probe ?? null);
  const lifecycle = createNativeLifecycle();
  // Back in the foreground: the network may have changed while away.
  if (options.probe) lifecycle.onResume(() => void network.refresh());
  return {
    isNative: true,
    network,
    lifecycle,
    backButton: createNativeBackButton(),
    deepLinks: createNativeDeepLinks()
  };
}
