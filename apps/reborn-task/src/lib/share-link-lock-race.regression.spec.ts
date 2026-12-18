import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression: a share link lost to the app's own redirect to a lock screen
 * (2026-12-18, found in re/notes with the cold-start fix of the same day).
 *
 * The router keeps one navigation at a time, the newest. A share link reaches
 * the native app exactly when the app navigates on its own:
 *  - return from the background past the App Lock timeout: the link and the
 *    resume event arrive in the same moment. The resume handler navigated to
 *    the lock screen even with the share already on screen, and its returnTo
 *    dropped the key in the fragment, so the unlock led to a broken share;
 *  - the guards of the (app) and settings layouts redirect as soon as the
 *    session is locked, while the link is loading its route;
 *  - a cold start of a locked app shows the lock screen first (the start
 *    route redirects before the root layout mounts), the link replaces it with
 *    the system prompt still up, and after the unlock the screen went to its
 *    returnTo, away from the share.
 *
 * The share view is public and needs no unlock, so the link goes first:
 * `openShareLink` (share-link.ts, `createShareLinkOpener` in @reborn/platform,
 * unit-tested there) raises `shareLinkOpening` while the link is on its way and
 * issues the navigation again when another one replaced it. The app is locked
 * as before; only the navigation to the lock screen waits.
 *
 * The cold start needed one more step (2026-12-18, Pixel, re/task 1.1.3): the
 * start route redirects to the lock screen before the root layout mounts, so
 * the system unlock prompt was up before the app had asked the system for the
 * link that started it, and the shared task opened under the prompt. A phone
 * app now counts a link as on its way from the first moment
 * (`awaitsLaunchLink`) until the system has answered (`launchLinkFrom`), the
 * lock screen calls its prompt only once no link is on its way
 * (`shareLinkIdle`), and the splash stays over the lock screen meanwhile.
 *
 * Source assertions, like share-link-cold-start next to it: the layouts are
 * impractical to mount in Node.
 */
const layout = readFileSync(resolve(__dirname, '../routes/+layout.svelte'), 'utf-8');
const appLayout = readFileSync(resolve(__dirname, '../routes/(app)/+layout.svelte'), 'utf-8');
const settingsLayout = readFileSync(
	resolve(__dirname, '../routes/settings/+layout.svelte'),
	'utf-8'
);
const appLockPage = readFileSync(
	resolve(__dirname, '../routes/auth/applock/+page.svelte'),
	'utf-8'
);
const shareLink = readFileSync(resolve(__dirname, 'services/share-link.ts'), 'utf-8');

/** `source` from `start` to the first `end` after it. */
function between(source: string, start: string, end: string): string {
	const from = source.indexOf(start);
	if (from === -1) return '';
	const to = source.indexOf(end, from + start.length);
	return to === -1 ? '' : source.slice(from, to);
}

/** The auth guard effect of a layout: from the redirect flag to the end of the effect. */
function guardOf(source: string): string {
	const flag = source.indexOf('let isAuthRedirecting = $state(false);');
	if (flag === -1) return '';
	return between(source.slice(flag), '$effect(() => {', '\n\t});');
}

describe('re/task share link against the lock redirects (regression)', () => {
	it('opens an inbound share link through openShareLink', () => {
		const handler = between(layout, 'offDeepLink = platform.deepLinks.onOpen(', '\n\t\t\t});');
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
		const mount = between(appLockPage, 'onMount(() => {', '\n\t});');
		expect(mount).toMatch(/void promptOnArrival\(\);/);
		expect(mount).not.toMatch(/runUnlock\(/);
		const arrival = between(appLockPage, 'async function promptOnArrival() {', '\n\t}');
		const wait = arrival.indexOf('await shareLinkIdle();');
		const gone = arrival.indexOf('if (!onScreen) return;');
		const prompt = arrival.indexOf('void runUnlock();');
		expect(wait).toBeGreaterThan(-1);
		expect(gone).toBeGreaterThan(wait);
		expect(prompt).toBeGreaterThan(gone);
	});

	it('keeps the splash over the lock screen while a link is on its way to a locked app', () => {
		const splash = between(layout, 'if (!__REBORN_NATIVE__) return;', '\n\t});');
		expect(splash).toMatch(/const waitsForShareLink = \$shareLinkOpening && !\$session\?\.hasE2E;/);
		expect(splash).toMatch(
			/if \(isPublicShareRoute \|\| \(\(\$session\?\.isInitialized \|\| initTimeout\) && !waitsForShareLink\)\) \{\s*void hideNativeSplash\(\);/
		);
	});

	it('locks on resume but leaves a share, and a link on its way, on screen', () => {
		const resumeLock = between(layout, 'if (shouldLockOnResume()) {', '\n\t\t\t\t}');
		const lock = resumeLock.indexOf('lockNow();');
		const condition = resumeLock.indexOf('if (!isPublicShareRoute && !$shareLinkOpening) {');
		const navigate = resumeLock.indexOf('void goto(`/auth/applock?returnTo=');
		expect(lock).toBeGreaterThan(-1);
		expect(condition).toBeGreaterThan(lock);
		expect(navigate).toBeGreaterThan(condition);
		expect(resumeLock.match(/goto\(/g)).toHaveLength(1);
	});

	it.each([
		['(app)', appLayout],
		['settings', settingsLayout]
	])('holds the %s guard redirects while a share link is on its way', (_name, source) => {
		const guard = guardOf(source);
		const hold = guard.indexOf('if ($shareLinkOpening) return;');
		const firstRedirect = guard.indexOf('goto(');
		expect(hold).toBeGreaterThan(-1);
		expect(firstRedirect).toBeGreaterThan(hold);
	});

	it('keeps the lock screen from leaving a share that replaced it', () => {
		expect(appLockPage).toMatch(/onDestroy\(\(\) => \{\s*onScreen = false;\s*\}\);/);
		const unlocked = between(appLockPage, 'if (result.ok) {', '\n\t\t\t}');
		const gone = unlocked.indexOf('if (!onScreen) return;');
		const navigate = unlocked.indexOf('await goto(returnTo);');
		expect(gone).toBeGreaterThan(-1);
		expect(navigate).toBeGreaterThan(gone);
	});
});
