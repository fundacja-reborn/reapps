import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The desktop shell's HTTP transport (`desktop-transport.ts`) must be in place
 * before any other module of the client entry loads, so `hooks.client.ts`
 * imports it first. Installed in the body of `hooks.client.ts`, it came after
 * every imported module: the connectivity probe `$lib/platform` starts while
 * loading went out through WebKit's fetch, CORS refused it, and the re/task Mac app
 * showed "Offline" for up to 30 s after every start (M3 smoke, 2026-12-05).
 */

// Paths from `__dirname`: this app's tests run in a DOM environment.
const hooks = readFileSync(resolve(__dirname, '../../hooks.client.ts'), 'utf8');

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

  it('is installed only by that module', () => {
    expect(hooks).not.toMatch(/installDesktopFetch/);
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
