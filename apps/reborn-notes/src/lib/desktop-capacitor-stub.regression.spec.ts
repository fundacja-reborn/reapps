import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

/**
 * Regression: the desktop bundle stopped linking (2026-12-18, found when the
 * Mac App Store package of re/task 1.1.4 was built).
 *
 * The desktop (Tauri) build aliases `@capacitor/core` to
 * `platform/desktop-capacitor-stub.ts`, which exports only the names the
 * desktop module graph links. The screen privacy bridge of
 * @reborn/platform/native (it hides the recents preview on Android) imported
 * `Capacitor` next to `registerPlugin`. The stub had no such export, so
 * `vite build` of the desktop bundle failed with "not exported", in both apps,
 * from v0.66.4 on. CI builds the web bundle only, so nothing reported it until
 * the store build.
 *
 * The bundler checks a static named import when it links the module, whether
 * or not the code runs on desktop. So every name our own sources import
 * statically from `@capacitor/core` has to be exported by the stub. A dynamic
 * `import('@capacitor/core')` is not checked by the linker and is left out
 * here; so are type-only imports, which the compiler erases.
 */
const REPO = resolve(__dirname, '../../../..');
const APP_SRC = resolve(__dirname, '..');
const PACKAGES = join(REPO, 'packages');
const stub = readFileSync(resolve(__dirname, 'platform/desktop-capacitor-stub.ts'), 'utf-8');

const STATIC_IMPORT = /import\s+(type\s+)?\{([^}]*)\}\s+from\s+['"]@capacitor\/core['"]/g;
const STUB_EXPORT = /export\s+(?:function|class|const)\s+([A-Za-z_$][\w$]*)/g;

/** `.ts` / `.svelte` sources under a directory, specs excluded. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (/\.(ts|svelte)$/.test(name) && !/\.(spec|test)\.ts$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

/** The app's sources and those of every workspace package it can link. */
function scannedFiles(): string[] {
  const packageDirs = readdirSync(PACKAGES)
    .map((name) => join(PACKAGES, name, 'src'))
    .filter((dir) => existsSync(dir));
  return [APP_SRC, ...packageDirs].flatMap(sourceFiles);
}

/** Names imported statically (as values) from `@capacitor/core`, per file. */
function staticCoreImports(): { name: string; file: string }[] {
  const found: { name: string; file: string }[] = [];
  for (const path of scannedFiles()) {
    const source = readFileSync(path, 'utf-8');
    for (const match of source.matchAll(STATIC_IMPORT)) {
      if (match[1]) continue;
      for (const part of match[2].split(',')) {
        const spec = part.trim();
        if (!spec || spec.startsWith('type ')) continue;
        found.push({ name: spec.split(' as ')[0].trim(), file: relative(REPO, path) });
      }
    }
  }
  return found;
}

describe('desktop stub of @capacitor/core', () => {
  const imports = staticCoreImports();
  const exported = new Set([...stub.matchAll(STUB_EXPORT)].map((match) => match[1]));

  it('finds the static imports of the Capacitor bridges', () => {
    // The bridges import `registerPlugin` statically (boot-wedge rule): an
    // empty list would mean the scan looks in the wrong place.
    expect(imports.map((entry) => entry.name)).toContain('registerPlugin');
    expect(imports.some((entry) => entry.file.startsWith('packages/platform/'))).toBe(true);
  });

  it('exports every name our sources import statically from @capacitor/core', () => {
    const missing = imports.filter((entry) => !exported.has(entry.name));
    expect(missing).toEqual([]);
  });

  it('still throws when the desktop shell calls into Capacitor', () => {
    expect(stub).toContain("throw new Error('Capacitor is not part of the desktop shell')");
  });
});
