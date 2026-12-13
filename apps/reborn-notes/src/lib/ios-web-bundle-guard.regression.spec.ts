/**
 * The iOS shell carries the web app inside the package: `cap sync ios` copies
 * the native build into `ios/App/App/public` (gitignored), and Xcode archives
 * whatever is there. re/notes 1.3.3 build 12 was archived without a fresh
 * sync and reached TestFlight with the 0.66.2 frontend under the new version
 * number (2026-12-13); nothing in Xcode showed it.
 *
 * The guard is a build phase of the Xcode project ("Check web bundle
 * version") that runs `scripts/check-ios-web-bundle.sh`: a Release build
 * (Archive) stops when the bundle's version differs from this app's
 * `package.json`, a Debug build warns. This spec pins both halves: that the
 * project still runs the script before anything else, and what the script
 * does. The script is plain `sh` + `sed`, so the second half also runs on
 * Linux in CI. The re/task spec of the same name pins that app's project.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_FROM_REPO_ROOT = 'scripts/check-ios-web-bundle.sh';
const PHASE_NAME = 'Check web bundle version';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
/** `$SRCROOT` of the Xcode project: the folder that holds `App.xcodeproj`. */
const srcRoot = fileURLToPath(new URL('../../ios/App/', import.meta.url));
const scriptPath = join(repoRoot, SCRIPT_FROM_REPO_ROOT);

describe('Xcode project runs the web bundle check', () => {
  const project = readFileSync(join(srcRoot, 'App.xcodeproj/project.pbxproj'), 'utf8');

  it('as the first build phase of the App target', () => {
    const phases = /buildPhases = \(([\s\S]*?)\);/.exec(project)?.[1] ?? '';
    const names = [...phases.matchAll(/\/\* (.+?) \*\//g)].map((m) => m[1]);
    expect(names[0]).toBe(PHASE_NAME);
  });

  it('with a script path that resolves from $SRCROOT to the tracked script', () => {
    const phase =
      /\/\* Check web bundle version \*\/ = \{([\s\S]*?)\n\t\t\};/.exec(project)?.[1] ?? '';
    expect(phase).toContain('isa = PBXShellScriptBuildPhase;');
    // Without this Xcode skips a phase that declares no outputs on incremental builds.
    expect(phase).toContain('alwaysOutOfDate = 1;');

    const relative = /shellScript = "\/bin\/sh \\"\$SRCROOT\/([^"\\]+)\\"\\n";/.exec(phase)?.[1];
    expect(relative, 'shellScript does not call the script from $SRCROOT').toBeDefined();
    const resolved = join(srcRoot, relative ?? '');
    expect(resolved).toBe(scriptPath);
    expect(existsSync(resolved)).toBe(true);
  });
});

describe('check-ios-web-bundle.sh', () => {
  const fixtures: string[] = [];

  afterEach(() => {
    for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A repository-shaped folder with one app; returns its `$SRCROOT`. */
  function fixture(options: { manifest?: string; bundle?: string }): string {
    const root = mkdtempSync(join(tmpdir(), 'ios-bundle-guard-'));
    fixtures.push(root);
    const appDir = join(root, 'apps/demo-app');
    const appSrcRoot = join(appDir, 'ios/App');
    mkdirSync(join(appSrcRoot, 'App/public/_app'), { recursive: true });
    if (options.manifest !== undefined)
      writeFileSync(join(appDir, 'package.json'), options.manifest);
    if (options.bundle !== undefined) {
      writeFileSync(join(appSrcRoot, 'App/public/_app/version.json'), options.bundle);
    }
    return appSrcRoot;
  }

  function run(appSrcRoot: string | undefined, configuration?: string) {
    const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
    if (appSrcRoot !== undefined) env.SRCROOT = appSrcRoot;
    if (configuration !== undefined) env.CONFIGURATION = configuration;
    return spawnSync('/bin/sh', [scriptPath], { env, encoding: 'utf8' });
  }

  const manifest = (version: string) =>
    JSON.stringify({ name: '@reborn-apps/demo-app', version, private: true }, null, 2);
  const bundle = (version: string) => JSON.stringify({ version });

  it('passes when the bundle carries the version of package.json', () => {
    const result = run(
      fixture({ manifest: manifest('0.66.3'), bundle: bundle('0.66.3') }),
      'Release'
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('web bundle 0.66.3 matches apps/demo-app/package.json');
    expect(result.stderr).toBe('');
  });

  it('stops a Release build (Archive) on an older bundle and names the fix', () => {
    const result = run(
      fixture({ manifest: manifest('0.66.3'), bundle: bundle('0.66.2') }),
      'Release'
    );
    expect(result.status).toBe(1);
    // Xcode lists a line that starts with "error: " as a build error.
    expect(result.stderr).toMatch(/^error: /);
    expect(result.stderr).toContain('is 0.66.2');
    expect(result.stderr).toContain('apps/demo-app/package.json is 0.66.3');
    expect(result.stderr).toContain(
      'node scripts/build-native-aab.mjs --app=demo-app --keep-version --ios'
    );
  });

  it('only warns in a Debug build (Run from Xcode)', () => {
    const result = run(
      fixture({ manifest: manifest('0.66.3'), bundle: bundle('0.66.2') }),
      'Debug'
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/^warning: /);
  });

  it('stops a Release build when the project was never synced', () => {
    const result = run(fixture({ manifest: manifest('0.66.3') }), 'Release');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^error: no web bundle/);
  });

  it('stops a Release build when a version cannot be read', () => {
    const noBundleVersion = run(fixture({ manifest: manifest('0.66.3'), bundle: '{}' }), 'Release');
    expect(noBundleVersion.status).toBe(1);
    expect(noBundleVersion.stderr).toMatch(/^error: no version in /);

    const noManifest = run(fixture({ bundle: bundle('0.66.3') }), 'Release');
    expect(noManifest.status).toBe(1);
    expect(noManifest.stderr).toMatch(/^error: no package\.json/);
  });

  it('reads the top-level version of package.json, not a later nested one', () => {
    const nested = JSON.stringify(
      { name: 'demo', version: '0.66.3', config: { version: '9.9.9' } },
      null,
      2
    );
    const result = run(fixture({ manifest: nested, bundle: bundle('0.66.3') }), 'Release');
    expect(result.status).toBe(0);
  });

  it('refuses to run outside an Xcode build phase', () => {
    const result = run(undefined, 'Release');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('SRCROOT is not set');
  });
});
