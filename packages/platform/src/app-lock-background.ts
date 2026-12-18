/**
 * App Lock while the app is in the background (mobile shells).
 *
 * The app re-locks when it comes back, not when it leaves: a soft lock keeps
 * the share link or the reminder that brought the app back (guideline 66). That
 * leaves a gap. Back in the foreground the webview shows what was on screen
 * before the app left, and it keeps showing it until the resume handler has
 * run and the lock screen has rendered. For that moment the notes or tasks are
 * on screen in front of whoever picked the phone up.
 *
 * Two small pieces close the gap and keep the decision honest:
 *
 * - `createAppLockCurtain`: a flag that goes up while the app leaves the
 *   foreground with something to hide. The root layout paints an empty surface
 *   over the content while it is up, so the first frame after the return is
 *   that surface. The resume handler settles it.
 * - `createAwayClock`: how long the app was away, told once per departure.
 *
 * Framework-free on purpose: the two apps keep their own App Lock service
 * (different session stores), and these run in the unit tests of this package,
 * where the apps' `__REBORN_NATIVE__` branches are compiled out.
 */

/** A readable flag with the Svelte store contract (`$flag` in components). */
export interface AppLockCurtainFlag {
  subscribe(run: (up: boolean) => void): () => void;
}

export interface AppLockCurtainOptions {
  /**
   * Whether the app shows something App Lock protects: the lock is on and the
   * app is unlocked. A locked app already shows its lock screen.
   */
  hasSomethingToHide: () => boolean;
  /**
   * How long the curtain may wait for a lock screen after a resume that
   * re-locked. A net only: the redirect lands within a frame or two.
   */
  maxWaitMs?: number;
}

export interface AppLockCurtain {
  /** True while the app's content must stay off screen. */
  up: AppLockCurtainFlag;
  /**
   * The app is leaving the foreground (`PlatformLifecycle.onLeaving`). May be
   * called more than once for one departure.
   */
  raise(): void;
  /**
   * The resume handler has decided. Still unlocked: the curtain goes down at
   * once. Re-locked: it stays until `drop()` (a lock screen or the public
   * share view has the screen), for `maxWaitMs` at most.
   */
  settle(relocked: boolean): void;
  /** Something that may be seen has the screen. */
  drop(): void;
}

const DEFAULT_MAX_WAIT_MS = 3000;

export function createAppLockCurtain(options: AppLockCurtainOptions): AppLockCurtain {
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const subscribers = new Set<(up: boolean) => void>();
  let isUp = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const set = (next: boolean) => {
    clearTimeout(timer);
    timer = undefined;
    if (isUp === next) return;
    isUp = next;
    // Snapshot so a subscriber that unsubscribes mid-iteration is safe.
    for (const run of [...subscribers]) run(next);
  };

  return {
    up: {
      subscribe(run) {
        run(isUp);
        subscribers.add(run);
        return () => subscribers.delete(run);
      }
    },
    raise() {
      if (!options.hasSomethingToHide()) return;
      set(true);
    },
    settle(relocked) {
      if (!relocked) {
        set(false);
        return;
      }
      if (!isUp) return;
      clearTimeout(timer);
      timer = setTimeout(() => set(false), maxWaitMs);
    },
    drop() {
      set(false);
    }
  };
}

export interface AwayClock {
  /** The app went to the background. */
  left(): void;
  /**
   * Milliseconds since the app went to the background, or `null` when it did
   * not since the last call. One departure is told once: Android reports a
   * resume after every pause, also when a system sheet only covered the app
   * (share sheet, permission dialog) and the activity never stopped. A
   * timestamp left in place would make such a resume measure from an earlier,
   * short background visit and lock an app that did not leave.
   */
  takeAwayMs(): number | null;
  /** Forget the departure (after an unlock: the next resume starts fresh). */
  reset(): void;
}

export function createAwayClock(now: () => number = Date.now): AwayClock {
  let leftAt: number | null = null;
  return {
    left() {
      leftAt = now();
    },
    takeAwayMs() {
      if (leftAt === null) return null;
      const away = now() - leftAt;
      leftAt = null;
      return away;
    },
    reset() {
      leftAt = null;
    }
  };
}
