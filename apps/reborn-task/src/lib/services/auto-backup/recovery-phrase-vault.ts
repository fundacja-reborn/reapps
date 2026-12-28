/**
 * The recovery phrase of re/task in device secure storage (iOS Keychain /
 * Android Keystore-wrapped / the Mac's data protection keychain), under a key
 * SEPARATE from the master key and per user. What it protects and why it
 * lives there: `recovery-phrase-vault.ts` in `@reborn/backup`, which this
 * binds to the shell's storage (`getSecureStorage`) and the session scope of
 * re/task.
 *
 * re/task has its own phrase: each native app has its own keychain / Keystore
 * and its own settings bundle, so the phrase of re/notes is not readable here
 * (and the other way round).
 *
 * Native-only: web has no equivalent vault, which is one reason real automated
 * backup is native-only (web export stays manual, with the user typing a
 * password). On web every function is a no-op / null.
 */

import { createRecoveryPhraseVault } from '@reborn/backup';
import { getSecureStorage } from '$lib/utils/native-secure-storage';
import { autoBackupScopeId } from './prefs';

// A constant ternary, so the web bundle keeps none of the vault.
const vault = __REBORN_NATIVE__
	? createRecoveryPhraseVault({
			getStorage: getSecureStorage,
			scopeId: () => autoBackupScopeId()
		})
	: null;

/**
 * Store the recovery phrase. Does NOT swallow errors: the enable flow must
 * learn if persisting failed.
 */
export async function saveRecoveryPhrase(phrase: string): Promise<void> {
	if (!vault) return;
	await vault.save(phrase);
}

/** The current user's stored recovery phrase, or null when absent / unreadable / on web. */
export async function loadRecoveryPhrase(): Promise<string | null> {
	if (!vault) return null;
	return vault.load();
}

/** Re-key the stored phrase from one scope id to another (local -> account upgrade). */
export async function migrateRecoveryPhraseScope(
	fromScopeId: string,
	toScopeId: string
): Promise<void> {
	if (!vault) return;
	await vault.migrateScope(fromScopeId, toScopeId);
}

/** Remove the current user's stored phrase (logout, local wipe). Best-effort. */
export async function clearRecoveryPhrase(): Promise<void> {
	if (!vault) return;
	await vault.clear();
}
