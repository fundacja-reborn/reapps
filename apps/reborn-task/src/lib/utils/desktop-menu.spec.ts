/**
 * The desktop menu has its texts in four places that only meet at runtime:
 * the English fallback in the shell - the shared items in
 * `packages/desktop-shell/src/menu.rs` (`COMMON_TEXTS`) and re/task's own in
 * `src-tauri/src/app_menu.rs` (`TEXTS`) - the keys the page sends
 * (`DESKTOP_MENU_KEYS`) and the translations (`desktop.menu.*`, the
 * `tasks/<locale>/desktop.json` namespace). A key added or renamed in one
 * place only would leave a menu item in English, so they are compared here,
 * together with the command and event names shared with the shell.
 *
 * Paths from `__dirname`: this app's tests run in a DOM environment, where
 * `import.meta.url` is not a file: URL.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	canOpenSettingsFrom,
	DESKTOP_MENU_KEYS,
	DESKTOP_MENU_NEW_TASK_EVENT,
	DESKTOP_MENU_SETTINGS_EVENT,
	desktopMenuMessageId,
	desktopMenuTexts,
	isTaskView,
	localizeDesktopMenu,
	onDesktopMenuNewTask,
	onDesktopMenuSettings,
	setNewTaskPending,
	takeNewTaskPending
} from './desktop-menu';

const appMenuSource = readFileSync(
	resolve(__dirname, '../../../src-tauri/src/app_menu.rs'),
	'utf8'
);
const sharedMenuSource = readFileSync(
	resolve(__dirname, '../../../../../packages/desktop-shell/src/menu.rs'),
	'utf8'
);
const enDesktop = JSON.parse(
	readFileSync(
		resolve(__dirname, '../../../../../packages/i18n/src/translations/tasks/en/desktop.json'),
		'utf8'
	)
) as { menu?: Record<string, string> };

/** A Rust `const <name>: &[(&str, &str)] = &[ ... ];` as [key, text] pairs. */
function rustTexts(source: string, name: string): [string, string][] {
	const block = new RegExp(`const ${name}[^=]*=\\s*&\\[([\\s\\S]*?)\\];`).exec(source)?.[1] ?? '';
	return [...block.matchAll(/\("([a-z_]+)",\s*"([^"]*)"\)/g)].map((m) => [m[1], m[2]]);
}

/** The shell's English fallback: re/task's own texts, then the shared ones. */
function rustDefaultTexts(): [string, string][] {
	return [...rustTexts(appMenuSource, 'TEXTS'), ...rustTexts(sharedMenuSource, 'COMMON_TEXTS')];
}

describe('desktop menu contract', () => {
	it('sends exactly the keys the shell knows', () => {
		const appKeys = rustTexts(appMenuSource, 'TEXTS').map(([key]) => key);
		const sharedKeys = rustTexts(sharedMenuSource, 'COMMON_TEXTS').map(([key]) => key);
		expect(appKeys.length).toBeGreaterThan(0);
		expect(sharedKeys.length).toBeGreaterThan(0);
		expect([...DESKTOP_MENU_KEYS]).toEqual([...appKeys, ...sharedKeys]);
	});

	it('has an English translation equal to the shell fallback for every key', () => {
		expect(Object.fromEntries(rustDefaultTexts())).toEqual(enDesktop.menu);
	});

	it('shares the command and event names with the shell', () => {
		expect(sharedMenuSource).toContain('pub fn desktop_menu_localize(');
		expect(sharedMenuSource).toContain(
			`pub const OPEN_SETTINGS_EVENT: &str = "${DESKTOP_MENU_SETTINGS_EVENT}";`
		);
		expect(appMenuSource).toContain(
			`pub const NEW_TASK_EVENT: &str = "${DESKTOP_MENU_NEW_TASK_EVENT}";`
		);
	});
});

describe('desktopMenuTexts', () => {
	it('translates every menu key', () => {
		const texts = desktopMenuTexts((id) => `T(${id})`);
		expect(Object.keys(texts)).toEqual([...DESKTOP_MENU_KEYS]);
		expect(texts.new_task).toBe('T(desktop.menu.new_task)');
	});

	it('leaves out a key without a translation', () => {
		const texts = desktopMenuTexts((id) => (id === desktopMenuMessageId('zoom') ? id : 'x'));
		expect(texts).not.toHaveProperty('zoom');
		expect(texts.copy).toBe('x');
	});
});

describe('canOpenSettingsFrom', () => {
	it('acts on the app screens', () => {
		expect(canOpenSettingsFrom('/all', '')).toBe(true);
		expect(canOpenSettingsFrom('/settings', '')).toBe(true);
		expect(canOpenSettingsFrom('/task/lists/abc', '/task')).toBe(true);
	});

	it('not on sign-in, lock or a public share', () => {
		expect(canOpenSettingsFrom('/auth/applock', '')).toBe(false);
		expect(canOpenSettingsFrom('/auth/login', '')).toBe(false);
		expect(canOpenSettingsFrom('/auth/lock', '')).toBe(false);
		expect(canOpenSettingsFrom('/s/abc', '')).toBe(false);
		expect(canOpenSettingsFrom('/task/auth/unlock', '/task')).toBe(false);
	});
});

describe('isTaskView', () => {
	it('is the (app) group only', () => {
		expect(isTaskView('/(app)/all')).toBe(true);
		expect(isTaskView('/(app)/lists/[id]')).toBe(true);
		expect(isTaskView('/(app)/tasks/[id]')).toBe(true);
		expect(isTaskView('/settings')).toBe(false);
		expect(isTaskView('/settings/import-export')).toBe(false);
		expect(isTaskView('/')).toBe(false);
		expect(isTaskView(null)).toBe(false);
		expect(isTaskView(undefined)).toBe(false);
	});
});

describe('new task pending flag', () => {
	it('is read once', () => {
		expect(takeNewTaskPending()).toBe(false);
		setNewTaskPending();
		expect(takeNewTaskPending()).toBe(true);
		expect(takeNewTaskPending()).toBe(false);
	});
});

describe('shell calls', () => {
	const globals = globalThis as { __TAURI__?: unknown };
	let invoke: ReturnType<typeof vi.fn>;
	let listen: ReturnType<typeof vi.fn>;
	let unlisten: ReturnType<typeof vi.fn>;
	let emit: ((event: { payload: unknown }) => void) | undefined;

	beforeEach(() => {
		invoke = vi.fn(async () => null);
		unlisten = vi.fn();
		emit = undefined;
		listen = vi.fn(async (_event: string, handler: (event: { payload: unknown }) => void) => {
			emit = handler;
			return unlisten;
		});
		globals.__TAURI__ = { core: { invoke }, event: { listen } };
	});

	afterEach(() => {
		delete globals.__TAURI__;
	});

	it('sends the translated texts through desktop_menu_localize', async () => {
		await localizeDesktopMenu((id) => (id === 'desktop.menu.new_task' ? 'Nowe zadanie' : id));
		expect(invoke).toHaveBeenCalledWith('desktop_menu_localize', {
			texts: { new_task: 'Nowe zadanie' }
		});
	});

	it('does not reject when the shell refuses', async () => {
		invoke.mockRejectedValueOnce('unknown command');
		await expect(localizeDesktopMenu(() => 'x')).resolves.toBeUndefined();
	});

	it('calls the handler on the Settings event and stops on unsubscribe', async () => {
		const handler = vi.fn();
		const off = onDesktopMenuSettings(handler);
		expect(listen).toHaveBeenCalledWith(DESKTOP_MENU_SETTINGS_EVENT, expect.any(Function));
		await Promise.resolve();

		emit?.({ payload: null });
		expect(handler).toHaveBeenCalledTimes(1);

		off();
		expect(unlisten).toHaveBeenCalledTimes(1);
	});

	it('calls the handler on the New Task event', async () => {
		const handler = vi.fn();
		const off = onDesktopMenuNewTask(handler);
		expect(listen).toHaveBeenCalledWith(DESKTOP_MENU_NEW_TASK_EVENT, expect.any(Function));
		await Promise.resolve();

		emit?.({ payload: null });
		expect(handler).toHaveBeenCalledTimes(1);

		off();
		expect(unlisten).toHaveBeenCalledTimes(1);
	});

	it('is a no-op outside the shell', () => {
		delete globals.__TAURI__;
		const off = onDesktopMenuNewTask(vi.fn());
		expect(() => off()).not.toThrow();
	});
});
