/**
 * Account-scoped recovery phrase of re/notes: keeps the OS-vault copy in sync
 * with a WRAPPED copy in the AppSettings row (`autoBackupPhrase`, the phrase
 * encrypted under the master key), which rides the E2E synced settings bundle
 * of re/notes. The rules, the conflict safety and the Zero-Knowledge notes:
 * `phrase-sync.ts` in `@reborn/backup`. Here: the real I/O of re/notes.
 *
 * Native-only (web has no vault and no auto-backup).
 */

import { createPhraseSync, type PhraseReconcileAction, type PhraseSyncDeps } from '@reborn/backup';
import { cryptoManager } from '@reborn/crypto';
import { createLogger } from '@reborn/utils';

const logger = createLogger('Notes-AutoBackup-PhraseSync');

/** Real I/O wiring. Lazy store imports keep this module cheap to load on web. */
async function nativeDeps(): Promise<PhraseSyncDeps> {
  const [{ loadRecoveryPhrase, saveRecoveryPhrase }, { appSettings }] = await Promise.all([
    import('./recovery-phrase-vault'),
    import('$lib/stores/app-settings.store')
  ]);
  const { getSettings } = await import('$lib/utils/app-settings');
  const { setPhraseChangedNotice } = await import('./prefs');
  return {
    loadVaultPhrase: loadRecoveryPhrase,
    saveVaultPhrase: saveRecoveryPhrase,
    getRowPhrase: async () => (await getSettings())?.autoBackupPhrase ?? null,
    // appSettings.update writes IDB, refreshes the store and schedules the
    // debounced synced-settings push - the same path every other setting uses.
    setRowPhrase: (wrapped) =>
      appSettings.update('autoBackupPhrase', {
        wrapped,
        updatedAt: new Date().toISOString()
      }),
    wrap: (phrase) => cryptoManager.encryptText(phrase),
    unwrap: (wrapped) => cryptoManager.decryptText(wrapped),
    notePhraseReplaced: () => setPhraseChangedNotice()
  };
}

// A constant ternary, so the web bundle keeps none of the reconcile.
const phraseSync = __REBORN_NATIVE__
  ? createPhraseSync({
      isUnlocked: () => cryptoManager.isInitialized(),
      // Publishing is safe in local-only mode, where the row never leaves the device.
      isLocalOnly: async () => {
        const [{ localOnly }, { get }] = await Promise.all([
          import('$lib/stores/sync-status.store'),
          import('svelte/store')
        ]);
        return get(localOnly);
      },
      deps: nativeDeps,
      logger
    })
  : null;

/** Called from the root layout after a pull that definitively saw the server. */
export function markSettingsPullSucceeded(): void {
  phraseSync?.markSettingsPullSucceeded();
}

/**
 * Reconcile the vault with the synced row on this device. Never throws - a
 * failed reconcile must not break the backup run or the settings page; the
 * next trigger retries.
 */
export async function reconcileRecoveryPhrase(): Promise<PhraseReconcileAction> {
  if (!phraseSync) return 'noop';
  return phraseSync.reconcile();
}

/**
 * Store a NEWLY confirmed phrase everywhere at once: OS vault plus the
 * wrapped row copy (account scope). Used by the settings page after the user
 * confirms they wrote the phrase down. Vault write errors propagate.
 */
export async function storeRecoveryPhrase(phrase: string): Promise<void> {
  if (!phraseSync) return;
  await phraseSync.store(phrase);
}
