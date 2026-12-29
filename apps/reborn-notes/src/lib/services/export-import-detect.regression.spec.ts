import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression: only a portable (version 3) backup can be an automatic one, whose
 * key is the recovery phrase - so the hint "type the phrase here" belongs under
 * the password field for version 3 only.
 *
 * Until 2026-12 the same flag also gated a note that a portable import ADDS
 * copies (it regenerated every id). That note is gone: a backup of this account
 * is now restored in place, and what a given file will do is shown, with
 * numbers, in a preview before anything is written. The second block locks
 * that wiring: analysis first, the write only from the confirmed preview.
 *
 * Source-text assertions (no runtime import) keep this independent of the heavy
 * export-import service graph (@reborn/storage, crypto). The behaviour itself
 * is covered by `export-import.backup-restore.integration.spec.ts`.
 */
function read(relative: string): string {
	return readFileSync(resolve(__dirname, relative), 'utf-8');
}

describe('reborn-notes portable-backup detection (regression)', () => {
	it('isPortableBackup matches version 3 only', () => {
		const src = read('./export-import.service.ts');
		expect(src).toMatch(/export function isPortableBackup\(raw: string\): boolean/);
		// v3 is the portable, cross-account, id-regenerating format.
		expect(src).toMatch(/JSON\.parse\(raw\)\.version === 3/);
	});
});

describe('reborn-notes import-export page (regression)', () => {
	const page = read('../../routes/settings/import-export/+page.svelte');

	it('imports the v3 detector', () => {
		expect(page).toMatch(/isPortableBackup/);
	});

	it('flags portable backups from the selected file', () => {
		expect(page).toMatch(/backupIsPortable = isPortableBackup\(raw\)/);
	});

	it('shows the recovery-phrase hint only when the backup is portable', () => {
		expect(page).toMatch(
			/\{#if backupIsPortable\}[\s\S]*?encrypted_prompt_phrase_hint[\s\S]*?\{\/if\}/
		);
	});

	it('no longer warns that a portable import adds copies', () => {
		expect(page).not.toMatch(/import_portable_additive_note/);
	});
});

describe('reborn-notes backup import preview (regression)', () => {
	const page = read('../../routes/settings/import-export/+page.svelte');

	it('analyses the file first and writes nothing at that step', () => {
		const analyze = page.slice(
			page.indexOf('async function analyzeBackup('),
			page.indexOf('async function confirmBackupImport(')
		);
		expect(analyze).toMatch(/backupPlan = await analyzeJsonBackup\(raw, password\)/);
		expect(analyze).toMatch(/backupPreviewOpen = true/);
		expect(analyze).not.toMatch(/\.apply\(/);
	});

	it('runs the import only from the confirmed preview, with the chosen answer', () => {
		// The one call of apply() on the page sits in the confirm handler.
		expect(page.match(/\.apply\(/g)).toHaveLength(1);
		const confirm = page.slice(
			page.indexOf('async function confirmBackupImport('),
			page.indexOf('function dismissBackupPreview(')
		);
		expect(confirm).toMatch(/plan\.apply\(\{ newerLocal: backupNewerPolicy \}/);
		expect(page).toMatch(/onconfirm=\{confirmBackupImport\}/);
	});

	it('forgets the analysed backup when the preview is dismissed', () => {
		const dismiss = page.slice(
			page.indexOf('function dismissBackupPreview('),
			page.indexOf('function cancelBackupImport(')
		);
		expect(dismiss).toMatch(/backupPlan = null/);
		expect(page).toMatch(/oncancel=\{dismissBackupPreview\}/);
	});

	it('starts every preview with "keep the newer versions"', () => {
		expect(page).toMatch(
			/backupPlan = await analyzeJsonBackup\(raw, password\);\s*backupNewerPolicy = 'keep'/
		);
	});

	it('says "this device" instead of "this account" without an account', () => {
		// Local mode has no account: the preview of an automatic backup said
		// "made on this account" there until the page passed the flag on.
		expect(page).toMatch(/localOnly=\{\$authStore\.isLocalOnly\}/);
	});
});
