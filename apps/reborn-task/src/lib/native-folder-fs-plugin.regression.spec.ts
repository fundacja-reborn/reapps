/**
 * FolderFs is app-local native code (Java on Android, Swift on iOS), not an
 * npm package: each phone shell carries its own copy. re/task got the plugin
 * with the automated backup, which writes encrypted files into a folder the
 * user picked; re/notes had it first (folder sync and the same backup).
 *
 * Two copies of code that decides what the app may read and write outside its
 * sandbox must not drift apart, so this spec fails when the re/task copy
 * differs from the re/notes one in anything but:
 *
 *  1. the `package` line (Java);
 *  2. the class comment above the plugin class, which says what each app
 *     uses the plugin for.
 *
 * It also pins that both re/task shells register the plugin, and that the
 * native side answers the methods of the JS contract (`FolderFsPlugin` in
 * `native-folder-fs.ts`). The native code runs on a device only, so these are
 * source assertions.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Paths from `__dirname`: this app's tests run in a DOM environment, where
// `import.meta.url` is not a file: URL.
const repoRoot = resolve(__dirname, '../../../..');
const read = (path: string): string => readFileSync(resolve(repoRoot, path), 'utf-8');

const NOTES_ANDROID = 'apps/reborn-notes/android/app/src/main/java/eu/reapps/notes';
const TASK_ANDROID = 'apps/reborn-task/android/app/src/main/java/eu/reapps/task';
const NOTES_IOS = 'apps/reborn-notes/ios/App/App';
const TASK_IOS = 'apps/reborn-task/ios/App/App';

/** The first line of the plugin class on each platform (after its comment). */
const JAVA_CLASS_START = '@CapacitorPlugin(name = "FolderFs")';
const SWIFT_CLASS_START = '@objc(FolderFsPlugin)';

/** The methods of the JS contract, in the order the Swift plugin lists them. */
const CONTRACT_METHODS = [
	'pickDirectory',
	'listFiles',
	'readFile',
	'isSameDirectory',
	'writeFile',
	'deleteFile',
	'releaseDirectory'
];

/**
 * What the Android plugin answers on top of the contract: the folder's path
 * for display. iOS gives the app no such path, so the Swift plugin has no
 * such method and the app never asks it (`folderFsDescribesDirectories`).
 */
const ANDROID_ONLY_METHODS = ['describeDirectory'];

/**
 * `source` without the comment block that ends right above `classStart`.
 * Throws when there is no such block, so a moved or missing class comment
 * cannot turn the comparison below into a comparison of nothing.
 */
function withoutClassComment(source: string, classStart: string): string {
	const classAt = source.indexOf(classStart);
	if (classAt === -1) throw new Error(`no "${classStart}" in the plugin source`);
	const commentAt = source.lastIndexOf('/**', classAt);
	const commentEnd = source.indexOf('*/', commentAt);
	if (commentAt === -1 || commentEnd === -1 || source.slice(commentEnd + 2, classAt).trim() !== '') {
		throw new Error(`no class comment right above "${classStart}"`);
	}
	return source.slice(0, commentAt) + source.slice(classAt);
}

/** The Java plugin with the two allowed differences taken out. */
function comparableJava(source: string): string {
	return withoutClassComment(source, JAVA_CLASS_START).replace(
		/^package eu\.reapps\.(?:notes|task);$/m,
		'package eu.reapps.APP;'
	);
}

describe('re/task FolderFs plugin: the same native code as re/notes (regression)', () => {
	it('Android: differs only in the package line and the class comment', () => {
		const notes = read(`${NOTES_ANDROID}/FolderFsPlugin.java`);
		const task = read(`${TASK_ANDROID}/FolderFsPlugin.java`);
		expect(task).toMatch(/^package eu\.reapps\.task;$/m);
		expect(comparableJava(task)).toBe(comparableJava(notes));
	});

	it('iOS: differs only in the class comment', () => {
		const notes = read(`${NOTES_IOS}/FolderFsPlugin.swift`);
		const task = read(`${TASK_IOS}/FolderFsPlugin.swift`);
		expect(withoutClassComment(task, SWIFT_CLASS_START)).toBe(
			withoutClassComment(notes, SWIFT_CLASS_START)
		);
	});
});

describe('re/task FolderFs plugin: wired into both phone shells', () => {
	it('Android registers it before the bridge starts', () => {
		const activity = read(`${TASK_ANDROID}/MainActivity.java`);
		const registered = activity.indexOf('registerPlugin(FolderFsPlugin.class);');
		const bridgeStart = activity.indexOf('super.onCreate(savedInstanceState);');
		expect(registered).toBeGreaterThan(-1);
		expect(bridgeStart).toBeGreaterThan(-1);
		// After super.onCreate the bridge is built and the plugin is unknown to it.
		expect(registered).toBeLessThan(bridgeStart);
	});

	it('iOS registers it once the bridge is ready', () => {
		const controller = read(`${TASK_IOS}/MainViewController.swift`);
		expect(controller).toMatch(
			/override open func capacitorDidLoad\(\) \{\s+bridge\?\.registerPluginInstance\(FolderFsPlugin\(\)\)\s+\}/
		);
	});

	it('the Xcode project compiles the Swift file into the app', () => {
		const project = read('apps/reborn-task/ios/App/App.xcodeproj/project.pbxproj');
		const sources =
			/\/\* Sources \*\/ = \{\s+isa = PBXSourcesBuildPhase;([\s\S]*?)\n\t\t\};/.exec(project)?.[1] ??
			'';
		expect(sources).toContain('/* FolderFsPlugin.swift in Sources */');
		expect(project).toMatch(
			/\/\* FolderFsPlugin\.swift \*\/ = \{isa = PBXFileReference; lastKnownFileType = sourcecode\.swift; path = FolderFsPlugin\.swift;/
		);
	});
});

describe('re/task FolderFs plugin: the native side of the JS contract', () => {
	const java = read(`${TASK_ANDROID}/FolderFsPlugin.java`);
	const swift = read(`${TASK_IOS}/FolderFsPlugin.swift`);

	it('is named "FolderFs" on both platforms', () => {
		expect(java).toContain(JAVA_CLASS_START);
		expect(swift).toContain('public let jsName = "FolderFs"');
	});

	it('answers every method of the contract on both platforms', () => {
		const javaMethods = [...java.matchAll(/@PluginMethod\s+public void (\w+)\(PluginCall call\)/g)].map(
			(m) => m[1]
		);
		const swiftMethods = [...swift.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map((m) => m[1]);
		expect([...javaMethods].sort()).toEqual([...CONTRACT_METHODS, ...ANDROID_ONLY_METHODS].sort());
		expect(swiftMethods).toEqual(CONTRACT_METHODS);
		// A method listed for the bridge but not implemented would reject at run time.
		for (const method of CONTRACT_METHODS) {
			expect(swift, method).toContain(`@objc func ${method}(_ call: CAPPluginCall)`);
		}
	});

	it('Android names a folder that is gone instead of quoting the provider', () => {
		// The automated backup words FOLDER_NOT_FOUND itself ("the folder is
		// gone, choose it again"); any other code shows the raw native message.
		// Every failure of a folder operation asks whether the folder still
		// exists before it settles on its own code.
		for (const [what, code] of [
			['Failed to list folder', 'RESOLVE_FAILED'],
			['Failed to read file', 'READ_FAILED'],
			['Failed to write file', 'WRITE_FAILED'],
			['Failed to delete file', 'DELETE_FAILED']
		]) {
			expect(java, what).toContain(`rejectFolderFailure(call, bookmark, "${what}", "${code}", e);`);
		}
		expect(java).toMatch(
			/private void rejectFolderFailure\([\s\S]*?if \(isFolderGone\(bookmark\)\) \{\s+call\.reject\("The linked folder no longer exists", "FOLDER_NOT_FOUND"\);\s+return;/
		);
	});

	it('Android reads a folder path only from ids of the system storage provider', () => {
		// Ids of other providers (cloud drives) are opaque: no path, the name is shown.
		expect(java).toMatch(
			/private String displayPathOfTree\(Uri treeUri\) \{\s+if \(!EXTERNAL_STORAGE_AUTHORITY\.equals\(treeUri\.getAuthority\(\)\)\) \{\s+return null;/
		);
		expect(java).toContain('EXTERNAL_STORAGE_AUTHORITY = "com.android.externalstorage.documents";');
		// A path that leads nowhere is never shown.
		expect(java).toMatch(
			/public void describeDirectory\(PluginCall call\) \{[\s\S]*?if \(!treeRootExists\(treeUri\)\) \{\s+call\.reject\("The linked folder no longer exists", "FOLDER_NOT_FOUND"\);/
		);
	});

	it('Android keeps the WRITE grant to a folder picked with write: true', () => {
		// Persisted and released modes come from the `write` option of the call,
		// never from the flags the system picker hands back.
		const grants = [
			...java.matchAll(
				/int grantFlags = Intent\.FLAG_GRANT_READ_URI_PERMISSION;\s+if \(write\) \{\s+grantFlags \|= Intent\.FLAG_GRANT_WRITE_URI_PERMISSION;\s+\}/g
			)
		];
		// Once where the grant is taken (the pick), once where it is released.
		expect(grants).toHaveLength(2);
		// The only take and the only release, each with those modes.
		const code = withoutClassComment(java, JAVA_CLASS_START);
		expect(code.match(/PersistableUriPermission\(/g)).toHaveLength(2);
		expect(java).toContain('.takePersistableUriPermission(treeUri, grantFlags);');
		expect(java).toContain('.releasePersistableUriPermission(Uri.parse(bookmark), grantFlags);');
	});
});
