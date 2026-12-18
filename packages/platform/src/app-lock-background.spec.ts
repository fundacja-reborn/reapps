import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppLockCurtain, createAwayClock } from './app-lock-background';

/** A curtain plus the history of what its subscribers were told. */
function curtainWith(hasSomethingToHide = true, maxWaitMs?: number) {
  const state = { hide: hasSomethingToHide };
  const curtain = createAppLockCurtain({ hasSomethingToHide: () => state.hide, maxWaitMs });
  const seen: boolean[] = [];
  const off = curtain.up.subscribe((up) => seen.push(up));
  return { curtain, seen, off, state };
}

describe('createAppLockCurtain', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts down and tells a subscriber the current state at once', () => {
    const { seen } = curtainWith();
    expect(seen).toEqual([false]);
  });

  it('goes up when the app leaves with something to hide', () => {
    const { curtain, seen } = curtainWith();
    curtain.raise();
    expect(seen).toEqual([false, true]);
  });

  it('stays down when App Lock is off or the app is already locked', () => {
    const { curtain, seen } = curtainWith(false);
    curtain.raise();
    expect(seen).toEqual([false]);
  });

  it('tells a repeated leaving signal once', () => {
    const { curtain, seen } = curtainWith();
    curtain.raise();
    curtain.raise();
    expect(seen).toEqual([false, true]);
  });

  it('goes down at once when the app comes back and stays unlocked', () => {
    const { curtain, seen } = curtainWith();
    curtain.raise();
    curtain.settle(false);
    expect(seen).toEqual([false, true, false]);
  });

  it('stays up after a resume that re-locked, until it is dropped', () => {
    const { curtain, seen } = curtainWith();
    curtain.raise();
    curtain.settle(true);
    vi.advanceTimersByTime(500);
    expect(seen).toEqual([false, true]);
    // The lock screen (or the share view) has the screen.
    curtain.drop();
    expect(seen).toEqual([false, true, false]);
    // The net has nothing left to do.
    vi.advanceTimersByTime(10_000);
    expect(seen).toEqual([false, true, false]);
  });

  it('does not stay up for good when no lock screen arrives', () => {
    const { curtain, seen } = curtainWith(true, 3000);
    curtain.raise();
    curtain.settle(true);
    vi.advanceTimersByTime(2999);
    expect(seen).toEqual([false, true]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([false, true, false]);
  });

  it('keeps a new departure up when the net of the previous one runs out', () => {
    const { curtain, seen } = curtainWith(true, 3000);
    curtain.raise();
    curtain.settle(true);
    vi.advanceTimersByTime(1000);
    // Unlocked and gone again within the wait of the first return.
    curtain.drop();
    curtain.raise();
    vi.advanceTimersByTime(10_000);
    expect(seen).toEqual([false, true, false, true]);
  });

  it('settling a curtain that is down changes nothing', () => {
    const { curtain, seen } = curtainWith();
    curtain.settle(true);
    curtain.settle(false);
    vi.advanceTimersByTime(10_000);
    expect(seen).toEqual([false]);
  });

  it('stops telling a subscriber after its unsubscribe', () => {
    const { curtain, seen, off } = curtainWith();
    off();
    curtain.raise();
    expect(seen).toEqual([false]);
  });
});

describe('createAwayClock', () => {
  it('has nothing to tell before the app ever left', () => {
    const clock = createAwayClock(() => 1000);
    expect(clock.takeAwayMs()).toBeNull();
  });

  it('tells how long the app was away', () => {
    let now = 1000;
    const clock = createAwayClock(() => now);
    clock.left();
    now = 61_000;
    expect(clock.takeAwayMs()).toBe(60_000);
  });

  it('tells one departure once', () => {
    // A short visit to another app, then two minutes of work, then a share
    // sheet that pauses the activity without stopping it: the resume after the
    // sheet must not measure from the first visit.
    let now = 0;
    const clock = createAwayClock(() => now);
    clock.left();
    now = 10_000;
    expect(clock.takeAwayMs()).toBe(10_000);
    now = 130_000;
    expect(clock.takeAwayMs()).toBeNull();
  });

  it('measures each departure from its own start', () => {
    let now = 0;
    const clock = createAwayClock(() => now);
    clock.left();
    now = 5000;
    clock.takeAwayMs();
    now = 100_000;
    clock.left();
    now = 100_500;
    expect(clock.takeAwayMs()).toBe(500);
  });

  it('forgets the departure on reset', () => {
    let now = 0;
    const clock = createAwayClock(() => now);
    clock.left();
    clock.reset();
    now = 999_999;
    expect(clock.takeAwayMs()).toBeNull();
  });
});
