/**
 * What the page may call in the desktop shell is spread over four places that
 * only meet when the shell is built: the commands registered in
 * `src-tauri/src/lib.rs` (`generate_handler!`: re/task's own and those of the
 * shared crate in `packages/desktop-shell`), the same list declared to the ACL in
 * `src-tauri/build.rs`, the permissions granted in
 * `src-tauri/capabilities/default.json`, and the calls in this app's code and
 * in the parts of the shared desktop module it uses
 * (`@reborn/platform/desktop`: a file whose exports the app does not import
 * adds no command). A
 * command missing from one of them is refused at runtime (a broken feature
 * that only a smoke test would show), and a permission nothing uses is surface
 * for nothing. The Rust tests that check the ACL itself
 * (`src-tauri/src/capability_tests.rs`) run in CI only when the shell
 * changes (`.github/workflows/desktop-shell.yml`, on macOS), so the lists are
 * compared here as well, on every change of the app.
 *
 * The capabilities are also pinned as a whole: widening what the page may
 * call (another core API, another plugin, another HTTP origin) has to change
 * this spec too, so it shows up in review. HTTP to the API is one capability
 * per build (`http-local` for development, `http-production` for the Mac App
 * Store), selected by `app > security > capabilities` of the build's config;
 * each must name exactly the API origin its web build talks to, and every hop
 * of a redirect is checked against it too (`plugins > http > scopeRedirects`):
 * without that, a redirect from the API would carry the request, its body
 * included, to wherever it points.
 *
 * The build variants (`tauri.conf.json` = development, overlays
 * `tauri.appstore.conf.json` and `tauri.dev-sandbox.conf.json`) and their
 * entitlements are pinned here too: the store build's sandbox, keychain group
 * and bundle identifier must agree, or the shipped app loses its keychain.
 * The folder of the automated backup needs security-scoped bookmarks, as the
 * linked folders of re/notes do.
 * So is the name macOS shows (Finder, Dock, menu bar), which comes from an
 * `InfoPlist.strings` in the folder of every app language.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SUPPORTED_LOCALES } from '@reborn/i18n/config';
import { describe, expect, it } from 'vitest';

// Paths from `__dirname`: this app's tests run in a DOM environment, where
// `import.meta.url` is not a file: URL.
const srcTauri = resolve(__dirname, '../../../src-tauri');
const appSrc = resolve(__dirname, '../..');
/** The shared desktop module of `@reborn/platform` (`./desktop`). */
const sharedDesktopSrc = resolve(__dirname, '../../../../../packages/platform/src/desktop');
/** The shared Rust crate of the desktop shells. */
const sharedShellSrc = resolve(__dirname, '../../../../../packages/desktop-shell/src');

function readShellFile(path: string): string {
	return readFileSync(resolve(srcTauri, path), 'utf8');
}

/** The string items of a Rust `&[ ... ]` slice that follows `marker`. */
function rustStringList(source: string, marker: string): string[] {
	const start = source.indexOf(marker);
	expect(start, `${marker} not found`).toBeGreaterThanOrEqual(0);
	const block = /&\[([\s\S]*?)\];/.exec(source.slice(start))?.[1] ?? '';
	return [...block.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
}

/** Command names registered in `generate_handler![ ... ]` (last path segment). */
function handlerCommands(): string[] {
	const block = /generate_handler!\[([\s\S]*?)\]/.exec(readShellFile('src/lib.rs'))?.[1] ?? '';
	return block
		.split(',')
		.map((path) => path.trim().split('::').pop() ?? '')
		.filter(Boolean);
}

/** The permission Tauri generates for an app command: `allow-` + kebab case. */
function allowPermission(command: string): string {
	return `allow-${command.replaceAll('_', '-')}`;
}

/** The source files (no specs) under `dir`, as paths relative to it. */
function sourceFiles(dir: string): string[] {
	return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(
		(file) => /\.(ts|svelte)$/.test(file) && !/\.(spec|test)\.ts$/.test(file)
	);
}

/** `invokeDesktop` / `invokeDesktopDialog` from the shared bridge. */
const CALL_SITE =
	/\b(?:invokeDesktop|invokeDesktopDialog)\s*(?:<[^()]*?>)?\(\s*'([a-z][a-z0-9_]*)'/g;

/**
 * The same in the shared desktop module, where `folder-fs.ts` sends its
 * commands through `call`, its error-mapping wrapper around the bridge.
 */
const SHARED_CALL_SITE =
	/\b(?:invokeDesktop|invokeDesktopDialog|call)\s*(?:<[^()]*?>)?\(\s*'([a-z][a-z0-9_]*)'/g;

/** The command names `source` passes to the shell. */
function commandsIn(source: string, callSite: RegExp = CALL_SITE): string[] {
	return [...source.matchAll(callSite)].map((match) => match[1]);
}

/**
 * What the shared folder bridge (`createDesktopFolderFs`) can send and this
 * app never does: re/task links one folder, for the automated backup, so
 * nothing compares two linked folders (the folder sync of re/notes does). The
 * shell does not register the command (least privilege; `capability_tests.rs`
 * checks that the page is refused it), so the app's code must not call the
 * bridge method behind it. Each command with the call that would send it.
 */
const NOT_CALLED_HERE: Record<string, RegExp> = {
	folder_fs_is_same_directory: /\.isSameDirectory\s*\(/
};

/**
 * The names this app takes from `@reborn/platform/desktop`: static imports,
 * re-exports and destructured dynamic imports.
 */
function importedFromSharedDesktop(): Set<string> {
	const names = new Set<string>();
	const fromEntry =
		/(?:import|export)\s*(?:type\s*)?\{([^{}]*)\}\s*from\s*'@reborn\/platform\/desktop'|\{([^{}]*)\}\s*=\s*await\s+import\(\s*'@reborn\/platform\/desktop'\s*\)/g;
	for (const file of sourceFiles(appSrc)) {
		const source = readFileSync(resolve(appSrc, file), 'utf8');
		for (const match of source.matchAll(fromEntry)) {
			for (const item of (match[1] ?? match[2]).split(',')) {
				const name = item
					.trim()
					.replace(/^type\s+/, '')
					.split(/\s+as\s+/)[0];
				if (name) names.add(name);
			}
		}
	}
	return names;
}

/**
 * True when the app takes `@reborn/platform/desktop` as a whole somewhere: a
 * namespace import, or an `import()` whose result is not destructured (the
 * module handed to shared code, e.g. the backup reminders of `@reborn/backup`).
 * Which exports are used is then not visible here, so every file of the
 * shared module counts.
 */
function takesWholeSharedDesktop(): boolean {
	const whole =
		/import\s*\*\s*as\s+\w+\s+from\s*'@reborn\/platform\/desktop'|(?<!\}\s*=\s*await\s+)import\(\s*'@reborn\/platform\/desktop'\s*\)/;
	return sourceFiles(appSrc).some((file) =>
		whole.test(readFileSync(resolve(appSrc, file), 'utf8'))
	);
}

/** The value names a shared desktop file exports (functions, constants, classes). */
function exportedNames(source: string): string[] {
	return [...source.matchAll(/^export\s+(?:async\s+)?(?:function|const|class)\s+(\w+)/gm)].map(
		(match) => match[1]
	);
}

/**
 * Every command name the page passes to the shell: in this app's code and in
 * the files of the shared desktop module whose exports the app imports (all
 * of them when the app takes the module as a whole). The shared files depend
 * on nothing but the bridge, so an unused one adds no command.
 */
function invokedCommands(): string[] {
	const found = new Set<string>();
	for (const file of sourceFiles(appSrc)) {
		for (const command of commandsIn(readFileSync(resolve(appSrc, file), 'utf8'))) {
			found.add(command);
		}
	}
	const imported = importedFromSharedDesktop();
	const whole = takesWholeSharedDesktop();
	for (const file of sourceFiles(sharedDesktopSrc)) {
		const source = readFileSync(resolve(sharedDesktopSrc, file), 'utf8');
		if (!whole && !exportedNames(source).some((name) => imported.has(name))) continue;
		for (const command of commandsIn(source, SHARED_CALL_SITE)) found.add(command);
	}
	for (const command of Object.keys(NOT_CALLED_HERE)) found.delete(command);
	return [...found];
}

function readSharedShellFile(path: string): string {
	return readFileSync(resolve(sharedShellSrc, path), 'utf8');
}

interface Capability {
	identifier: string;
	windows: string[];
	local?: boolean;
	remote?: unknown;
	webviews?: unknown;
	platforms?: unknown;
	permissions: (string | { identifier: string; allow?: unknown; deny?: unknown })[];
}

function readCapability(name: string): Capability {
	return JSON.parse(readShellFile(`capabilities/${name}.json`)) as Capability;
}

const capability = readCapability('default');
const declared = rustStringList(readShellFile('build.rs'), 'const APP_COMMANDS');
const sorted = (list: string[]) => [...list].sort();

describe('desktop shell commands', () => {
	it('declares exactly the registered commands to the ACL', () => {
		expect(declared.length).toBeGreaterThan(0);
		expect(sorted(declared)).toEqual(sorted(handlerCommands()));
	});

	it('registers exactly the commands the app calls', () => {
		expect(sorted(invokedCommands())).toEqual(sorted(declared));
	});

	it('leaves out what the shared folder bridge offers and this app never calls', () => {
		for (const [command, bridgeCall] of Object.entries(NOT_CALLED_HERE)) {
			expect(declared).not.toContain(command);
			expect(handlerCommands()).not.toContain(command);
			for (const file of sourceFiles(appSrc)) {
				expect(readFileSync(resolve(appSrc, file), 'utf8'), file).not.toMatch(bridgeCall);
			}
		}
	});

	it('counts the shared module only where the app uses it', () => {
		// A sanity check of the import scan: the platform, storage and
		// notification entry points are in use (task reminders on the Mac), the
		// dialog counter is used only inside the shared module.
		const imported = importedFromSharedDesktop();
		expect(imported.has('createDesktopPlatform')).toBe(true);
		expect(imported.has('createDesktopSecureStorage')).toBe(true);
		expect(imported.has('getDesktopAppInfo')).toBe(true);
		expect(imported.has('getDesktopNotificationPermission')).toBe(true);
		expect(imported.has('onDesktopEvent')).toBe(true);
		expect(imported.has('isShellDialogOpen')).toBe(false);
	});

	it('tests the ACL with the same command list', () => {
		const tested = rustStringList(readShellFile('src/capability_tests.rs'), 'const PAGE_COMMANDS');
		expect(sorted(tested)).toEqual(sorted(declared));
	});
});

describe('desktop shell capability', () => {
	it('has one capability for the page and one HTTP capability per build', () => {
		// tauri-build loads every file in capabilities/; the config of each build
		// selects which of them apply (see the variant tests below).
		const files = readdirSync(resolve(srcTauri, 'capabilities')).filter(
			(name) => !name.startsWith('.')
		);
		expect(sorted(files)).toEqual(['default.json', 'http-local.json', 'http-production.json']);
	});

	it('applies to the main window and the bundled page only', () => {
		const config = readConfig('tauri.conf.json');
		expect(readSharedShellFile('shell.rs')).toContain('pub const MAIN_WINDOW: &str = "main";');
		expect(readShellFile('src/lib.rs')).toContain('shell::open_main_window(');
		expect(config.app?.windows?.map((w) => w.label)).toEqual(['main']);
		for (const name of ['default', 'http-local', 'http-production']) {
			const entry = readCapability(name);
			expect(entry.identifier).toBe(name);
			expect(entry.windows).toEqual(['main']);
			expect(entry.local).not.toBe(false);
			expect(entry.remote).toBeUndefined();
			expect(entry.webviews).toBeUndefined();
		}
	});

	it('grants each app command by its own permission', () => {
		const granted = capability.permissions.filter(
			(p): p is string => typeof p === 'string' && p.startsWith('allow-')
		);
		expect(sorted(granted)).toEqual(sorted(declared.map(allowPermission)));
	});

	it('grants the page nothing else but event listening', () => {
		const rest = capability.permissions.filter(
			(p) => !(typeof p === 'string' && p.startsWith('allow-'))
		);
		expect(rest).toEqual(['core:event:allow-listen', 'core:event:allow-unlisten']);
	});

	it('lets each build reach exactly the API origin of its web build', () => {
		expect(readCapability('http-local').permissions).toEqual([
			{ identifier: 'http:default', allow: [{ url: `${apiBase('build-desktop-local')}/*` }] }
		]);
		expect(readCapability('http-production').permissions).toEqual([
			{ identifier: 'http:default', allow: [{ url: `${apiBase('build-desktop-prod')}/*` }] }
		]);
		expect(apiBase('build-desktop-prod')).toBe('https://reapps.eu/task/api');
	});
});

interface ShellConfig {
	productName?: string;
	identifier?: string;
	app?: {
		windows?: { label: string; create?: boolean }[];
		security?: { capabilities?: unknown[] };
	};
	plugins?: { http?: { scopeRedirects?: boolean } };
	bundle?: {
		macOS?: {
			entitlements?: string;
			minimumSystemVersion?: string;
			files?: Record<string, string>;
		};
	};
}

function readConfig(name: string): ShellConfig {
	return JSON.parse(readShellFile(name)) as ShellConfig;
}

/** `PUBLIC_API_BASE_URL` of an nx target of this app. */
function apiBase(target: string): string {
	const project = JSON.parse(readFileSync(resolve(__dirname, '../../../project.json'), 'utf8')) as {
		targets: Record<string, { options: { command: string } }>;
	};
	const command = project.targets[target]?.options.command ?? '';
	return /\bPUBLIC_API_BASE_URL=(\S+)/.exec(command)?.[1] ?? '';
}

/**
 * The XML without its comments, in one pass from each `<!--` to the next
 * `-->` (an unterminated comment drops the rest). Not a regex replace: what a
 * single replace leaves behind can join into a new `<!--`.
 */
function withoutComments(xml: string): string {
	let text = '';
	let at = 0;
	for (;;) {
		const start = xml.indexOf('<!--', at);
		if (start === -1) return text + xml.slice(at);
		text += xml.slice(at, start);
		const end = xml.indexOf('-->', start + 4);
		if (end === -1) return text;
		at = end + 3;
	}
}

/** Top-level string and array values of an entitlements plist. */
function entitlements(path: string): Record<string, string | string[] | true> {
	const xml = withoutComments(readShellFile(path));
	const entries: Record<string, string | string[] | true> = {};
	for (const match of xml.matchAll(
		/<key>([^<]+)<\/key>\s*(<true\/>|<string>([^<]*)<\/string>|<array>([\s\S]*?)<\/array>)/g
	)) {
		const [, key, raw, text, items] = match;
		entries[key] =
			raw === '<true/>'
				? true
				: text !== undefined
					? text
					: [...(items ?? '').matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
	}
	return entries;
}

/** The entitlements a sandboxed build of `identifier` must carry, no more. */
function sandboxEntitlements(identifier: string) {
	const team = '9ML434R9RK';
	return {
		'com.apple.security.app-sandbox': true,
		'com.apple.security.network.client': true,
		'com.apple.security.files.user-selected.read-write': true,
		'com.apple.security.files.bookmarks.app-scope': true,
		'com.apple.application-identifier': `${team}.${identifier}`,
		'com.apple.developer.team-identifier': team,
		'keychain-access-groups': [`${team}.${identifier}`]
	};
}

describe('desktop shell build variants', () => {
	const base = readConfig('tauri.conf.json');
	const appstore = readConfig('tauri.appstore.conf.json');
	const devSandbox = readConfig('tauri.dev-sandbox.conf.json');

	it('develops under its own identifier against the local stack', () => {
		expect(base.identifier).toBe('eu.reapps.task.dev');
		expect(base.app?.security?.capabilities).toEqual(['default', 'http-local']);
		// No entitlements without a provisioning profile: macOS kills an app that
		// claims keychain-access-groups without one.
		expect(base.bundle?.macOS?.entitlements).toBeUndefined();
		expect(base.bundle?.macOS?.minimumSystemVersion).toBe('14.0');
	});

	it('creates the main window in Rust, where the link policy is attached', () => {
		expect(base.app?.windows?.[0]?.create).toBe(false);
		expect(readSharedShellFile('shell.rs')).toContain('.on_new_window(');
	});

	it('checks every redirect of an API request against the HTTP scope, in every build', () => {
		// The plugin follows redirects and checks only the first URL unless told
		// otherwise; a 307 / 308 from the API to another origin would get the same
		// body again (a refresh token, a login hash). The overlays inherit it.
		// capability_tests.rs reads it with the plugin's own config type.
		expect(base.plugins).toEqual({ http: { scopeRedirects: true } });
		expect(appstore.plugins).toBeUndefined();
		expect(devSandbox.plugins).toBeUndefined();
	});

	it('ships the store build as eu.reapps.task against the production API only', () => {
		expect(appstore.identifier).toBe('eu.reapps.task');
		expect(appstore.app?.security?.capabilities).toEqual(['default', 'http-production']);
		expect(appstore.bundle?.macOS?.entitlements).toBe('macos/appstore.entitlements');
		expect(entitlements('macos/appstore.entitlements')).toEqual(
			sandboxEntitlements('eu.reapps.task')
		);
	});

	it('shows its own name in every app language of each build', () => {
		// Info.plist keeps the file name from productName and asks macOS for the
		// localized one; a language without the strings file shows "re-task".
		expect(readShellFile('Info.plist')).toMatch(/<key>LSHasLocalizedDisplayName<\/key>\s*<true\/>/);
		expect(readShellFile('Info.plist')).not.toContain('<key>CFBundleName</key>');
		const builds = [
			{
				files: base.bundle?.macOS?.files,
				source: 'macos/InfoPlist.dev.strings',
				name: 're/task dev'
			},
			{
				files: appstore.bundle?.macOS?.files,
				source: 'macos/InfoPlist.appstore.strings',
				name: 're/task'
			}
		];
		for (const { files, source, name } of builds) {
			expect(files).toEqual(
				Object.fromEntries(
					SUPPORTED_LOCALES.map((locale) => [`Resources/${locale}.lproj/InfoPlist.strings`, source])
				)
			);
			// The entries after the file's header comment.
			const entries = readShellFile(source).split('*/').pop() ?? '';
			expect(entries.trim().split('\n')).toEqual([
				`"CFBundleName" = "${name}";`,
				`"CFBundleDisplayName" = "${name}";`
			]);
		}
		expect(appstore.productName).toBe('re-task');
		expect(base.productName).toBe('re-task-dev');
		expect(devSandbox.bundle?.macOS?.files).toBeUndefined();
	});

	it('runs the sandboxed development build under the development identifier', () => {
		// Same container and keychain group as the store build would mix a local
		// stack and production in one IndexedDB on the same Mac.
		expect(devSandbox.identifier).toBeUndefined();
		expect(devSandbox.app).toBeUndefined();
		expect(devSandbox.bundle?.macOS?.entitlements).toBe('macos/dev-sandbox.entitlements');
		expect(entitlements('macos/dev-sandbox.entitlements')).toEqual(
			sandboxEntitlements('eu.reapps.task.dev')
		);
	});
});
