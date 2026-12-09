import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The desktop shell's HTTP transport (`desktop-transport.ts`) must be in place
 * before any module sends a request. Only an import edge orders modules in
 * the built app: imported first by `hooks.client.ts` alone, the transport
 * still ran after the connectivity probe, because the bundler moved
 * `$lib/platform` into a chunk the entry imports, and imported chunks run
 * before the entry's own code. The probe went out through WebKit's fetch,
 * CORS refused it, and the Mac app showed "Offline" for up to 30 s after
 * every start (M3 smoke, 2026-12-05). So each module that sends a request
 * while it loads imports the transport first: the platform module (its probe)
 * and the client entry.
 */

// Paths from `__dirname`: this app's tests run in a DOM environment.
const hooks = readFileSync(resolve(__dirname, '../../hooks.client.ts'), 'utf8');
const platform = readFileSync(resolve(__dirname, 'index.ts'), 'utf8');
const updatePause = readFileSync(resolve(__dirname, 'update-pause-transport.ts'), 'utf8');
const transport = readFileSync(resolve(__dirname, 'desktop-transport.ts'), 'utf8');

/** Module specifiers of the value imports of a file, in order (type-only ones skipped). */
function valueImports(source: string): string[] {
  return [...source.matchAll(/^import\s+(?!type\b)(?:[^'"]*?\bfrom\s+)?['"]([^'"]+)['"]/gm)].map(
    (match) => match[1]
  );
}

describe('desktop transport', () => {
  it('is the first module the client entry loads', () => {
    expect(valueImports(hooks)[0]).toBe('$lib/platform/desktop-transport');
  });

  it('is the first import of the platform module, whose probe starts on load', () => {
    // Not enough from the entry alone: see the doc above.
    expect(valueImports(platform)[0]).toBe('./desktop-transport');
  });

  it('also makes the shell confirm() fail closed, in the desktop build only', () => {
    // The dialog plugin's confirm() returns a Promise, which reads as "yes".
    expect(transport).toMatch(
      /if \(__REBORN_DESKTOP__\) \{[^}]*\binstallDesktopFetch\(\);[^}]*\binstallDesktopConfirmGuard\(\);[^}]*\}/
    );
  });

  it('is installed only by that module', () => {
    expect(hooks).not.toMatch(/installDesktopFetch/);
    expect(platform).not.toMatch(/installDesktopFetch/);
  });

  it('is followed by the update pause in both, which wraps it and imports it first itself', () => {
    // The pause must sit in front of the shell transport (an "update required"
    // build must not reach the server through it), so it loads right after.
    expect(valueImports(hooks)[1]).toBe('$lib/platform/update-pause-transport');
    expect(valueImports(platform)[1]).toBe('./update-pause-transport');
    expect(valueImports(updatePause)[0]).toBe('./desktop-transport');
    expect(hooks).not.toMatch(/installUpdatePause/);
    expect(platform).not.toMatch(/installUpdatePause/);
  });

  it('reads the import list as the bundler does', () => {
    const sample = [
      "import type { A } from 'a';",
      "import 'side-effect';",
      'import {',
      '  B,',
      '  C',
      "} from 'b';",
      "import D from 'd';"
    ].join('\n');
    expect(valueImports(sample)).toEqual(['side-effect', 'b', 'd']);
  });
});
