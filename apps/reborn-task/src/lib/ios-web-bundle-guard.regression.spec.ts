/**
 * The iOS shell carries the web app inside the package: `cap sync ios` copies
 * the native build into `ios/App/App/public` (gitignored), and Xcode archives
 * whatever is there. An Archive without a fresh sync ships the previous
 * frontend under the new version number (re/notes 1.3.3 build 12,
 * 2026-12-13).
 *
 * The guard is a build phase of the Xcode project ("Check web bundle
 * version") that runs `scripts/check-ios-web-bundle.sh`: a Release build
 * (Archive) stops when the bundle's version differs from this app's
 * `package.json`. This spec pins that the re/task project still runs the
 * script before anything else; what the script does is pinned by the re/notes
 * spec of the same name.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT_FROM_REPO_ROOT = 'scripts/check-ios-web-bundle.sh';
const PHASE_NAME = 'Check web bundle version';

// Paths from `__dirname`: this app's tests run in a DOM environment, where
// `import.meta.url` is not a file: URL.
const repoRoot = resolve(__dirname, '../../../..');
/** `$SRCROOT` of the Xcode project: the folder that holds `App.xcodeproj`. */
const srcRoot = resolve(__dirname, '../../ios/App');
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
