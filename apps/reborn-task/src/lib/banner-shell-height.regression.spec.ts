import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression: a banner above the app pushed the app off the screen.
 *
 * The session banner ("Session expired", "This account was deleted") and the
 * update-pause banner sit in normal flow above the app shell, and the shell was
 * exactly one viewport tall. With a banner on screen the page grew by the
 * banner's height: on a phone the bottom of the icon rail (the avatar menu with
 * "Logout") went below the fold, and in the wide layout the sidebar, which is
 * fixed to the viewport, had its top row under the banner. Seen on the Android
 * emulator on 2026-12-26 (page 996 px tall on a 914 px screen).
 *
 * re/notes solved the same thing earlier: the root layout measures the banner
 * stack and exposes it as --rn-banner-h, and the viewport-height containers
 * subtract it. The shared settings layout already reads that name. Mounting the
 * layouts needs the stores, IndexedDB and $app, so this pins the wiring in the
 * source.
 */
const routes = resolve(__dirname, '../routes');
const root = readFileSync(resolve(routes, '+layout.svelte'), 'utf-8');
const shell = readFileSync(resolve(routes, '(app)/+layout.svelte'), 'utf-8');
const rail = readFileSync(resolve(__dirname, 'components/layout/IconNav.svelte'), 'utf-8');

describe('re/task - banners above the app do not push it off screen (regression)', () => {
	it('the root layout measures the banners and hands the height to the app', () => {
		expect(root).toContain('let bannerStackHeight = $state(0);');
		expect(root).toContain('style="--rn-banner-h: {bannerStackHeight}px"');

		const start = root.indexOf('<div bind:clientHeight={bannerStackHeight}>');
		expect(start).toBeGreaterThan(-1);
		const measured = root.slice(start, root.indexOf('</div>', start));
		// Both banners are inside the measured element: one left outside would
		// take room the shell does not know about.
		expect(measured).toContain('<UpdatePausedBanner />');
		expect(measured).toContain('<SessionExpiredBanner');
	});

	it('the wrapper around the app is not a full viewport on top of the banners', () => {
		expect(root).toContain('min-h-[calc(100vh-var(--rn-banner-h,0px))]');
		expect(root).not.toContain('min-h-screen');
	});

	it('the phone shell subtracts the banners from its height', () => {
		expect(shell).toContain('relative h-[calc(100dvh-var(--rn-banner-h,0px))] overflow-hidden');
		expect(shell).not.toContain('h-[100dvh]');
	});

	it('the wide shell subtracts them too and moves the fixed sidebar below them', () => {
		expect(shell).toContain('height: calc(100vh - var(--rn-banner-h, 0px));');
		expect(shell).not.toContain('height: 100vh;');

		const start = shell.indexOf('<Sidebar\n');
		expect(start).toBeGreaterThan(-1);
		const tag = shell.slice(start, shell.indexOf('>', start));
		expect(tag).toContain('top-[var(--rn-banner-h,0px)]');
		expect(tag).toContain('h-auto');
	});

	it('the icon rail scrolls when the shortened shell cannot hold it', () => {
		// A phone in landscape is about 411 px tall. Under a banner the shell
		// keeps about 350 px and the rail needs more, even with its buttons
		// shrunk: the avatar menu, the last entry, was cut in half below the
		// screen (Android emulator, 2026-12-26). The shell clips, so the rail
		// has to scroll on its own.
		const start = rail.indexOf('<nav\n', rail.indexOf('Vertical mode'));
		expect(start).toBeGreaterThan(-1);
		const tag = rail.slice(start, rail.indexOf('>', start));
		expect(tag).toContain('flex-col');
		expect(tag).toContain('overflow-y-auto');
	});
});
