/**
 * `@reborn/platform/desktop` - the desktop (Tauri) side of the platform layer,
 * shared by the re/notes and re/task shells. Its Rust counterpart is the
 * `reborn_desktop` crate (`packages/desktop-shell`).
 *
 * Flag-free like `@reborn/platform/native`: nothing here reads
 * `__REBORN_NATIVE__` / `__REBORN_DESKTOP__`. Each app's `$lib` wrappers pick
 * these implementations in a constant ternary on `__REBORN_DESKTOP__`, so the
 * web and Capacitor bundles drop this entry (grep the built bundles for
 * `__TAURI__` after a change: Rolldown keeps code after an
 * `if (FLAG) { ...return }`).
 *
 * No npm dependency on `@tauri-apps/api`: the shell's JS API is read from
 * `window.__TAURI__` (`./bridge.ts`).
 */
export {
  getDesktopBridge,
  invokeDesktop,
  invokeDesktopDialog,
  isShellDialogOpen,
  onDesktopEvent,
  onShellDialogClosed,
  type DesktopBridge
} from './bridge';
export { installDesktopFetch, isCrossOriginHttp, requestUrl } from './fetch';
export { installDesktopConfirmGuard } from './confirm-guard';
export {
  createDesktopLifecycle,
  createDesktopPlatform,
  DIALOG_FOCUS_GRACE_MS,
  type DesktopPlatformOptions,
  type LifecycleView,
  type ShellDialogs
} from './platform';
export { createDesktopSecureStorage } from './secure-storage';
export { getDesktopBiometryStatus, promptDesktopAuth } from './app-lock';
export { saveFileDesktop } from './file-export';
export {
  getDesktopAppInfo,
  parseDesktopAppInfo,
  type DesktopAppInfo,
  type DesktopSystem
} from './app-info';
export {
  COMMON_DESKTOP_MENU_KEYS,
  DESKTOP_MENU_SETTINGS_EVENT,
  desktopMenuMessageId,
  desktopMenuTexts,
  localizeDesktopMenu,
  onDesktopMenuEvent,
  onDesktopMenuSettings
} from './menu';
export { createDesktopFolderFs, toFolderError } from './folder-fs';
export { cancelDesktopBackupReminders, scheduleDesktopBackupReminders } from './backup-reminder';
export {
  getDesktopNotificationPermission,
  openDesktopNotificationSettings,
  requestDesktopNotificationPermission,
  type DesktopNotificationPermission
} from './notifications';
