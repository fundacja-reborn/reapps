import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import {
	backupAttention,
	backupProblemText,
	backupRunning,
	clearBackupAttention,
	setBackupRunning,
	showBackupAttention
} from './attention';

// The decisions behind the notice are shared with re/notes and tested in
// `@reborn/backup` (attention.test.ts). Here: the texts and the store of
// re/task.

describe('backupProblemText', () => {
	const translate = (id: string) => `T(${id})`;

	it('explains the recognised problems with the re/task texts', () => {
		expect(backupProblemText('no-access', 'raw', translate)).toBe('T(backup.attention.no_access)');
		expect(backupProblemText('folder-missing', 'raw', translate)).toBe(
			'T(backup.attention.folder_missing)'
		);
	});

	it('shows the raw reason of any other failure', () => {
		expect(backupProblemText('failed', 'Disk full', translate)).toBe('Disk full');
	});
});

describe('backupAttention store', () => {
	it('keeps the notice on undefined and hides it on clear', () => {
		showBackupAttention({ kind: 'no-phrase' });
		showBackupAttention(undefined);
		expect(get(backupAttention)).toEqual({ kind: 'no-phrase' });
		clearBackupAttention();
		expect(get(backupAttention)).toBeNull();
	});

	it('tells the buttons when a backup is running', () => {
		setBackupRunning(true);
		expect(get(backupRunning)).toBe(true);
		setBackupRunning(false);
		expect(get(backupRunning)).toBe(false);
	});
});
