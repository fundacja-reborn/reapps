/**
 * Open a share link that arrived from outside the app (App Link / Universal
 * Link) as a client navigation that cannot be lost.
 *
 * A client router keeps one navigation at a time: a newer one aborts the one
 * that is still loading its route. A share link arrives exactly when the app
 * navigates on its own: on a cold start the auth guard redirects to the login
 * or lock screen as soon as the boot ends, and on a return from the background
 * the App Lock re-locks and shows its screen. Whichever navigation was issued
 * last won, so the link was lost and the user saw the lock screen, then their
 * own data instead of the share (2026-12-18).
 *
 * Two things keep the link:
 *
 * - `opening` is true while a link is on its way. The app's redirects to the
 *   login and lock screens read it and wait. They still lock; only the
 *   navigation waits. The share view is public and needs no unlock, and once
 *   the link has landed nothing is left to redirect.
 * - a navigation that did not land is issued again after a short pause, a few
 *   times at most. That covers the navigations that do not know about
 *   `opening` (a view syncing its own route) and a screen that cancels the
 *   navigation to save unsaved edits first.
 *
 * A third one is for the cold start alone. A phone app that a link started
 * learns about the link only after it has asked the system, and the lock
 * screen is faster: in re/task the start route redirects to it before the
 * root layout mounts, and the screen calls the system unlock prompt as it
 * mounts. The share view then opened under that prompt (2026-12-18, Pixel).
 * With `awaitsLaunchLink`, `opening` is true from the first moment until the
 * app has the system's answer (`launchLinkFrom`), and the lock screen calls
 * its prompt only once no link is on its way (`idle`).
 *
 * Framework-free: the app passes its own `goto`. `opening` follows the Svelte
 * store contract, so a component reads it as `$opening`.
 *
 * Zero-Knowledge: the route carries the share key in its fragment. Nothing here
 * logs it or keeps it after the call.
 */

/** Options of {@link createShareLinkOpener}. */
export interface ShareLinkOpenerOptions {
  /** The app's client navigation (`goto`). Its result is ignored and it may reject. */
  navigate: (route: string) => Promise<unknown>;
  /** The path on screen right now (`window.location.pathname`). */
  currentPathname: () => string;
  /** How many times one link is navigated to before it is given up. Default 3. */
  attempts?: number;
  /**
   * Pause before the next attempt, in ms. Default 250: long enough for the
   * navigation that replaced the link to end, and for a screen that cancelled
   * it to save its edits.
   */
  retryDelayMs?: number;
  /**
   * Longest wait for one navigation, in ms. Default 5000. A navigation that
   * takes longer stops holding the redirects back; it is not issued again.
   */
  timeoutMs?: number;
  /**
   * True in an app that a link can start (the phone apps). `opening` is then
   * true from the creation on, because the app cannot know yet whether a link
   * started it, until the check given to `launchLinkFrom()` settles.
   */
  awaitsLaunchLink?: boolean;
  /**
   * Longest wait for the check given to `launchLinkFrom()`, in ms, counted
   * from that call. Default 1500. The check crosses the native bridge, and a
   * call that never answers must not keep the lock screen away.
   */
  launchCheckTimeoutMs?: number;
  /**
   * Longest launch hold in all, in ms, counted from the creation. Default
   * 10000. It ends the hold of an app that never called `launchLinkFrom()`.
   */
  launchHoldMaxMs?: number;
}

/** A readable flag in the Svelte store contract. */
export interface ShareLinkOpeningFlag {
  subscribe(run: (opening: boolean) => void): () => void;
}

export interface ShareLinkOpener {
  /**
   * Navigate to the in-app route of a share link (`shareDeepLinkToRoute`).
   * Resolves when the share view is on screen or the link was given up. Never
   * rejects.
   */
  open(route: string): Promise<void>;
  /**
   * True while a share link is on its way to the screen, and during the launch
   * hold of `awaitsLaunchLink`.
   */
  opening: ShareLinkOpeningFlag;
  /**
   * Hand over the app's check of the link that started it: a promise that
   * settles once that link, if there was one, has been passed to `open()`.
   * Ends the launch hold when it settles either way, or after
   * `launchCheckTimeoutMs`. Does nothing without the hold or after it.
   */
  launchLinkFrom(checked: Promise<unknown>): void;
  /**
   * Resolves once no link is on its way and the launch hold is over; right
   * away when that is so already. Never rejects.
   */
  idle(): Promise<void>;
}

const DEFAULT_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 250;
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_LAUNCH_CHECK_TIMEOUT_MS = 1500;
const DEFAULT_LAUNCH_HOLD_MAX_MS = 10_000;

/**
 * Drops trailing slashes. A loop on purpose: a pattern like `/+$` retries from
 * every slash of a long run that does not reach the end, so its time grows
 * with the square of the input (CodeQL js/polynomial-redos).
 */
function trimTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 47) end -= 1;
  return path.slice(0, end);
}

/** True when `pathname` shows `route` (any base prefix, query and fragment aside). */
function isOnRoute(pathname: string, route: string): boolean {
  const target = trimTrailingSlashes(route.split(/[?#]/)[0]);
  const current = trimTrailingSlashes(pathname);
  return current === target || current.endsWith(target);
}

export function createShareLinkOpener(options: ShareLinkOpenerOptions): ShareLinkOpener {
  const attempts = Math.max(1, options.attempts ?? DEFAULT_ATTEMPTS);
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const launchCheckTimeoutMs = options.launchCheckTimeoutMs ?? DEFAULT_LAUNCH_CHECK_TIMEOUT_MS;
  const launchHoldMaxMs = options.launchHoldMaxMs ?? DEFAULT_LAUNCH_HOLD_MAX_MS;
  const subscribers = new Set<(opening: boolean) => void>();
  // The launch hold counts as one link on its way, so a link that the check
  // hands to open() takes over without a gap in `opening`.
  let launchHold = options.awaitsLaunchLink === true;
  let pending = launchHold ? 1 : 0;
  // The link opened last. An older one stops trying: it must not take the
  // screen back from the link the user tapped after it.
  let latest = 0;

  const setPending = (next: number) => {
    const before = pending > 0;
    pending = next;
    const after = pending > 0;
    if (before !== after) for (const run of [...subscribers]) run(after);
  };

  let launchCheckTimer: ReturnType<typeof setTimeout> | undefined;
  let launchHoldTimer: ReturnType<typeof setTimeout> | undefined;
  const endLaunchHold = () => {
    if (!launchHold) return;
    launchHold = false;
    clearTimeout(launchCheckTimer);
    clearTimeout(launchHoldTimer);
    setPending(pending - 1);
  };
  if (launchHold) launchHoldTimer = setTimeout(endLaunchHold, launchHoldMaxMs);

  function launchLinkFrom(checked: Promise<unknown>): void {
    if (!launchHold) return;
    launchCheckTimer ??= setTimeout(endLaunchHold, launchCheckTimeoutMs);
    checked.then(endLaunchHold, endLaunchHold);
  }

  function idle(): Promise<void> {
    return new Promise((resolve) => {
      if (pending === 0) {
        resolve();
        return;
      }
      const run = (opening: boolean) => {
        if (opening) return;
        subscribers.delete(run);
        resolve();
      };
      subscribers.add(run);
    });
  }

  /** Wait for a navigation to end either way, `timeoutMs` at most. */
  const settled = (navigation: Promise<unknown>) =>
    new Promise<'ended' | 'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), timeoutMs);
      const end = () => {
        clearTimeout(timer);
        resolve('ended');
      };
      navigation.then(end, end);
    });

  async function open(route: string): Promise<void> {
    const mine = ++latest;
    // Landed, or a newer link took over: nothing more to do for this one.
    const done = () => mine !== latest || isOnRoute(options.currentPathname(), route);
    setPending(pending + 1);
    try {
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (attempt > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
          // The screen that cancelled the navigation may have gone there itself.
          if (done()) return;
        }
        let navigation: Promise<unknown>;
        try {
          navigation = options.navigate(route);
        } catch {
          return;
        }
        if ((await settled(navigation)) === 'timeout') return;
        // Otherwise another navigation replaced this one, or a screen
        // cancelled it: go again.
        if (done()) return;
      }
    } finally {
      setPending(pending - 1);
    }
  }

  return {
    open,
    launchLinkFrom,
    idle,
    opening: {
      subscribe(run) {
        subscribers.add(run);
        run(pending > 0);
        return () => {
          subscribers.delete(run);
        };
      }
    }
  };
}
