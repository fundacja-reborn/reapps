/**
 * The device credential store of this build: the Capacitor SecureStorage raw
 * bridge on the phones (`createCapacitorSecureStorage` in
 * `@reborn/platform/native` - iOS Keychain `whenUnlockedThisDeviceOnly`,
 * Android Keystore, per-operation timeouts; the boot-wedge rationale lives
 * there), the shell's own commands in the desktop app
 * (`createDesktopSecureStorage` in `@reborn/platform/desktop` - the data
 * protection keychain, this Mac only).
 *
 * Every native secret goes through here: the refresh token
 * (`native-auth-storage.ts`) and the master-key vault
 * (`native-master-key-vault.ts`). Never import the plugin package directly
 * (iOS boot wedge, guideline 61).
 *
 * On web the body is dead code (`__REBORN_NATIVE__` is a build-time `false`),
 * so neither the bridge nor the plugin reaches the web bundle.
 */
import type { NativeSecureStorage } from '@reborn/platform';
import { createDesktopSecureStorage } from '@reborn/platform/desktop';
import { createCapacitorSecureStorage } from '@reborn/platform/native';

/** Load the secure-storage facade of this shell. Rejects on web builds. */
export async function getSecureStorage(): Promise<NativeSecureStorage> {
	if (!__REBORN_NATIVE__) {
		throw new Error('secure storage is native-only');
	}
	// Desktop (Tauri) shell: no Capacitor bridge exists there, so the raw
	// plugin proxy would reject every call. One branch per build (a constant
	// ternary is what the bundler folds).
	return __REBORN_DESKTOP__ ? createDesktopSecureStorage() : createCapacitorSecureStorage();
}
