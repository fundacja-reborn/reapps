/**
 * The recovery phrase, stored in device secure storage (iOS Keychain /
 * Android Keystore-wrapped / the desktop data protection keychain) under a
 * key SEPARATE from the master key.
 *
 * The phrase is the only secret protecting an automated backup: backups run
 * unattended, so the phrase must be readable without the user present, which
 * means it has to be at rest somewhere. The OS vault gives it exactly the
 * master key's protection (this device only, no backup-ride). It is NEVER
 * written to `localStorage` / IndexedDB in plaintext and NEVER sent to the
 * server in plaintext. The user also records it out of band (the recovery
 * kit) so a restore is possible on a fresh device / account where this vault
 * does not have it.
 *
 * Native-only: web has no equivalent vault, which is one reason real
 * automated backup is native-only. This package stays platform-free: the app
 * hands in its secure storage and guards the web build itself.
 */

/** The part of the shell's secure storage the vault uses. */
export interface PhraseVaultStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface RecoveryPhraseVault {
  /**
   * Store the recovery phrase. Unlike load / clear this does NOT swallow
   * errors: the enable flow must learn if persisting failed, so it can warn
   * the user before they rely on unattended backups (an unstored phrase would
   * later make every run skip with `no-phrase`).
   */
  save(phrase: string): Promise<void>;
  /** The current user's stored phrase, or null when absent / unreadable. */
  load(): Promise<string | null>;
  /**
   * Re-key the stored phrase from one scope id to another (local -> account
   * upgrade). The target entry is never overwritten if it somehow exists; the
   * source entry is removed either way. Best-effort: the phrase is also
   * recoverable from the synced wrapped copy (phrase sync), so a failed vault
   * migration self-heals on reconcile.
   */
  migrateScope(fromScopeId: string, toScopeId: string): Promise<void>;
  /** Remove the current user's stored phrase (logout, local wipe). Best-effort. */
  clear(): Promise<void>;
}

/**
 * Distinct from the master key's `'master_key'` - a separate vault entry,
 * keyed per user (same scope id as the localStorage prefs): on a shared
 * device the next account must never read - or unknowingly back up with -
 * the previous owner's phrase.
 */
const RECOVERY_PHRASE_KEY_PREFIX = 'recovery_phrase';

const phraseKey = (scopeId: string): string => `${RECOVERY_PHRASE_KEY_PREFIX}_${scopeId}`;

export function createRecoveryPhraseVault(options: {
  /** The secure storage of this shell (loaded lazily by the app). */
  getStorage: () => Promise<PhraseVaultStorage>;
  /** The scope id of the current session, or null without one. */
  scopeId: () => string | null;
  /**
   * A pre-scoping global key to sweep on {@link RecoveryPhraseVault.clear}
   * (early native builds of re/notes stored the phrase unscoped). Only ever
   * deleted.
   */
  legacyKey?: string;
}): RecoveryPhraseVault {
  return {
    async save(phrase) {
      const scopeId = options.scopeId();
      if (!scopeId) throw new Error('No session to scope the recovery phrase to');
      const storage = await options.getStorage();
      await storage.setItem(phraseKey(scopeId), phrase);
    },

    async load() {
      try {
        const scopeId = options.scopeId();
        if (!scopeId) return null;
        const storage = await options.getStorage();
        return await storage.getItem(phraseKey(scopeId));
      } catch {
        return null;
      }
    },

    async migrateScope(fromScopeId, toScopeId) {
      if (fromScopeId === toScopeId) return;
      try {
        const storage = await options.getStorage();
        const phrase = await storage.getItem(phraseKey(fromScopeId));
        if (phrase !== null && (await storage.getItem(phraseKey(toScopeId))) === null) {
          await storage.setItem(phraseKey(toScopeId), phrase);
        }
        await storage.removeItem(phraseKey(fromScopeId));
      } catch {
        // Best-effort - reconcile republishes / hydrates from the synced copy.
      }
    },

    async clear() {
      try {
        const storage = await options.getStorage();
        const scopeId = options.scopeId();
        if (scopeId) await storage.removeItem(phraseKey(scopeId));
        if (options.legacyKey) await storage.removeItem(options.legacyKey);
      } catch {
        // A failed delete must not block the flow.
      }
    }
  };
}
