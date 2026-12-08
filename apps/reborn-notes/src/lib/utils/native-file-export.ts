/**
 * Native (Capacitor) file export: write the blob to the app cache directory
 * and hand it to the system share sheet ("Save to Files", AirDrop, mail...).
 *
 * WKWebView silently ignores `<a download>` clicks on blob: URLs (no error,
 * no save dialog - confirmed on the iOS simulator during the Faza 4 smoke),
 * so the web download helper cannot work in the iOS shell. Android WebView
 * does support anchor downloads, but the share sheet is the better mobile
 * export UX and keeps both shells on one code path, so the native branch
 * covers both platforms.
 *
 * The Capacitor half (cache dir + share sheet, the FileProvider-scoped
 * `exports/` subdirectory) is `shareFileFromCache` in `@reborn/platform/native`.
 * The file stays there for the app that received it; `purgeNativeExports`
 * removes it at start-up and when the account leaves the device.
 * Gated behind `__REBORN_NATIVE__` - on the web build the whole module is
 * dead-code-eliminated (pattern: native-share.ts).
 */

import { blobToBase64, purgeExportCache, shareFileFromCache } from '@reborn/platform/native';

/**
 * Export `blob` as `filename`: the system share sheet on the phones, "Save
 * as..." in the desktop shell.
 */
export async function exportFileNative(blob: Blob, filename: string): Promise<void> {
  if (!__REBORN_NATIVE__) {
    throw new Error('native file export is native-only');
  }

  const data = await blobToBase64(blob);

  // Desktop (Tauri) shell: a desktop has no share sheet and the Capacitor
  // plugins do not exist there - the system "Save as..." dialog is the export
  // UX (`saveFileDesktop` in `@reborn/platform/desktop`). One branch per build
  // (a constant ternary is what the bundler folds; a block with a return keeps
  // the code after it).
  await (__REBORN_DESKTOP__ ? saveDesktop(filename, data) : shareFileFromCache(filename, data));
}

async function saveDesktop(filename: string, data: string): Promise<void> {
  const { saveFileDesktop } = await import('@reborn/platform/desktop');
  await saveFileDesktop(filename, data);
}

/**
 * Remove the files the phones exported through the share sheet (plaintext
 * notes, recovery codes, 2FA backup codes) from the app cache - audit 015 N4,
 * `purgeExportCache` in `@reborn/platform/native`. Called at start-up
 * (`earlierRunsOnly`) and when the account's data leaves the device: logout
 * (which also covers logout everywhere and account deletion), passcode reset,
 * another account's login. The web keeps nothing and neither does the desktop
 * shell ("Save as..."), so both resolve at once. Never throws.
 */
export function purgeNativeExports(options: { earlierRunsOnly?: boolean } = {}): Promise<void> {
  if (!__REBORN_NATIVE__) return Promise.resolve();
  return __REBORN_DESKTOP__ ? Promise.resolve() : purgeExportCache(options);
}
