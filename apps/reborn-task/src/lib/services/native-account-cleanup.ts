/**
 * What a phone keeps of the account outside IndexedDB and secure storage, and
 * what therefore has to go when the account leaves the device (audit 015 N3,
 * N4):
 *
 * - reminders: the planned ones and those already shown in the notification
 *   center, both with task titles (`cancelNativeReminders`);
 * - files exported through the share sheet, left in the app cache for the app
 *   that received them: plaintext data exports, recovery codes, 2FA backup
 *   codes (`purgeNativeExports`).
 *
 * One entry point for every path that ends the account's presence here:
 * logout, logout everywhere, account deletion, passcode reset, and the login
 * of an account that replaces another's data. Locking the app is not such a
 * path (guideline 66). No-op on the web; never throws.
 */

import { cancelNativeReminders } from '$lib/services/native-reminders';
import { purgeNativeExports } from '$lib/utils/download';

export async function clearNativeAccountTraces(): Promise<void> {
	await Promise.all([cancelNativeReminders(), purgeNativeExports()]);
}
