import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression: with App Lock on, the app's content showed for a moment when the
 * app came back from the background, before the lock screen (2026-12-18, seen
 * by Michał on the Android emulator while testing the share link fixes).
 *
 * The app re-locks on resume, not when it leaves, so until the resume handler
 * had run and the lock screen had rendered the webview showed what was on
 * screen before: notes, in front of whoever picked the phone up.
 *
 * Now a curtain goes up while the app leaves the foreground
 * (`platform.lifecycle.onLeaving`: Android onPause, iOS willResignActive) and
 * the root layout paints an empty surface while it is up. The resume handler
 * settles it: down at once when the app stays unlocked, kept until a lock
 * screen or the public share view has the screen when it re-locks. The curtain
 * and the away clock are unit-tested in @reborn/platform
 * (app-lock-background.spec.ts); the service's native branches are compiled
 * out of these tests (`__REBORN_NATIVE__` is false here), so the wiring is
 * pinned by source assertions.
 */
const layout = readFileSync(resolve(__dirname, '../routes/+layout.svelte'), 'utf-8');
const service = readFileSync(resolve(__dirname, 'services/app-lock.service.ts'), 'utf-8');

/** Source of `const <name> = $derived(...)`. */
function derivedSource(source: string, name: string): string {
  const match = source.match(new RegExp(`const ${name} = \\$derived\\(([\\s\\S]*?)\\);`));
  return match?.[1] ?? '';
}

/** `source` from `start` to the first `end` after it. */
function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  if (from === -1) return '';
  const to = source.indexOf(end, from + start.length);
  return to === -1 ? '' : source.slice(from, to);
}

describe('re/notes App Lock curtain (regression)', () => {
  it('raises the curtain when the app leaves, only with something to hide', () => {
    expect(service).toMatch(/platform\.lifecycle\.onLeaving\(\(\) => curtain\.raise\(\)\);/);
    const options = between(service, 'createAppLockCurtain({', '});');
    expect(options).toMatch(
      /hasSomethingToHide: \(\) =>\s*cryptoManager\.isAppLockEnabled\(\) && cryptoManager\.isInitialized\(\)/
    );
  });

  it('settles the curtain in the resume handler, on both ways out', () => {
    const handler = between(
      layout,
      'offResume = platform.lifecycle.onResume(',
      'checkNativeUpdateGate()'
    );
    const lockBranch = between(handler, 'if (shouldLockOnResume()) {', 'return;');
    expect(lockBranch).toMatch(/settleAppLockCurtain\(true\);/);
    // Right after the lock branch, before anything that could return early.
    // Comment lines are taken out first, so the pattern needs no repetition
    // inside a repetition (CodeQL js/redos).
    const afterLock = handler
      .slice(handler.indexOf(lockBranch) + lockBranch.length)
      .replace(/^[ \t]*\/\/.*$/gm, '');
    expect(afterLock).toMatch(/^return;\s*\}\s*settleAppLockCurtain\(false\);/);
  });

  it('covers the content of the app only, and drops for a lock screen or a share', () => {
    expect(derivedSource(layout, 'curtainUp')).toMatch(
      /\$appLockCurtain && !isAuthPath && !isPublicShareRoute/
    );
    expect(layout).toMatch(
      /if \(\$appLockCurtain && \(isAuthPath \|\| isPublicShareRoute\)\) dropAppLockCurtain\(\);/
    );
  });

  it('paints the curtain above everything the app shows, outside the ready gate', () => {
    const block = between(layout, '{#if __REBORN_NATIVE__ && curtainUp}', '{/if}');
    expect(block).toMatch(/data-app-lock-curtain/);
    expect(block).toMatch(/\bfixed\b/);
    expect(block).toMatch(/\bbg-background\b/);
    // Above the toasts (the toaster sits at 999999999).
    const z = Number(block.match(/z-\[(\d+)\]/)?.[1] ?? 0);
    expect(z).toBeGreaterThan(999999999);
    // Below the status bar: the brand strip must not blink on the way back.
    expect(block).toMatch(/top-\[env\(safe-area-inset-top,0px\)\]/);
    // Not nested in the block that waits for the app to be ready.
    const before = layout.slice(0, layout.indexOf('{#if __REBORN_NATIVE__ && curtainUp}'));
    const opened = (before.match(/\{#if /g) ?? []).length;
    const closed = (before.match(/\{\/if\}/g) ?? []).length;
    expect(opened).toBe(closed);
  });

  it('measures each departure once (a resume after a mere pause must not lock)', () => {
    const fn = between(service, 'export function shouldLockOnResume(): boolean {', '\n}');
    // The departure is used up before any early return.
    expect(fn.indexOf('away.takeAwayMs()')).toBeGreaterThan(-1);
    expect(fn.indexOf('away.takeAwayMs()')).toBeLessThan(fn.indexOf('isAppLockEnabled()'));
    expect(fn).toMatch(/if \(awayMs === null\) return false;/);
    expect(service).toMatch(/platform\.lifecycle\.onPause\(\(\) => away\.left\(\)\);/);
    // An unlock starts fresh.
    expect(between(service, 'export async function unlock(', '\n}')).toMatch(/away\.reset\(\);/);
  });
});
