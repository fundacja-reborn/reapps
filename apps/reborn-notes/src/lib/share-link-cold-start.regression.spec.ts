import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression: a share link that started the native app (cold start) opened the
 * share view and left it on "Loading..." for good. With the app already
 * running the same link opened the note (2026-12-18).
 *
 * The shell boots at its start route; the link arrives a moment later
 * (`platform.deepLinks.onOpen` in the root layout) and navigates to
 * `/s/<slug>` while `init()` is still opening storage and building the note
 * index. The root layout rendered its children only once `appReady` was set,
 * so the share page mounted after that navigation had ended. SvelteKit calls
 * `afterNavigate` callbacks at the end of a navigation, for the components
 * mounted by then - the page registered its callback too late, `loadShare()`
 * never ran and the stage stayed `loading`.
 *
 * Two things hold now:
 *  - the root layout renders the public share view without waiting for the
 *    boot, and tells the route from the page store (it changes with the
 *    navigation), not from the URL the document started on;
 *  - the share page loads on mount as well, so no layout gate can leave it on
 *    "Loading..." again. The same slug and key load once, so a share limited
 *    to one open is not spent twice.
 *
 * The layout and the page pull in IndexedDB, cryptoManager, $app and $env,
 * which are impractical to mount in Node, so these are source assertions that
 * pin the wiring (same approach as initial-sync-trigger in re/task).
 */
const layout = readFileSync(resolve(__dirname, '../routes/+layout.svelte'), 'utf-8');
const sharePage = readFileSync(resolve(__dirname, '../routes/s/[slug]/+page.svelte'), 'utf-8');

/** Source of `const <name> = $derived(...)`. */
function derivedSource(source: string, name: string): string {
  const match = source.match(new RegExp(`const ${name} = \\$derived\\(([\\s\\S]*?)\\);`));
  return match?.[1] ?? '';
}

describe('re/notes share link on a cold start (regression)', () => {
  it('tells the share route from the page store, not from the startup URL', () => {
    const route = derivedSource(layout, 'isPublicShareRoute');
    expect(route).toMatch(/\$page\?\.url\?\.pathname/);
    expect(route).toMatch(/\/s\//);
    expect(route).not.toMatch(/window\.location/);
  });

  it('renders the share view without waiting for the boot', () => {
    const canRender = derivedSource(layout, 'canRender');
    expect(canRender).toMatch(/\bappReady\b/);
    expect(canRender).toMatch(/\binitTimeout\b/);
    expect(canRender).toMatch(/\bisPublicShareRoute\b/);

    // The block that holds the page: the last top-level {#if} above it.
    const aboveChildren = layout.slice(0, layout.indexOf('{@render children()}'));
    const gates = [...aboveChildren.matchAll(/^\{#if ([^}]+)\}/gm)];
    expect(gates.at(-1)?.[1]).toBe('canRender');
  });

  it('drops the native splash on the same condition', () => {
    const start = layout.indexOf('hideNativeSplash()');
    expect(start).toBeGreaterThan(-1);
    const line = layout.slice(layout.lastIndexOf('\n', start), start);
    expect(line).toMatch(/if \(canRender\)/);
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
