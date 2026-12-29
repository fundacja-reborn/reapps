import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression: production exports occasionally carried `user_id: null` (or a
 * missing user_id) due to legacy IDB writes / sync racing auth restoration.
 * The importer overwrites user_id with the current account's id on save -
 * validating the file value first is dead weight. The fix sets user_id
 * BEFORE `safeParse` so legacy backups get accepted. Mirrors the same fix
 * in reborn-notes (`export-import.service.ts`). See guideline 44.
 */
function readSource(relative: string): string {
	return readFileSync(resolve(__dirname, relative), 'utf-8');
}

describe('reborn-task data-import - user_id resilience (regression)', () => {
	it('exposes a withUserId helper that sets user_id on record inputs', () => {
		const src = readSource('./data-import.service.ts');
		expect(src).toMatch(/function\s+withUserId\s*\(\s*raw:\s*unknown\s*,\s*userId:\s*string\s*\)/);
		// Returns a fresh record with user_id stamped in.
		expect(src).toMatch(/user_id:\s*userId/);
	});

	it('encrypted import wraps each entity through withUserId before safeParse', () => {
		const src = readSource('./data-import.service.ts');
		// prepareEncrypted turns the rows of an account-key backup into candidates
		// for the import loops; validation happens here, once, for the preview
		// and the import alike.
		const encStart = src.indexOf('private async prepareEncrypted');
		const encEnd = src.indexOf('private async prepareDecrypted');
		expect(encStart).toBeGreaterThan(-1);
		expect(encEnd).toBeGreaterThan(encStart);
		const enc = src.slice(encStart, encEnd);

		// Three loops (lists, tasks, subtasks). Each must thread withUserId
		// through whatever pre-processing it does, BEFORE safeParse runs.
		const safeParseLines = enc.match(/safeParse\(/g) ?? [];
		expect(safeParseLines.length).toBe(3);

		// List loop: withUserId wraps the normalizeNullToUndefined output.
		expect(enc).toMatch(
			/withUserId\s*\(\s*\n?\s*normalizeNullToUndefined\s*\([\s\S]*?\)\s*,\s*userId\s*\)/
		);
		// Task loop: withUserId wraps normalizeTaskToWire(rawTask).
		expect(enc).toMatch(/withUserId\s*\(\s*this\.normalizeTaskToWire\s*\(\s*rawTask\s*\)\s*,\s*userId\s*\)/);
		// Subtask loop: same wrap.
		expect(enc).toMatch(
			/withUserId\s*\(\s*this\.normalizeSubtaskToWire\s*\(\s*rawSubtask\s*\)\s*,\s*userId\s*\)/
		);
	});
});

/**
 * Regression: an account-key "Encrypted Backup" is readable only on the account
 * that created it. Imported on a different account every field fails the
 * AES-GCM auth check; the old code saved the untouched ciphertext (blank rows,
 * later sync-rejected) with no error. The guard probes one ciphertext per entity
 * kind and, if none decrypt, throws a localized message pointing at the portable
 * (password) backup. This locks the wiring in place. See guideline 44.
 */
describe('reborn-task data-import - cross-account encrypted guard (regression)', () => {
	it('probes decryptability and aborts before the import loops run', () => {
		const src = readSource('./data-import.service.ts');
		const encStart = src.indexOf('private async prepareEncrypted');
		const encEnd = src.indexOf('private async prepareDecrypted');
		expect(encStart).toBeGreaterThan(-1);
		expect(encEnd).toBeGreaterThan(encStart);
		const enc = src.slice(encStart, encEnd);

		// The guard must run BEFORE any entity is read (the first `for` in the method).
		const guardIdx = enc.indexOf('isEncryptedDataReadable');
		const firstLoopIdx = enc.indexOf('for (const list of');
		expect(guardIdx).toBeGreaterThan(-1);
		expect(firstLoopIdx).toBeGreaterThan(guardIdx);

		// Probes a ciphertext from each entity kind, decrypting with the current key.
		expect(enc).toMatch(/lists\[0\]\?\.name_encrypted/);
		expect(enc).toMatch(/tasks\[0\]\?\.title_encrypted/);
		expect(enc).toMatch(/subtasks\[0\]\?\.name_encrypted/);
		expect(enc).toMatch(/cryptoManager\.decryptText/);

		// On failure it throws the localized cross-account message, not a silent skip.
		expect(enc).toMatch(
			/if\s*\(\s*!readable\s*\)\s*\{[\s\S]*?settings\.import_export\.import_cross_account_error/
		);
	});
});

/**
 * Regression: an import of a backup of the same account used to double it (a
 * portable backup, the format of the automatic backup, got new ids on every
 * import), and nothing said so before the data was written. The behaviour is
 * covered by `data-import.backup-restore.integration.spec.ts`; this locks the
 * wiring: one routine for the preview and the write, and no way to write
 * without going through the preview.
 */
describe('reborn-task data-import - analysis before the write (regression)', () => {
	const src = readSource('./data-import.service.ts');
	const page = readSource('../../routes/settings/import-export/+page.svelte');

	it('has no entry point that writes straight from a file', () => {
		expect(src).not.toMatch(/async importFromFile\(/);
		expect(src).not.toMatch(/async importFromText\(/);
		expect(page).not.toMatch(/importFromFile|importFromText/);
	});

	it('runs the preview and the import through the same routine', () => {
		const analyze = src.slice(
			src.indexOf('async analyzeText('),
			src.indexOf('isPortableEncryptedText(text: string)')
		);
		expect(analyze).toMatch(/this\.run\(prepared, \{ dryRun: true \}\)/);
		expect(analyze).toMatch(/this\.run\(prepared, \{ dryRun: false, newerLocal:/);
	});

	it('keeps ids for a backup of this account and renews them only for a foreign one', () => {
		const dec = src.slice(
			src.indexOf('private async prepareDecrypted'),
			src.indexOf('private async resolvePortableOwnership')
		);
		expect(dec).toMatch(/prepared\.ownership = await this\.resolvePortableOwnership\(exportData\)/);
		expect(dec).toMatch(/if \(prepared\.ownership === 'foreign'\) \{[\s\S]*?remapPortableIds\(data, \{/);
	});

	it('brings the device up to date before comparing', () => {
		const prepare = src.slice(
			src.indexOf('private async prepare('),
			src.indexOf('private async pullBeforeImport')
		);
		const pullIdx = prepare.indexOf('await this.pullBeforeImport()');
		expect(pullIdx).toBeGreaterThan(-1);
		expect(prepare.indexOf('this.prepareEncrypted(')).toBeGreaterThan(pullIdx);
		expect(prepare.indexOf('this.prepareDecrypted(')).toBeGreaterThan(pullIdx);
	});

	it('the page writes only from the confirmed preview, with the chosen answer', () => {
		expect(page.match(/\.apply\(/g)).toHaveLength(1);
		const confirm = page.slice(
			page.indexOf('async function confirmImport('),
			page.indexOf('function dismissImportPreview(')
		);
		expect(confirm).toMatch(/plan\.apply\(\{ newerLocal: importNewerPolicy \}\)/);
		expect(page).toMatch(/onconfirm=\{confirmImport\}/);
		expect(page).toMatch(/oncancel=\{dismissImportPreview\}/);
		// The note that a portable import adds copies is gone with the behaviour.
		expect(page).not.toMatch(/import_portable_additive_note/);
	});

	it('says "this device" instead of "this account" without an account', () => {
		expect(page).toMatch(/localOnly=\{\$isLocalOnly\}/);
	});
});
