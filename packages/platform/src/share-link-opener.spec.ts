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
});
