/**
 * Native min-version update gate - pure decision logic (Faza 5, plan D5).
 *
 * Native shells can run one build for months (store-only updates - the OTA
 * paradox is a feature, see the capacitor plan), so the FIRST shipped build
 * must already know how to ask users to update. The server publishes
 * per-platform thresholds at GET /api/app-config; the shell compares its own
 * build number locally and renders:
 *   - required:    full-screen gate (build < min_build)
 *   - recommended: one-per-session toast (build < recommended_build)
 * Nothing is ever sent to the server (no version header - zero telemetry).
 *
 * The server decides WHEN to ask for an update, never WHERE to get it: the
 * store button always opens the listing the app carries itself
 * (`defaultStoreUrl`). Only older builds read the server's `store_url` (see
 * `resolveNativeUpdate`).
 *
 * Pure and platform-free so it unit-tests without Capacitor; the native-gated
 * runtime half lives in each app (`$lib/utils/native-app-update.ts`), which
 * reads the shell's build, fetches the app's own /api/app-config and hands
 * both to `resolveNativeUpdate`.
 */

/** The shells with a store channel: the phones and the Mac App Store app. */
export type NativePlatform = 'android' | 'ios' | 'macos';
export type UpdateSeverity = 'ok' | 'recommended' | 'required';

/**
 * Where a native build is distributed. `store`: Google Play, the App Store,
 * the Mac App Store. `foss`: the Android APK signed by the foundation and
 * published outside Play (GitHub Releases, IzzyOnDroid, later F-Droid), which
 * reaches people through store clients the app cannot tell apart.
 */
export type NativeChannel = 'store' | 'foss';

/**
 * The channel a build was made for, from its `PUBLIC_NATIVE_CHANNEL`. Only the
 * exact value `foss` selects that channel: anything else (unset in the web
 * build and in every store build) is `store`.
 */
export function parseNativeChannel(value: unknown): NativeChannel {
  return value === 'foss' ? 'foss' : 'store';
}

/** The thresholds the server publishes for one platform. */
export interface NativeUpdateConfig {
  minBuild: number;
  recommendedBuild: number;
}

/** What the gate needs to know about the running shell. */
export interface NativeShell {
  platform: NativePlatform;
  /** Build number (versionCode / CFBundleVersion); NaN when unreadable. */
  build: number;
  /** Bundle / package id, which picks the store listing ('' when unknown). */
  appId: string;
  /** Distribution channel of the build; absent means `store`. */
  channel?: NativeChannel;
}

/** What the app shows: the gate level and the store link of its button. */
export interface NativeUpdateState {
  severity: UpdateSeverity;
  storeUrl: string | null;
}

const positiveInt = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;

/**
 * Defensive parse of the /api/app-config response body for one platform.
 * Returns null when the shape is unusable - the caller fails open (an old
 * client must keep working against any future response shape).
 */
export function parseAppConfig(body: unknown, platform: NativePlatform): NativeUpdateConfig | null {
  if (typeof body !== 'object' || body === null) return null;
  const data = (body as Record<string, unknown>).data;
  if (typeof data !== 'object' || data === null) return null;
  const native = (data as Record<string, unknown>).native;
  if (typeof native !== 'object' || native === null) return null;
  const entry = (native as Record<string, unknown>)[platform];
  if (typeof entry !== 'object' || entry === null) return null;
  const record = entry as Record<string, unknown>;
  // `store_url` is deliberately not read: see resolveNativeUpdate.
  return {
    minBuild: positiveInt(record.min_build),
    recommendedBuild: positiveInt(record.recommended_build)
  };
}

/**
 * `required` wins over `recommended`; an unknown current build (0/NaN - e.g.
 * an emulator artifact without a numeric build) always passes - the gate must
 * never lock someone out on bad input.
 */
export function evaluateUpdateSeverity(
  currentBuild: number,
  config: NativeUpdateConfig
): UpdateSeverity {
  if (!Number.isInteger(currentBuild) || currentBuild <= 0) return 'ok';
  if (config.minBuild > 0 && currentBuild < config.minBuild) return 'required';
  if (config.recommendedBuild > 0 && currentBuild < config.recommendedBuild) {
    return 'recommended';
  }
  return 'ok';
}

/** An answered check is good for this long: the thresholds change rarely. */
const ANSWERED_INTERVAL_MS = 15 * 60 * 1000;
/** A check without an answer (offline, server down) asks again after this. */
const RETRY_INTERVAL_MS = 60 * 1000;
/** Budget of one /app-config request: a dead network must not hang the check. */
export const UPDATE_CHECK_TIMEOUT_MS = 10 * 1000;

/** When the app may ask /app-config again (`createUpdateCheckSchedule`). */
export interface UpdateCheckSchedule {
  /** True when a check may start at `now`; the call counts as an attempt. */
  begin(now: number): boolean;
  /** The server answered the check that began at `startedAt`. */
  answered(startedAt: number): void;
}

/**
 * Paces the update check. Resume events come in bursts (app-switcher hops,
 * and the desktop app resumes on every window focus), so an answered check
 * holds for 15 minutes. A check without an answer is retried on a later
 * resume, so a remembered pause does not outlive the requirement by the whole
 * interval, but at most once a minute: with a dead network every attempt
 * would otherwise start another request.
 */
export function createUpdateCheckSchedule(
  answeredIntervalMs: number = ANSWERED_INTERVAL_MS,
  retryIntervalMs: number = RETRY_INTERVAL_MS
): UpdateCheckSchedule {
  let answeredAt: number | null = null;
  let attemptedAt: number | null = null;
  return {
    begin(now) {
      if (answeredAt !== null && now - answeredAt < answeredIntervalMs) return false;
      if (attemptedAt !== null && now - attemptedAt < retryIntervalMs) return false;
      attemptedAt = now;
      return true;
    },
    answered(startedAt) {
      answeredAt = startedAt;
    }
  };
}

/**
 * The update-gate platform of a desktop shell, from the system its `app_info`
 * reports. Only the macOS app has a store channel (Mac App Store, D4); the
 * Windows app gets its entry with its distribution (D5), until then no gate.
 */
export function desktopUpdatePlatform(system: string | null): NativePlatform | null {
  return system === 'macos' ? 'macos' : null;
}

/**
 * App Store ids of our apps, by bundle id (assigned by App Store Connect; the
 * iOS and the Mac app of re/notes share one record - universal purchase).
 */
const APP_STORE_IDS: ReadonlyMap<string, string> = new Map([
  ['eu.reapps.notes', '6781237599'],
  ['eu.reapps.task', '6840377160']
]);

/**
 * The store listing the app carries itself - the only link its update button
 * opens. Android's URL derives from the package id; iOS and macOS need the
 * numeric App Store id from APP_STORE_IDS. Unknown ids (a fork, a dev
 * variant) get null, which hides the store button.
 *
 * A `foss` build gets null too. The same APK is installed by F-Droid clients,
 * Obtainium or a browser, and any one link would be wrong for some of them:
 * Play holds a build with another signature that cannot update it, and a
 * download page bypasses the store client that already offers updates. The
 * app says in words where to update instead (`*_foss` texts of the gate).
 */
export function defaultStoreUrl(
  platform: NativePlatform,
  appId: string,
  channel: NativeChannel = 'store'
): string | null {
  if (!appId || channel === 'foss') return null;
  if (platform === 'android') {
    return `https://play.google.com/store/apps/details?id=${encodeURIComponent(appId)}`;
  }
  const appStoreId = APP_STORE_IDS.get(appId);
  if (!appStoreId) return null;
  // macappstore:// opens the Mac App Store app directly instead of the browser.
  const scheme = platform === 'macos' ? 'macappstore' : 'https';
  return `${scheme}://apps.apple.com/app/id${appStoreId}`;
}

/**
 * The gate state for a shell, from the /api/app-config body. Null when the
 * body has no usable entry for the platform - the caller fails open.
 *
 * The store link is always the app's own (`defaultStoreUrl`), whatever
 * `store_url` the server sends. The gate cannot be closed, so a server that
 * could pick the link (someone who took over the server) could send every
 * user of the app to a look-alike app in the same store. Older builds still
 * read the server's link: those from before #695 (2026-12-02) know no listing
 * of their own, and those from #695 up to re/notes 1.1.2 and re/task 1.1.0
 * preferred the server's link when it pointed into the platform's store. The
 * server keeps serving it for them (`*_STORE_URL_*`).
 */
export function resolveNativeUpdate(body: unknown, shell: NativeShell): NativeUpdateState | null {
  const config = parseAppConfig(body, shell.platform);
  if (!config) return null;
  return {
    severity: evaluateUpdateSeverity(shell.build, config),
    storeUrl: defaultStoreUrl(shell.platform, shell.appId, shell.channel)
  };
}
