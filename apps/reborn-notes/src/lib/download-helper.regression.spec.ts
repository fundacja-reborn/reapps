import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

/**
 * Every file the app saves goes through `downloadBlob` (`utils/download.ts`).
 *
 * A page that builds its own `<a download>` works in the browser and does
 * nothing in the apps: WKWebView ignores the click on a blob URL without an
 * error. That is how "Download as file" for the recovery codes (both security
 * pages) and "Download Markdown" in a shared snapshot were dead buttons on iOS
 * and in the desktop app while the exports next to them worked.
 *
 * Source-level, like the other regression specs here: under vitest the native
 * build flag is the web's `false`, so mounting a page would only ever exercise
 * the path that already worked.
 */

const SRC = resolve(__dirname, '..');
const HELPER = 'lib/utils/download.ts';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (!/\.(svelte|ts)$/.test(name) || /\.(spec|test)\.ts$/.test(name)) return [];
    return [path];
  });
}

describe('saving a file goes through the shared helper', () => {
  it('no page or service builds its own download anchor', () => {
    const offenders = sourceFiles(SRC)
      .map((path) => relative(SRC, path))
      .filter((path) => path !== HELPER)
      .filter((path) => /\.download\s*=/.test(readFileSync(resolve(SRC, path), 'utf-8')));
    expect(offenders).toEqual([]);
  });

  it('the helper hands native builds to the share sheet or "Save as..."', () => {
    const helper = readFileSync(resolve(SRC, HELPER), 'utf-8');
    const native = helper.indexOf('if (__REBORN_NATIVE__)');
    const anchor = helper.indexOf("document.createElement('a')");
    expect(native).toBeGreaterThan(-1);
    expect(anchor).toBeGreaterThan(native);
    expect(helper.slice(native, anchor)).toContain('exportFileNative(blob, filename)');
  });

  it.each([
    'routes/settings/security/recovery-codes/+page.svelte',
    'routes/settings/security/two-factor/+page.svelte',
    'routes/s/[slug]/+page.svelte'
  ])('%s saves through it', (page) => {
    expect(readFileSync(resolve(SRC, page), 'utf-8')).toContain('downloadBlob(');
  });
});
