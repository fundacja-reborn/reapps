/**
 * The app side of the automated backup, shared by both apps: when to run the
 * orchestrator (`runAutoBackup`), "back up now", picking the folder again,
 * wiping the setup when the account leaves the device and carrying it across
 * the local -> account upgrade.
 *
 * One implementation, two thin adapters: each app builds a controller from
 * its own parts (its encrypted backup builder, its stores, its shell's
 * folder access and OS vault) in `$lib/services/auto-backup/index.ts`, and
 * only on native builds - real silent auto-backup is native-only (web has no
 * persistent unattended write target nor a secure vault for the phrase; web
 * export stays manual). This package stays crypto-, store- and platform-free.
 *
 * Trigger `runIfDue` on app open / resume once crypto is unlocked. It is safe
 * to call eagerly: it gates on unlock state, the enabled flag, a configured
 * folder and the cadence, returning a structured outcome and never throwing.
 */

import type { RebornApp } from './auto-backup';
import { runAutoBackup, type AutoBackupOutcome } from './auto-backup-runner';
import { attentionAfterRun, type BackupAttention } from './attention';
import { createFolderDestination, type BackupFolderAccess } from './folder-destination';
import type { BackupLogger } from './phrase-sync';
import type { AutoBackupPrefs } from './prefs';
import type { RecoveryPhraseVault } from './recovery-phrase-vault';

export interface AutoBackupControllerDeps {
  app: RebornApp;
  /** The app's device-local config / state ({@link AutoBackupPrefs}). */
  prefs: AutoBackupPrefs;
  /**
   * The master key is loaded: the backup decrypts account data to re-wrap it
   * portably, so it needs the key.
   */
  isUnlocked: () => boolean;
  /** The shell's folder access (see `lazyFolderAccess`). */
  folder: BackupFolderAccess;
  /**
   * Another part of the app still reaches a folder through this bookmark, so
   * its access must stay with the system when the backup moves elsewhere
   * (re/notes on Android: a linked sync folder on the same tree shares one
   * persisted grant with the backup folder). Absent: the backup folder is the
   * only user of its bookmark.
   */
  isFolderInUse?: (bookmark: string) => Promise<boolean>;
  /** The recovery phrase in the OS vault. */
  vault: RecoveryPhraseVault;
  /**
   * Sync the vault with the account-scoped wrapped phrase (`PhraseSync.reconcile`).
   * Never throws.
   */
  reconcilePhrase: () => Promise<unknown>;
  /** Re-plan / drop the overdue reminders (`BackupReminders`). Neither throws. */
  reminders: { sync(): Promise<void>; cancel(): Promise<void> };
  /** Newest `updated_at` across the local stores (ISO), or null when empty. */
  getLastDataChangeAt: () => Promise<string | null>;
  /** Produce the encrypted backup bytes for the given phrase. */
  buildBackup: (phrase: string) => Promise<Blob>;
  /** Post-write self-test: throw unless the written bytes decrypt (`verifyBackupEnvelope`). */
  verifyBackup: (writtenContent: string, phrase: string) => Promise<void>;
  /** Show `next` in the app's main view; `undefined` keeps the current notice. */
  showAttention: (next: BackupAttention | null | undefined) => void;
  /** A "back up now" is in progress (the app's `backupRunning` store). */
  setRunning: (running: boolean) => void;
  logger: BackupLogger;
}

export interface AutoBackupController {
  /**
   * Run one "back up if due" cycle.
   *
   * @param opts.force bypass the cadence gate (a manual "back up now")
   * @param opts.now epoch ms (injectable for tests; defaults to wall clock)
   */
  runIfDue(opts?: { force?: boolean; now?: number }): Promise<AutoBackupOutcome>;
  /**
   * "Back up now" from the main view, the desktop menu or Settings: a forced
   * run, one at a time (a second click joins the run in progress). Progress
   * goes to `setRunning`. Never throws.
   */
  backUpNow(): Promise<AutoBackupOutcome>;
  /**
   * Pick the backup folder in the system dialog and remember it. Null when
   * the user cancels the dialog. Rejects when the system gave no access to
   * the picked folder.
   *
   * The access to the folder used until now goes back to the system (the
   * persisted SAF grant on Android, the shell's bookmark on desktop): the app
   * no longer writes there, and without this every folder ever picked would
   * stay reachable until sign-out. Picking the same folder again keeps its
   * access.
   */
  pickFolder(): Promise<{ bookmark: string; name: string } | null>;
  /**
   * Pick the backup folder again (or another one) and back up into it right
   * away: the fix for a folder the app lost access to or that is gone.
   * Picking it again renews the access the system gives with the pick
   * (sandbox bookmark, SAF grant). Null when the user cancels the dialog.
   * Rejects when the system gave no access to the picked folder.
   */
  pickFolderAndBackUp(): Promise<AutoBackupOutcome | null>;
  /**
   * Wipe the CURRENT user's auto-backup footprint on this device: config +
   * runtime state (localStorage), the OS-level folder grant (Android SAF),
   * the recovery phrase (OS vault) and the pending reminders. Call on logout
   * and on the local-only wipe, BEFORE the session keys are removed - the
   * entries are keyed by the session's user id, so this is the last moment
   * they are addressable. Best-effort by design: a failed wipe is logged but
   * must never block the logout flow (per-user keying already prevents
   * another account from reading what might remain).
   */
  clearState(): Promise<void>;
  /**
   * Carry the auto-backup setup across the local -> account upgrade: the
   * upgrade swaps the scope from the local pseudo id to the account id, so
   * without this the config / state (localStorage) and phrase (OS vault)
   * written under the local id would be orphaned and the upgraded account
   * would start from a disabled, phraseless default - forcing a full re-setup
   * on the very device that already has a valid folder grant and phrase. Same
   * device, same human: carrying it over is safe. Call AFTER the account
   * credentials are in localStorage and BEFORE any backup run. Best-effort: a
   * failure only costs the user a re-setup.
   */
  migrateScope(fromScopeId: string | null, toScopeId: string): Promise<void>;
}

export function createAutoBackupController(deps: AutoBackupControllerDeps): AutoBackupController {
  const { prefs, logger } = deps;

  async function runIfDue(
    opts: { force?: boolean; now?: number } = {}
  ): Promise<AutoBackupOutcome> {
    if (!deps.isUnlocked()) return { status: 'skipped', reason: 'locked' };

    // Sync the vault with the account-scoped wrapped phrase BEFORE reading any
    // config: this hydrates a fresh / wiped device after login (the settings
    // pull at unlock runs earlier), picks up a rotation made on another
    // device, and publishes the phrase of installs that predate account
    // scoping. Runs even when auto-backup is disabled here, so the settings
    // page later finds the phrase ready.
    try {
      await deps.reconcilePhrase();
    } catch (err) {
      logger.warn('Recovery phrase reconcile before backup failed:', err);
    }

    const config = prefs.loadConfig();
    if (!config.enabled) {
      // Backup was turned off outside the settings page's own reminder wiring
      // (e.g. a config wipe) - make sure no stale "backup overdue" nudge fires.
      void deps.reminders.cancel();
      deps.showAttention(null);
      return { status: 'skipped', reason: 'disabled' };
    }

    const outcome = await runAutoBackup({
      app: deps.app,
      config,
      state: prefs.loadState(),
      now: opts.now ?? Date.now(),
      force: opts.force,
      destination: createFolderDestination(deps.app, deps.folder, config.folderBookmark),
      getLastDataChangeAt: deps.getLastDataChangeAt,
      getRecoveryPhrase: () => deps.vault.load(),
      buildBackup: deps.buildBackup,
      saveState: async (next) => prefs.saveState(next),
      verifyBackup: deps.verifyBackup
    });

    // The main view tells the user when backups stop working, with the reason
    // and a fix.
    deps.showAttention(attentionAfterRun(outcome, config.enabled, prefs.loadState()));

    // Re-plan the overdue reminders from the just-persisted state: a
    // successful run pushes them ~a day out, so they only ever fire when the
    // app stays closed past the cadence. Best-effort, never affects the
    // outcome.
    void deps.reminders.sync();

    return outcome;
  }

  let manualRun: Promise<AutoBackupOutcome> | null = null;

  function backUpNow(): Promise<AutoBackupOutcome> {
    if (!manualRun) {
      deps.setRunning(true);
      manualRun = runIfDue({ force: true }).finally(() => {
        manualRun = null;
        deps.setRunning(false);
      });
    }
    return manualRun;
  }

  async function pickFolder(): Promise<{ bookmark: string; name: string } | null> {
    // Backups need a writable grant.
    const picked = await deps.folder.pickDirectory({ write: true });
    if (picked.cancelled || !picked.bookmark) return null;
    const config = prefs.loadConfig();
    const previous = config.folderBookmark;
    const name = picked.name ?? '';
    // The new folder is stored first: a failed release below must never cost
    // the user the folder they just picked.
    prefs.saveConfig({ ...config, folderBookmark: picked.bookmark, folderName: name });
    // The same bookmark again (Android returns the same tree Uri for the same
    // folder) is the grant that was just renewed, not an old one.
    if (previous && previous !== picked.bookmark) await releasePreviousFolder(previous);
    return { bookmark: picked.bookmark, name };
  }

  async function releasePreviousFolder(bookmark: string): Promise<void> {
    try {
      if (await deps.isFolderInUse?.(bookmark)) return;
      // Picked with { write: true }, so the same READ|WRITE modes go back.
      await deps.folder.releaseDirectory({ bookmark, write: true });
    } catch (err) {
      logger.warn('Failed to release the previous backup folder:', err);
    }
  }

  async function pickFolderAndBackUp(): Promise<AutoBackupOutcome | null> {
    if (!(await pickFolder())) return null;
    return backUpNow();
  }

  async function clearState(): Promise<void> {
    deps.showAttention(null);
    try {
      // Capture the bookmark BEFORE the prefs wipe: releasing the persisted
      // SAF grant needs the tree Uri, and once the config entry is gone the
      // Uri is unrecoverable - the orphaned grant would dangle in the OS until
      // uninstall.
      const folderBookmark = prefs.loadConfig().folderBookmark;
      prefs.clear();
      if (folderBookmark) {
        try {
          // The backup folder was picked with { write: true }, so release the
          // same READ|WRITE modes. iOS and desktop resolve this without an
          // OS-level grant to give back.
          await deps.folder.releaseDirectory({ bookmark: folderBookmark, write: true });
        } catch (err) {
          // Own catch: a failed release must not block the vault wipe below.
          logger.error('Failed to release auto-backup folder grant:', err);
        }
      }
      await deps.vault.clear();
      // No backup will run for the next user until they set it up themselves -
      // drop the pending "backup overdue" nudges.
      await deps.reminders.cancel();
    } catch (err) {
      logger.error('Failed to clear auto-backup state:', err);
    }
  }

  async function migrateScope(fromScopeId: string | null, toScopeId: string): Promise<void> {
    if (!fromScopeId || fromScopeId === toScopeId) return;
    try {
      prefs.migrateScope(fromScopeId, toScopeId);
      await deps.vault.migrateScope(fromScopeId, toScopeId);
    } catch (err) {
      logger.error('Failed to migrate auto-backup scope on account upgrade:', err);
    }
  }

  return { runIfDue, backUpNow, pickFolder, pickFolderAndBackUp, clearState, migrateScope };
}
