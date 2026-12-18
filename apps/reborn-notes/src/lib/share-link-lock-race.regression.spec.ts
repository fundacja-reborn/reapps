import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression: a share link lost to the app's own redirect to a lock screen
 * (2026-12-18, found with the cold-start fix of the same day).
 *
 * The router keeps one navigation at a time, the newest. A share link reaches
 * the native app exactly when the app navigates on its own:
 *  - cold start, app locked (App Lock, passcode) or signed out: the auth guard
 *    redirects as soon as the boot ends, while the link is loading its route;
 *  - return from the background past the App Lock timeout: the link and the
 *    resume event arrive in the same moment, and the resume handler navigated
 *    to the lock screen even with the share already on screen;
 *  - the lock screen's system prompt was up when the link replaced the screen:
 *    after the unlock the screen went to its returnTo, away from the share.
 * Each time the user got the lock screen and then their notes, not the share.
 *
 * The share view is public and needs no unlock, so the link goes first:
 * `openShareLink` (share-link.ts, `createShareLinkOpener` in @reborn/platform,
 * unit-tested there) raises `shareLinkOpening` while the link is on its way;
 * the guard and the resume handler still lock and clear the index, and leave
 * only the navigation for later.
 *
 * The cold start needed one more step (2026-12-18, Pixel, found in re/task,
 * where the start route redirects to the lock screen before the root layout
 * mounts): the lock screen and its system prompt could be up before the app
 * had asked the system for the link that started it, and the share opened
 * under the prompt. A phone app now counts a link as on its way from the first
 * moment (`awaitsLaunchLink`) until the system has answered
 * (`launchLinkFrom`), and the lock screen calls its prompt only once no link
 * is on its way (`shareLinkIdle`).
 *
 * The layout pulls in IndexedDB, cryptoManager, $app and $env, so these are
 * source assertions that pin the wiring (as share-link-cold-start next to it).
 */
const layout = readFileSync(resolve(__dirname, '../routes/+layout.svelte'), 'utf-8');
const appLockPage = readFileSync(
  resolve(__dirname, '../routes/auth/applock/+page.svelte'),
  'utf-8'
);
const shareLink = readFileSync(resolve(__dirname, 'services/share-link.ts'), 'utf-8');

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

// The auth guard effect: from the comment above it to the effect that follows.
const guardBlock = between(layout, '// Auth guard - blocked until onMount', "\n  // What's new:");
const guard = guardBlock.slice(guardBlock.indexOf('$effect(() => {'));
const resumeLock = between(layout, 'if (shouldLockOnResume()) {', '\n        }');

describe('re/notes share link against the lock redirects (regression)', () => {
  it('opens an inbound share link through openShareLink', () => {
    const handler = between(layout, 'offDeepLink = platform.deepLinks.onOpen(', '\n      });');
    expect(handler).toMatch(/if \(route\) void openShareLink\(route\);/);
    expect(handler).not.toMatch(/goto\(/);
  });

  it('wires the opener to the app navigation and the path on screen', () => {
    expect(shareLink).toMatch(/createShareLinkOpener\(\{/);
    expect(shareLink).toMatch(/navigate: \(route\) => goto\(route\)/);
    expect(shareLink).toMatch(/currentPathname: \(\) => window\.location\.pathname/);
    expect(shareLink).toMatch(/export const openShareLink = opener\.open;/);
    expect(shareLink).toMatch(/export const shareLinkOpening = opener\.opening;/);
    // The route carries the share key: the module must not log.
    expect(shareLink).not.toMatch(/logger|console\./);
  });

  it('counts a link as on its way from the start of a phone app until the system answered', () => {
    expect(shareLink).toMatch(/awaitsLaunchLink: __REBORN_NATIVE__ && !__REBORN_DESKTOP__\n/);
    expect(shareLink).toMatch(/export const launchLinkFrom = opener\.launchLinkFrom;/);
    expect(shareLink).toMatch(/export const shareLinkIdle = opener\.idle;/);
    // The check is handed over right after the handler that takes the link.
    const subscribe = layout.indexOf('offDeepLink = platform.deepLinks.onOpen(');
    const handOver = layout.indexOf('launchLinkFrom(platform.deepLinks.launchLinkDelivered());');
    expect(subscribe).toBeGreaterThan(-1);
    expect(handOver).toBeGreaterThan(subscribe);
    expect(layout.slice(subscribe, handOver)).not.toMatch(/\bawait\b|\breturn\b/);
  });

  it('calls the unlock prompt on arrival only when no share link is on its way', () => {
    const mount = between(appLockPage, 'onMount(() => {', '\n  });');
    expect(mount).toMatch(/void promptOnArrival\(\);/);
    expect(mount).not.toMatch(/runUnlock\(/);
    const arrival = between(appLockPage, 'async function promptOnArrival() {', '\n  }');
    const wait = arrival.indexOf('await shareLinkIdle();');
    const gone = arrival.indexOf('if (!onScreen) return;');
    const prompt = arrival.indexOf('void runUnlock();');
    expect(wait).toBeGreaterThan(-1);
    expect(gone).toBeGreaterThan(wait);
    expect(prompt).toBeGreaterThan(gone);
  });

  it('holds every guard redirect while a share link is on its way', () => {
    expect(guard).toMatch(/const linkOpening = \$shareLinkOpening;/);
    for (const target of ['/auth/lock', '/auth/login', '/auth/applock', '/auth/unlock']) {
      expect(guard).toContain(`toLockScreen('${target}');`);
    }
    // No redirect of the guard goes around toLockScreen.
    expect(guard.match(/goto\(/g)).toHaveLength(1);
    expect(guard).toMatch(/goto\(target\);/);
  });

  it('still clears the note index when the redirect is held', () => {
    const helper = between(guard, 'const toLockScreen = (target: string) => {', '\n    };');
    const clear = helper.indexOf('noteIndex.clear()');
    const hold = helper.indexOf('if (linkOpening) return;');
    const navigate = helper.indexOf('goto(target)');
    expect(clear).toBeGreaterThan(-1);
    expect(hold).toBeGreaterThan(clear);
    expect(navigate).toBeGreaterThan(hold);
  });

  it('renders nothing of a locked app while the link is on its way', () => {
    expect(derivedSource(layout, 'waitsForShareLink')).toBe(
      '$shareLinkOpening && !$authStore.hasE2E'
    );
    const canRender = derivedSource(layout, 'canRender').replace(/\s+/g, ' ').trim();
    expect(canRender).toBe(
      'isPublicShareRoute || ((appReady || initTimeout) && !waitsForShareLink)'
    );
  });

  it('locks on resume but leaves a share, and a link on its way, on screen', () => {
    const lock = resumeLock.indexOf('authStore.lockAppNow();');
    const clear = resumeLock.indexOf('noteIndex.clear();');
    const navigate = resumeLock.indexOf("void goto('/auth/applock');");
    expect(lock).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(lock);
    expect(navigate).toBeGreaterThan(clear);
    expect(resumeLock).toMatch(
      /if \(!isPublicShareRoute && !\$shareLinkOpening\) void goto\('\/auth\/applock'\);/
    );
    expect(resumeLock.match(/goto\(/g)).toHaveLength(1);
  });

  it('keeps the lock screen from leaving a share that replaced it', () => {
    expect(appLockPage).toMatch(/onDestroy\(\(\) => \{\s*onScreen = false;\s*\}\);/);
    const unlocked = between(appLockPage, 'if (result.ok) {', '\n      }');
    const gone = unlocked.indexOf('if (!onScreen) return;');
    const navigate = unlocked.indexOf('await goto(returnTo);');
    expect(gone).toBeGreaterThan(-1);
    expect(navigate).toBeGreaterThan(gone);
  });
});
