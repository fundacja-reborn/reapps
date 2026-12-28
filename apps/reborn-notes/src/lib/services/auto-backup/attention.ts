/**
 * What the notes view says about the automatic backup: nothing while it
 * works, and the reason plus a way to fix it when it does not (the notice
 * above the sync status, `BackupAttentionNotice.svelte`; guideline 71).
 *
 * The decisions are shared with re/task (`attention.ts` in `@reborn/backup`,
 * which also says why the notice follows the latest run and not the saved
 * state). Here: the in-memory store the footer reads and the texts of
 * re/notes. Never persisted: the saved state (`prefs.ts`) is the source of
 * truth, this is only its reading for the UI.
 */

import { writable, type Readable } from 'svelte/store';
import { describeBackupProblem, type BackupAttention, type BackupProblem } from '@reborn/backup';

export {
  attentionAfterRun,
  attentionFromState,
  backupProblem,
  type BackupAttention,
  type BackupProblem
} from '@reborn/backup';

/**
 * What the user reads about a failure: an explanation for the problems we
 * recognise, the raw reason otherwise (a disk error, a failed self-test).
 */
export function backupProblemText(
  problem: BackupProblem,
  detail: string,
  translate: (id: string) => string
): string {
  return describeBackupProblem(problem, detail, {
    noAccess: translate('backup_attention.no_access'),
    folderMissing: translate('backup_attention.folder_missing')
  });
}

const attention = writable<BackupAttention | null>(null);
const running = writable(false);

/** The notice to show, or null. */
export const backupAttention: Readable<BackupAttention | null> = {
  subscribe: attention.subscribe
};

/** A "back up now" (notice, desktop menu, Settings) is in progress. */
export const backupRunning: Readable<boolean> = { subscribe: running.subscribe };

/** Show `next`; `undefined` keeps the current notice. */
export function showBackupAttention(next: BackupAttention | null | undefined): void {
  if (next !== undefined) attention.set(next);
}

/** Hide the notice (logout, local wipe). */
export function clearBackupAttention(): void {
  attention.set(null);
}

export function setBackupRunning(value: boolean): void {
  running.set(value);
}
