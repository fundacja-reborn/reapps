import { blobToBase64, purgeExportCache, shareFileFromCache } from '@reborn/platform/native';

/**
 * Save a file the user asked for (data export, backup codes, a shared task as
 * Markdown).
 *
 * - **Web:** an `<a download>` click on a blob URL - the browser saves it.
 * - **Capacitor shells:** WKWebView silently ignores `<a download>` on blob
 *   URLs (re/notes Faza 4 smoke), so the shell writes the file to the app cache
 *   and opens the system share sheet ("Save to Files", AirDrop, mail...) -
 *   `shareFileFromCache` in `@reborn/platform/native`, the same path re/notes
 *   uses. Dismissing the sheet is a user choice, not an error.
 * - **Desktop (Tauri) shell:** a desktop has no share sheet and the Capacitor
 *   plugins do not exist there - the system "Save as..." dialog is the export
 *   UX (`saveFileDesktop` in `@reborn/platform/desktop`). Cancelling it is a
 *   user choice too.
 *
 * The native branches are dead code on web (`__REBORN_NATIVE__` is a
 * build-time `false`), so the web bundle keeps only the anchor path.
 */
export async function downloadBlob(blob: Blob, filename: string): Promise<void> {
	if (__REBORN_NATIVE__) {
		const data = await blobToBase64(blob);
		// One branch per build (a constant ternary is what the bundler folds; a
		// block with a return keeps the code after it).
		await (__REBORN_DESKTOP__ ? saveDesktop(filename, data) : shareFileFromCache(filename, data));
		return;
	}
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	// Defer revoke so the browser has time to start the download.
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function saveDesktop(filename: string, data: string): Promise<void> {
	const { saveFileDesktop } = await import('@reborn/platform/desktop');
	await saveFileDesktop(filename, data);
}

/**
 * Remove the files the phones exported through the share sheet (plaintext
 * exports, recovery codes, 2FA backup codes) from the app cache - audit 015
 * N4, `purgeExportCache` in `@reborn/platform/native`. `earlierRunsOnly` is
 * the start-up sweep. The web keeps nothing (the browser saved the file where
 * the user chose) and neither does the desktop shell ("Save as..."), so both
 * resolve at once. Never throws.
 */
export function purgeNativeExports(options: { earlierRunsOnly?: boolean } = {}): Promise<void> {
	if (!__REBORN_NATIVE__) return Promise.resolve();
	return __REBORN_DESKTOP__ ? Promise.resolve() : purgeExportCache(options);
}
