/**
 * Save a file the user asked for (an export, a backup, recovery codes).
 *
 * - **Web:** an `<a download>` click on a blob URL - the browser saves it.
 * - **Native shells:** WKWebView silently ignores `<a download>` on blob URLs
 *   (no error, no dialog), so the phones get the system share sheet and the
 *   desktop shell its "Save as..." dialog - `exportFileNative` in
 *   `native-file-export.ts`. Dismissing either is a user choice, not an error.
 *
 * Every download of the app goes through here: a page that builds its own
 * anchor works in the browser and does nothing in the apps
 * (`download-helper.regression.spec.ts`).
 */
export async function downloadBlob(blob: Blob, filename: string): Promise<void> {
  if (__REBORN_NATIVE__) {
    // Dynamic import keeps the native export path out of the web bundle.
    const { exportFileNative } = await import('$lib/utils/native-file-export');
    await exportFileNative(blob, filename);
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  // Defer the revoke so the browser has time to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
