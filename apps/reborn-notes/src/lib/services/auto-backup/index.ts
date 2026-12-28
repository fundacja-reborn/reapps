/**
 * Notes-side wiring of the shared automated backup (`@reborn/backup`: the
 * orchestrator `runAutoBackup` and the controller around it). This module is
 * the only place that knows how the abstract parts map onto reborn-notes: the
 * encrypted backup builder, the local stores, the OS vault and the native
 * folder.
 *
 * Trigger `runNotesAutoBackupIfDue` on app open / resume once crypto is
 * unlocked (see the root layout). It is safe to call eagerly: it gates on
 * platform, unlock state, the enabled flag, a configured folder and the
 * cadence, returning a structured outcome and never throwing.
 */

import {
  createAutoBackupController,
  lazyFolderAccess,
  type AutoBackupController,
  type AutoBackupOutcome
} from '@reborn/backup';
import { cryptoManager } from '@reborn/crypto';
import { createLogger } from '@reborn/utils';
import { buildEncryptedBackup } from '$lib/services/export-import.service';
import { autoBackupPrefs } from './prefs';
import { clearBackupAttention, setBackupRunning, showBackupAttention } from './attention';
import { getLastDataChangeAt } from './watermark';
import { verifyBackup } from './verify';

const logger = createLogger('Notes-AutoBackup');

/**
 * Real silent auto-backup is native-only: web has no persistent unattended
 * write target nor a secure vault for the phrase. Web export stays manual, so
 * the web build has no controller at all (a constant ternary, so the bundler
 * drops this function and the native bridges it reaches from the web bundle).
 */
const controller: AutoBackupController | null = __REBORN_NATIVE__ ? createController() : null;

function createController(): AutoBackupController {
  return createAutoBackupController({
    app: 'reborn-notes',
    prefs: autoBackupPrefs,
    isUnlocked: () => cryptoManager.isInitialized(),
    // The native-only adapters load lazily, so nothing of the secure-storage /
    // FolderFs bridges runs before the first backup (they throw on web by
    // construction).
    folder: lazyFolderAccess(() => import('$lib/utils/native-folder-fs')),
    // Android: a linked sync folder on the same tree shares one persisted
    // grant with the backup folder, so that grant must not be given back.
    isFolderInUse: async (bookmark) =>
      (await import('$lib/services/folder-sync.service')).isLinkedFolderBookmark(bookmark),
    vault: {
      save: async (phrase) => (await import('./recovery-phrase-vault')).saveRecoveryPhrase(phrase),
      load: async () => (await import('./recovery-phrase-vault')).loadRecoveryPhrase(),
      migrateScope: async (from, to) =>
        (await import('./recovery-phrase-vault')).migrateRecoveryPhraseScope(from, to),
      clear: async () => (await import('./recovery-phrase-vault')).clearRecoveryPhrase()
    },
    reconcilePhrase: async () => (await import('./phrase-sync')).reconcileRecoveryPhrase(),
    reminders: {
      sync: async () => (await import('./reminder')).syncBackupReminders(),
      cancel: async () => (await import('./reminder')).cancelBackupReminders()
    },
    getLastDataChangeAt,
    buildBackup: async (phrase) => (await buildEncryptedBackup(phrase)).blob,
    verifyBackup,
    // The notes view tells the user when backups stop working, with the
    // reason and a fix (attention.ts).
    showAttention: showBackupAttention,
    setRunning: setBackupRunning,
    logger
  });
}

/**
 * Run one "back up if due" cycle for reborn-notes.
 *
 * @param opts.force bypass the cadence gate (a manual "back up now")
 * @param opts.now epoch ms (injectable for tests; defaults to wall clock)
 */
export async function runNotesAutoBackupIfDue(
  opts: { force?: boolean; now?: number } = {}
): Promise<AutoBackupOutcome> {
  if (!controller) return { status: 'skipped', reason: 'no-destination' };
  return controller.runIfDue(opts);
}

/**
 * "Back up now" from the notes view, the desktop menu or Settings: a forced
 * run, one at a time (a second click joins the run in progress). Progress is
 * in `backupRunning` (attention.ts). Never throws.
 */
export function backUpNow(): Promise<AutoBackupOutcome> {
  if (!controller) return Promise.resolve({ status: 'skipped', reason: 'no-destination' });
  return controller.backUpNow();
}

/**
 * Pick the backup folder in the system dialog and remember it (Settings). The
 * access to the folder used until now goes back to the system, unless a
 * linked sync folder still needs it. Null when the user cancels the dialog;
 * rejects when the system gave no access to the picked folder.
 */
export async function pickBackupFolder(): Promise<{ bookmark: string; name: string } | null> {
  if (!controller) return null;
  return controller.pickFolder();
}

/**
 * Pick the backup folder again (or another one) and back up into it right
 * away: the fix for a folder the app lost access to or that is gone. Picking
 * it again renews the access the system gives with the pick (sandbox
 * bookmark, SAF grant). Null when the user cancels the dialog.
 */
export async function pickBackupFolderAndBackUp(): Promise<AutoBackupOutcome | null> {
  if (!controller) return null;
  return controller.pickFolderAndBackUp();
}

/**
 * Wipe the CURRENT user's auto-backup footprint on this device: config +
 * runtime state (localStorage), the OS-level folder grant (Android SAF), the
 * recovery phrase (OS vault) and the pending reminders. Called on logout and
 * on the local-only wipe, BEFORE the session keys are removed - the entries
 * are keyed by the session's user id, so this is the last moment they are
 * addressable. Best-effort by design: a failed wipe is logged but must never
 * block the logout flow (per-user keying already prevents another account
 * from reading what might remain). The order of the wipe (the folder bookmark
 * is read before the prefs go, the grant is released with the WRITE mode it
 * was taken with) lives in the shared controller and its tests.
 */
export async function clearAutoBackupState(): Promise<void> {
  if (!controller) {
    // Web: no folder grant, vault or reminders - only the prefs (always
    // defaults there) and the notice.
    clearBackupAttention();
    autoBackupPrefs.clear();
    return;
  }
  await controller.clearState();
}

/**
 * Carry the auto-backup setup across the local→account upgrade: the upgrade
 * swaps `autoBackupScopeId()` from the local pseudo id to the account id, so
 * without this the config/state (localStorage) and phrase (OS vault) written
 * under the local id would be orphaned and the upgraded account would start
 * from a disabled, phraseless default - forcing a full re-setup on the very
 * device that already has a valid folder grant and phrase. Same device, same
 * human: carrying it over is safe. Call AFTER the account credentials are in
 * localStorage (so pushes see the account) and BEFORE any backup run.
 * Best-effort: a failure only costs the user a re-setup, like before.
 */
export async function migrateAutoBackupScope(
  fromScopeId: string | null,
  toScopeId: string
): Promise<void> {
  if (!controller) {
    if (fromScopeId && fromScopeId !== toScopeId) {
      autoBackupPrefs.migrateScope(fromScopeId, toScopeId);
    }
    return;
  }
  await controller.migrateScope(fromScopeId, toScopeId);
}

export {
  loadAutoBackupConfig,
  saveAutoBackupConfig,
  loadAutoBackupState,
  DEFAULT_NOTES_AUTO_BACKUP_CONFIG,
  type NotesAutoBackupConfig
} from './prefs';
