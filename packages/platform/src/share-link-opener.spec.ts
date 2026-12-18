import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShareLinkOpener } from './share-link-opener';

const ROUTE = '/s/AbCd1234EfGh5678#k=KEY&v=1';

/** A router that keeps one navigation at a time, as SvelteKit's does. */
function fakeRouter(start = '/') {
  let pathname = start;
  let token = 0;
  const calls: string[] = [];
  return {
    calls,
    pathname: () => pathname,
    /** Navigate; lands after `ms` unless a newer navigation was issued meanwhile. */
    navigate(route: string, ms = 10): Promise<void> {
      calls.push(route);
      const mine = ++token;
      return new Promise((resolve) => {
        setTimeout(() => {
          if (mine === token) pathname = route.split('#')[0];
          resolve();
        }, ms);
      });
    }
  };
}

function watch(opener: ReturnType<typeof createShareLinkOpener>) {
  const seen: boolean[] = [];
  const stop = opener.opening.subscribe((value) => seen.push(value));
  return { seen, stop };
}

describe('createShareLinkOpener', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports the current value to a new subscriber and stops after unsubscribe', async () => {
    const router = fakeRouter();
    const opener = createShareLinkOpener({
      navigate: (route) => router.navigate(route),
      currentPathname: router.pathname
    });
    const { seen, stop } = watch(opener);
    expect(seen).toEqual([false]);
    stop();
    const done = opener.open(ROUTE);
    await vi.runAllTimersAsync();
    await done;
    expect(seen).toEqual([false]);
  });

  it('is opening from the call until the share view is on screen', async () => {
    const router = fakeRouter();
    const opener = createShareLinkOpener({
      navigate: (route) => router.navigate(route),
      currentPathname: router.pathname
    });
    const { seen } = watch(opener);

    const done = opener.open(ROUTE);
    expect(seen).toEqual([false, true]);
    await vi.advanceTimersByTimeAsync(9);
    expect(seen).toEqual([false, true]);
    await vi.advanceTimersByTimeAsync(1);
    await done;

    expect(seen).toEqual([false, true, false]);
    expect(router.pathname()).toBe('/s/AbCd1234EfGh5678');
    expect(router.calls).toEqual([ROUTE]);
  });

  it('goes again when another navigation replaced the link', async () => {
    const router = fakeRouter();
    const opener = createShareLinkOpener({
      navigate: (route) => router.navigate(route),
      currentPathname: router.pathname
    });
    const { seen } = watch(opener);

    const done = opener.open(ROUTE);
    // The app navigates on its own while the link is loading its route.
    await vi.advanceTimersByTimeAsync(5);
    void router.navigate('/lists/abc', 2);
    await vi.runAllTimersAsync();
    await done;

    expect(router.calls).toEqual([ROUTE, '/lists/abc', ROUTE]);
    expect(router.pathname()).toBe('/s/AbCd1234EfGh5678');
    // One uninterrupted "opening" for the redirects to wait on.
    expect(seen).toEqual([false, true, false]);
  });

  it('pauses before the next attempt, so the other navigation can end first', async () => {
    const router = fakeRouter();
    const opener = createShareLinkOpener({
      navigate: (route) => router.navigate(route),
      currentPathname: router.pathname,
      retryDelayMs: 250
    });

    const done = opener.open(ROUTE);
    await vi.advanceTimersByTimeAsync(5);
    // Still loading when the link's own navigation ends at 10 ms.
    void router.navigate('/lists/abc', 100);
    await vi.advanceTimersByTimeAsync(5 + 249);
    expect(router.calls).toEqual([ROUTE, '/lists/abc']);
    expect(router.pathname()).toBe('/lists/abc');
    await vi.advanceTimersByTimeAsync(1);
    expect(router.calls).toEqual([ROUTE, '/lists/abc', ROUTE]);
    await vi.runAllTimersAsync();
    await done;

    expect(router.pathname()).toBe('/s/AbCd1234EfGh5678');
  });

  it('does not navigate again when the screen that cancelled the link went there itself', async () => {
    // re/task's task view cancels a navigation to save its edits, then issues it.
    let pathname = '/tasks/1';
    const navigate = vi.fn(() => {
      setTimeout(() => {
        pathname = '/s/AbCd1234EfGh5678';
      }, 40);
      return Promise.resolve();
    });
    const opener = createShareLinkOpener({ navigate, currentPathname: () => pathname });

    const done = opener.open(ROUTE);
    await vi.runAllTimersAsync();
    await done;

    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('gives a link up after the configured attempts', async () => {
    const navigate = vi.fn(() => Promise.resolve());
    const opener = createShareLinkOpener({ navigate, currentPathname: () => '/', attempts: 3 });
    const { seen } = watch(opener);

    const done = opener.open(ROUTE);
    await vi.runAllTimersAsync();
    await done;

    expect(navigate).toHaveBeenCalledTimes(3);
    expect(seen).toEqual([false, true, false]);
  });

  it('does not let an older link take the screen back from a newer one', async () => {
    const router = fakeRouter();
    const opener = createShareLinkOpener({
      navigate: (route) => router.navigate(route),
      currentPathname: router.pathname
    });
    const { seen } = watch(opener);
    const second = '/s/SecondSlug#k=OTHER';

    const first = opener.open(ROUTE);
    await vi.advanceTimersByTimeAsync(5);
    const next = opener.open(second);
    await vi.runAllTimersAsync();
    await Promise.all([first, next]);

    expect(router.calls).toEqual([ROUTE, second]);
    expect(router.pathname()).toBe('/s/SecondSlug');
    // Still one "opening", from the first link to the landing of the second.
    expect(seen).toEqual([false, true, false]);
  });

  it('stops holding the redirects back when a navigation never ends', async () => {
    const navigate = vi.fn(() => new Promise<void>(() => undefined));
    const opener = createShareLinkOpener({ navigate, currentPathname: () => '/', timeoutMs: 5000 });
    const { seen } = watch(opener);

    const done = opener.open(ROUTE);
    await vi.advanceTimersByTimeAsync(4999);
    expect(seen).toEqual([false, true]);
    await vi.advanceTimersByTimeAsync(1);
    await done;

    expect(seen).toEqual([false, true, false]);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('never rejects: a failed navigation is retried, then given up', async () => {
    const navigate = vi.fn(() => Promise.reject(new Error('navigation failed')));
    const opener = createShareLinkOpener({ navigate, currentPathname: () => '/', attempts: 2 });
    const { seen } = watch(opener);

    const done = opener.open(ROUTE);
    await vi.runAllTimersAsync();
    await expect(done).resolves.toBeUndefined();

    expect(navigate).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([false, true, false]);
  });

  it('never throws when the navigation throws on the call', async () => {
    const opener = createShareLinkOpener({
      navigate: () => {
        throw new Error('no router');
      },
      currentPathname: () => '/'
    });
    const { seen } = watch(opener);

    await expect(opener.open(ROUTE)).resolves.toBeUndefined();

    expect(seen).toEqual([false, true, false]);
  });

  it('takes a base-prefixed path and a trailing slash as the share view', async () => {
    for (const pathname of ['/notes/s/AbCd1234EfGh5678', '/s/AbCd1234EfGh5678/']) {
      const navigate = vi.fn(() => Promise.resolve());
      const opener = createShareLinkOpener({ navigate, currentPathname: () => pathname });
      await opener.open(ROUTE);
      expect(navigate).toHaveBeenCalledTimes(1);
    }
  });

  it('does not take another share or a longer slug as the share view', async () => {
    for (const pathname of ['/s/OtherSlug', '/s/xAbCd1234EfGh5678', '/xs/AbCd1234EfGh5678x']) {
      const navigate = vi.fn(() => Promise.resolve());
      const opener = createShareLinkOpener({
        navigate,
        currentPathname: () => pathname,
        attempts: 2
      });
      const done = opener.open(ROUTE);
      await vi.runAllTimersAsync();
      await done;
      expect(navigate).toHaveBeenCalledTimes(2);
    }
  });

  describe('launch hold (awaitsLaunchLink)', () => {
    /** A check of the launch link that the test settles by hand. */
    function launchCheck() {
      let settle!: () => void;
      let fail!: (error: Error) => void;
      const checked = new Promise<void>((resolve, reject) => {
        settle = resolve;
        fail = reject;
      });
      return { checked, settle, fail };
    }

    it('is opening from the creation until the check says no link started the app', async () => {
      const router = fakeRouter();
      const opener = createShareLinkOpener({
        navigate: (route) => router.navigate(route),
        currentPathname: router.pathname,
        awaitsLaunchLink: true
      });
      const { seen } = watch(opener);
      expect(seen).toEqual([true]);

      const check = launchCheck();
      opener.launchLinkFrom(check.checked);
      await vi.advanceTimersByTimeAsync(100);
      expect(seen).toEqual([true]);

      check.settle();
      await vi.advanceTimersByTimeAsync(0);
      expect(seen).toEqual([true, false]);
      expect(router.calls).toEqual([]);
    });

    it('hands over to the launch link without a gap', async () => {
      const router = fakeRouter();
      const opener = createShareLinkOpener({
        navigate: (route) => router.navigate(route),
        currentPathname: router.pathname,
        awaitsLaunchLink: true
      });
      const { seen } = watch(opener);

      // The platform passes the launch link to the handler, then its check settles.
      const check = launchCheck();
      opener.launchLinkFrom(check.checked);
      const done = opener.open(ROUTE);
      check.settle();
      await vi.advanceTimersByTimeAsync(9);
      expect(seen).toEqual([true]);
      await vi.runAllTimersAsync();
      await done;

      // One uninterrupted "opening", from the start of the app to the share view.
      expect(seen).toEqual([true, false]);
      expect(router.pathname()).toBe('/s/AbCd1234EfGh5678');
    });

    it('ends the hold when the check fails', async () => {
      const opener = createShareLinkOpener({
        navigate: () => Promise.resolve(),
        currentPathname: () => '/',
        awaitsLaunchLink: true
      });
      const { seen } = watch(opener);

      const check = launchCheck();
      opener.launchLinkFrom(check.checked);
      check.fail(new Error('plugin failed'));
      await vi.advanceTimersByTimeAsync(0);

      expect(seen).toEqual([true, false]);
    });

    it('ends the hold when the check never answers', async () => {
      const opener = createShareLinkOpener({
        navigate: () => Promise.resolve(),
        currentPathname: () => '/',
        awaitsLaunchLink: true,
        launchCheckTimeoutMs: 1500
      });
      const { seen } = watch(opener);

      opener.launchLinkFrom(new Promise<void>(() => undefined));
      await vi.advanceTimersByTimeAsync(1499);
      expect(seen).toEqual([true]);
      await vi.advanceTimersByTimeAsync(1);

      expect(seen).toEqual([true, false]);
    });

    it('ends the hold of an app that never handed a check over', async () => {
      const opener = createShareLinkOpener({
        navigate: () => Promise.resolve(),
        currentPathname: () => '/',
        awaitsLaunchLink: true,
        launchHoldMaxMs: 10_000
      });
      const { seen } = watch(opener);

      await vi.advanceTimersByTimeAsync(9999);
      expect(seen).toEqual([true]);
      await vi.advanceTimersByTimeAsync(1);

      expect(seen).toEqual([true, false]);
    });

    it('ends the hold once: a late check and the timers change nothing', async () => {
      const router = fakeRouter();
      const opener = createShareLinkOpener({
        navigate: (route) => router.navigate(route, 4000),
        currentPathname: router.pathname,
        awaitsLaunchLink: true
      });
      const { seen } = watch(opener);

      const check = launchCheck();
      opener.launchLinkFrom(check.checked);
      const done = opener.open(ROUTE);
      // The check timeout ends the hold while the link is still loading.
      await vi.advanceTimersByTimeAsync(1500);
      check.settle();
      opener.launchLinkFrom(Promise.resolve());
      await vi.advanceTimersByTimeAsync(1000);
      expect(seen).toEqual([true]);
      await vi.runAllTimersAsync();
      await done;

      expect(seen).toEqual([true, false]);
    });

    it('has no hold and starts no timer without the option', async () => {
      const opener = createShareLinkOpener({
        navigate: () => Promise.resolve(),
        currentPathname: () => '/'
      });
      const { seen } = watch(opener);

      expect(vi.getTimerCount()).toBe(0);
      opener.launchLinkFrom(new Promise<void>(() => undefined));
      expect(vi.getTimerCount()).toBe(0);
      expect(seen).toEqual([false]);
    });
  });

  describe('idle', () => {
    it('resolves right away when no link is on its way', async () => {
      const opener = createShareLinkOpener({
        navigate: () => Promise.resolve(),
        currentPathname: () => '/'
      });
      await expect(opener.idle()).resolves.toBeUndefined();
    });

    it('waits for the share view, and for a link that was replaced and issued again', async () => {
      const router = fakeRouter();
      const opener = createShareLinkOpener({
        navigate: (route) => router.navigate(route),
        currentPathname: router.pathname
      });
      let idle = false;

      const done = opener.open(ROUTE);
      void opener.idle().then(() => (idle = true));
      await vi.advanceTimersByTimeAsync(5);
      void router.navigate('/auth/applock', 2);
      await vi.advanceTimersByTimeAsync(100);
      // The lock screen replaced the link; the link is not given up yet.
      expect(router.pathname()).toBe('/auth/applock');
      expect(idle).toBe(false);
      await vi.runAllTimersAsync();
      await done;
      await vi.advanceTimersByTimeAsync(0);

      expect(idle).toBe(true);
      expect(router.pathname()).toBe('/s/AbCd1234EfGh5678');
    });

    it('waits through the launch hold and the link that the check handed over', async () => {
      const router = fakeRouter();
      const opener = createShareLinkOpener({
        navigate: (route) => router.navigate(route),
        currentPathname: router.pathname,
        awaitsLaunchLink: true
      });
      // The lock screen mounts first and waits before it calls its prompt.
      let idleAt: string | null = null;
      void opener.idle().then(() => (idleAt = router.pathname()));
      await vi.advanceTimersByTimeAsync(50);
      expect(idleAt).toBeNull();

      let settle!: () => void;
      opener.launchLinkFrom(new Promise<void>((resolve) => (settle = resolve)));
      const done = opener.open(ROUTE);
      settle();
      await vi.runAllTimersAsync();
      await done;
      await vi.advanceTimersByTimeAsync(0);

      // Idle only with the share view on screen: the prompt is never called.
      expect(idleAt).toBe('/s/AbCd1234EfGh5678');
    });

    it('resolves for every waiter, and stops listening afterwards', async () => {
      const opener = createShareLinkOpener({
        navigate: () => Promise.resolve(),
        currentPathname: () => '/',
        awaitsLaunchLink: true
      });
      const calls: number[] = [];
      void opener.idle().then(() => calls.push(1));
      void opener.idle().then(() => calls.push(2));

      opener.launchLinkFrom(Promise.resolve());
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual([1, 2]);

      // A later link must not find the old waiters.
      const done = opener.open(ROUTE);
      await vi.runAllTimersAsync();
      await done;
      expect(calls).toEqual([1, 2]);
    });
  });
});
