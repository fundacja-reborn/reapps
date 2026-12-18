import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression guard for a bug found in re/notes (2026-12-18): a share link that
 * started the native app opened the share view and left it on "Loading..." for
 * good.
 *
 * The shell boots at its start route and the link navigates to `/s/<slug>` a
 * moment later, while the boot is still running. A root layout that holds its
 * children back until the boot is done mounts the share page after that
 * navigation has ended. SvelteKit calls `afterNavigate` callbacks at the end
 * of a navigation, for the components mounted by then, so the page's
 * `loadShare()` never ran.
 *
 * re/task did not have the bug: its root layout already renders the share view
 * at once, telling the route from the page store. This pins that, and the
 * second line of defence shared with re/notes: the share page loads on mount as
 * well. The same slug and key load once, so a share limited to one open is not
 * spent twice.
 *
 * Source assertions, like initial-sync-trigger.regression.spec.ts: the layout
 * and the page are impractical to mount in Node.
 */
const layout = readFileSync(resolve(__dirname, '../routes/+layout.svelte'), 'utf-8');
const sharePage = readFileSync(resolve(__dirname, '../routes/s/[slug]/+page.svelte'), 'utf-8');

describe('re/task share link on a cold start (regression)', () => {
	it('tells the share route from the page store, not from the startup URL', () => {
		const route = layout.match(/const isPublicShareRoute = \$derived\(([\s\S]*?)\);/)?.[1] ?? '';
		expect(route).toMatch(/\$page\?\.url\?\.pathname/);
		expect(route).toMatch(/\/s\//);
		expect(route).not.toMatch(/window\.location/);
	});

	it('renders the share view without waiting for the session', () => {
		// The block that holds the page: the last top-level {#if} above it.
		const aboveChildren = layout.slice(0, layout.indexOf('{@render children()}'));
		const gates = [...aboveChildren.matchAll(/^\{#if ([^}]+)\}/gm)];
		expect(gates.at(-1)?.[1]).toMatch(/\bisPublicShareRoute\b/);
	});

	it('loads the share on mount, not only after a navigation', () => {
		const start = sharePage.indexOf('onMount(() => {');
		expect(start).toBeGreaterThan(-1);
		const mount = sharePage.slice(start, sharePage.indexOf('\n  });', start));
		expect(mount).toMatch(/^\s*loadShare\(\);$/m);

		// A second link over the open view still loads through afterNavigate.
		const nav = sharePage.slice(sharePage.indexOf('afterNavigate(('));
		expect(nav.slice(0, nav.indexOf('\n  });'))).toMatch(/^\s*loadShare\(\);$/m);
	});

	it('loads the same slug and key once (mount and navigation both ask)', () => {
		expect(sharePage).toMatch(
			/if \(loadSeq > 0 && nextSlug === slug && nextKey === fragmentKey\) return;/
		);
	});
});
