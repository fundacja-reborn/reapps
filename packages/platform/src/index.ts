export type {
  BackButtonOutcome,
  NativeSecureStorage,
  NetworkState,
  NetworkStatus,
  Platform,
  PlatformBackButton,
  PlatformDeepLinks,
  PlatformLifecycle,
  PlatformNetwork,
  WebPlatformOptions
} from './types';
export type { FolderFsPlugin, NativeFsEntry } from './folder-fs';
export { createWebPlatform } from './web';
export { recheckWhenSyncIsSlow, SLOW_SYNC_RECHECK_MS, type SyncingSource } from './slow-sync';
export { copyTextWeb } from './clipboard';
export {
  createUpdateCheckSchedule,
  defaultStoreUrl,
  desktopUpdatePlatform,
  evaluateUpdateSeverity,
  parseAppConfig,
  parseNativeChannel,
  resolveNativeUpdate,
  UPDATE_CHECK_TIMEOUT_MS,
  type NativeChannel,
  type NativePlatform,
  type NativeShell,
  type NativeUpdateConfig,
  type NativeUpdateState,
  type UpdateCheckSchedule,
  type UpdateSeverity
} from './app-update';
export {
  createPauseMemory,
  installUpdatePause,
  isPausedRequest,
  UPDATE_PAUSE_ERROR_MESSAGE,
  type PauseMemory,
  type UpdatePauseOptions
} from './update-pause';
export { parseBackendVersion } from './app-version';
export { shareDeepLinkToRoute, shareViewExit, type ShareViewExit } from './deep-link';
export {
  createAppLockCurtain,
  createAwayClock,
  type AppLockCurtain,
  type AppLockCurtainFlag,
  type AppLockCurtainOptions,
  type AwayClock
} from './app-lock-background';
export {
  createShareLinkOpener,
  type ShareLinkOpener,
  type ShareLinkOpenerOptions,
  type ShareLinkOpeningFlag
} from './share-link-opener';
