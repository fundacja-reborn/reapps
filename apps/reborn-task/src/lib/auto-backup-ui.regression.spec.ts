import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The automatic backup of re/task has the UI of re/notes (guideline 71): the
// settings page with three numbered steps and the notice above the sync
// status. These pin what made that UI usable there, so the port keeps it:
// - the toggle stays clickable before the steps are done and says which are
//   missing (it used to be a silent `disabled`, desktop smoke 2026-11-22);
// - trouble is said in the task view with its reason and a fix, not only in
//   Settings as a raw error (2026-11-23);
// - Settings never promise a reminder the system was never asked about.
const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf-8');
const page = read('../routes/settings/backup/+page.svelte');
const hub = read('../routes/settings/+page.svelte');
const footer = read('components/sync/SyncStatusFooter.svelte');
const notice = read('components/sync/BackupAttentionNotice.svelte');

/** Each of `marks` must be in `text`, after the one before. */
function expectInOrder(text: string, marks: string[]): void {
	let last = -1;
	for (const mark of marks) {
		const at = text.indexOf(mark, last + 1);
		expect(at, mark).toBeGreaterThan(last);
		last = at;
	}
}

describe('auto-backup toggle', () => {
	it('keeps the checkbox clickable before the steps are done', () => {
		const toggle = page.slice(
			page.indexOf('checked={cfg.enabled}'),
			page.indexOf('</label>', page.indexOf('checked={cfg.enabled}'))
		);
		expect(toggle).not.toMatch(/\bdisabled=/);
		expect(toggle).toContain('onchange={onToggleChange}');
	});

	it('leaves it off on a click with a step missing and focuses the first missing step', () => {
		const handler = page.slice(
			page.indexOf('async function onToggleChange'),
			page.indexOf('async function finishPhraseStep')
		);
		expectInOrder(handler, [
			'if (!cfg.enabled && !canEnable)',
			'e.currentTarget.checked = false',
			'enableAttempted = true',
			'await tick()',
			'(missingPhraseButton ?? missingFolderButton)?.focus()',
			'return'
		]);
	});

	it('lists the missing steps with their buttons right under the checkbox', () => {
		expectInOrder(page, [
			'onchange={onToggleChange}',
			'{#if enableAttempted}',
			'role="alert"',
			"{$t('backup.enable_missing_title')}",
			'{#if !phraseSet}',
			'onclick={finishPhraseStep}',
			'{#if !cfg.folderBookmark}',
			'onclick={pickFolder}'
		]);
	});

	it('numbers the three steps and marks the done ones', () => {
		expect(page).toContain('{@render stepBadge(1, phraseSet)}');
		expect(page).toContain('{@render stepBadge(2, !!cfg.folderBookmark)}');
		expect(page).toContain('{@render stepBadge(3, cfg.enabled)}');
	});
});

describe('backup settings', () => {
	it('are reachable from the settings list', () => {
		expectInOrder(hub, ["title: $t('backup.hub_title')", "href: '/settings/backup'"]);
	});

	it('say on the web that the backup lives in the app', () => {
		expectInOrder(page, ['{#if !supported}', "{$t('backup.native_only')}", '{:else}']);
		expect(page).toContain('const supported = IS_NATIVE;');
	});

	it('explain a lost or missing folder instead of the raw error', () => {
		expect(page).toContain(
			'backupProblemText(backupProblem(bstate.lastErrorCode), bstate.lastError, $t)'
		);
		expect(page).toContain('values: { error: statusError }');
	});

	it('ask for notifications on a click instead of promising a reminder', () => {
		const prompt = page.slice(page.indexOf("cfg.enabled && reminderPermission === 'prompt'"));
		expect(prompt).toContain('onclick={allowReminders}');
		expect(page).toContain("cfg.enabled && reminderPermission === 'granted'");
	});

	it('answer a click the system did not ask about', () => {
		expect(page).toContain("reminderStillOff = reminderPermission === 'prompt';");
		const prompt = page.slice(page.indexOf("cfg.enabled && reminderPermission === 'prompt'"));
		expect(prompt).toContain("$t('backup.reminder_still_off')");
		expect(prompt).toContain('{#if reminderStillOff && canOpenSystemSettings}');
	});

	it('open the system notification settings where the platform can', () => {
		const denied = page.slice(
			page.indexOf("cfg.enabled && reminderPermission === 'denied'"),
			page.indexOf("cfg.enabled && reminderPermission === 'prompt'")
		);
		expect(denied).toContain('{#if canOpenSystemSettings}');
		expect(denied).toContain('onclick={openSystemNotificationSettings}');
	});

	it('show the time of the last backup in the format from the settings', () => {
		expect(page).toContain('formatSettingsDateTime(');
		expect(page).toContain('isolateInDirection(');
	});

	// "File > Back Up Now" with this page open wrote the file and showed its
	// toast, while "Last backup" kept the time of the run before and the line
	// next to the button the result of an earlier click (2026-12-29).
	it('follow a backup started outside the page', () => {
		expectInOrder(page, [
			'backupRunning.subscribe((running) => {',
			'if (wasRunning && !running && !ownRun) {',
			'bstate = loadAutoBackupState();',
			'nowResult = null;',
			'wasRunning = running;'
		]);
		// The page's own run keeps its result line.
		expectInOrder(page, [
			'async function backupNow() {',
			'ownRun = true;',
			'await backUpNow();',
			'ownRun = false;'
		]);
	});
});

describe('backup notice in the task view', () => {
	it('sits in the sync footer of the native builds', () => {
		expect(footer).toContain('const backupNotice = __REBORN_NATIVE__;');
		expect(footer).toMatch(/\{#if backupNotice\}\s*<BackupAttentionNotice \/>/);
	});

	it('shows the reason, not only that the backup failed', () => {
		expect(notice).toContain('backupProblemText(attention.problem, attention.detail, $t)');
		expect(notice).toContain("$t('backup.attention.no_phrase')");
	});

	it('offers picking the folder again and backing up now', () => {
		expect(notice).toContain('pickBackupFolderAndBackUp()');
		expect(notice).toContain('backUpNow()');
	});
});
