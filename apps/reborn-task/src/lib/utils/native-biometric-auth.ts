/**
 * App Lock's biometric prompt for this build: nothing on the web, the shell's
 * own commands on desktop (Tauri, `@reborn/platform/desktop`: Touch ID or the
 * macOS account password), and the shared raw Capacitor bridge on the phones
 * (`@reborn/platform/native`, biometric-auth.ts - the same one re/notes uses;
 * why a raw bridge and not the plugin package: see that module's header and
 * guideline 66).
 *
 * The selection is a compile-time constant per build, so the web bundle drops
 * the bridge and the desktop bundle never reaches Capacitor (its
 * `@capacitor/core` import resolves to `desktop-capacitor-stub.ts`).
 */

import { getDesktopBiometryStatus, promptDesktopAuth } from '@reborn/platform/desktop';
import {
	getCapacitorBiometryStatus,
	NO_BIOMETRY,
	promptCapacitorBiometric,
	type BiometricAuthResult,
	type BiometricPromptOptions,
	type BiometryStatus
} from '@reborn/platform/native';

export type {
	BiometricAuthResult,
	BiometricPromptOptions,
	BiometryKind,
	BiometryStatus
} from '@reborn/platform/native';

/** Whether biometry (or a device credential) is set up; "nothing" on the web. */
export async function getBiometryStatus(): Promise<BiometryStatus> {
	if (!__REBORN_NATIVE__) return NO_BIOMETRY;
	// A constant ternary, so each build keeps one branch (Rolldown keeps code
	// after an `if (FLAG) { ...return }`).
	return __REBORN_DESKTOP__ ? getDesktopBiometryStatus() : getCapacitorBiometryStatus();
}

/**
 * Prompt for biometric (or, with `allowDeviceCredential`, device-credential)
 * authentication. `{ ok: false, code }` carries a `BiometryErrorType` string.
 * Never rejects.
 */
export async function promptBiometric(
	options: BiometricPromptOptions = {}
): Promise<BiometricAuthResult> {
	if (!__REBORN_NATIVE__) return { ok: false, code: 'biometryNotAvailable' };
	return __REBORN_DESKTOP__ ? promptDesktopAuth(options) : promptCapacitorBiometric(options);
}
