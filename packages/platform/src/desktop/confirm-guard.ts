/**
 * `window.confirm` that fails closed in the desktop (Tauri) shell.
 *
 * The shell's dialog plugin (`tauri-plugin-dialog`, registered for the
 * "Save as..." and folder panels) replaces `window.confirm` with an `async`
 * function that asks the Rust side to show the question. The page has no
 * `dialog:*` permission (`src-tauri/capabilities/default.json`), so the call
 * is refused - but an `async` function returns a Promise, and a Promise is
 * truthy whether it resolves or not. A guard such as
 * `if (!confirm('Delete?')) return;` would therefore go ahead without asking.
 *
 * The app never calls the browser's dialogs (`no-alert` in eslint, the source
 * guard of `@reborn/ui`); it uses its own. This guard is for the call that
 * slips past those checks, ours or a dependency's: in the shell it throws, so
 * the action stops instead of going ahead. `alert` and `prompt` stay as they
 * are: the plugin's `alert` shows nothing and returns, and `prompt` is not
 * replaced at all, so neither of them can turn a "no" into a "yes".
 *
 * Installed from each app's `desktop-transport.ts`, which runs before any
 * other module; the plugin's own script runs before every page script.
 */
export function installDesktopConfirmGuard(): void {
  globalThis.confirm = () => {
    throw new Error('window.confirm is not available in the desktop app; use an in-app dialog');
  };
}
