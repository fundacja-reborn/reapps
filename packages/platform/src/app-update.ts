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
 * Pure and platform-free so it unit-tests without Capacitor; the native-gated
 * runtime half lives in each app (`$lib/utils/native-app-update.ts`), which
 * reads the shell's build and fetches the app's own /api/app-config.
 */

/** The shells with a store channel: the phones and the Mac App Store app. */
export type NativePlatform = 'android' | 'ios' | 'macos';
export type UpdateSeverity = 'ok' | 'recommended' | 'required';

export interface NativeUpdateConfig {
  minBuild: number;
  recommendedBuild: number;
  storeUrl: string | null;
}

const positiveInt = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;

/**
 * Defensive parse of the /api/app-config response body for one platform.
 * Returns null when the shape is unusable - the caller fails open (an old
 * client must keep working against any future response shape).
 */
export function parseAppConfig(
  body: unknown,
  platform: NativePlatform
): NativeUpdateConfig | null {
  if (typeof body !== 'object' || body === null) return null;
  const data = (body as Record<string, unknown>).data;
  if (typeof data !== 'object' || data === null) return null;
  const native = (data as Record<string, unknown>).native;
  if (typeof native !== 'object' || native === null) return null;
  const entry = (native as Record<string, unknown>)[platform];
  if (typeof entry !== 'object' || entry === null) return null;
  const record = entry as Record<string, unknown>;
  return {
    minBuild: positiveInt(record.min_build),
    recommendedBuild: positiveInt(record.recommended_build),
    storeUrl:
      typeof record.store_url === 'string' && isTrustedStoreUrl(platform, record.store_url)
        ? record.store_url
        : null
  };
}

/**
 * The store each platform updates from. The server's `store_url` only
 * overrides the link INSIDE that store: the gate is unclosable, so a server
 * that could point its button anywhere (someone who took over the server)
 * could send every user of the app to a look-alike download or sign-in page.
 * Anything else is dropped and the caller falls back to `defaultStoreUrl`,
 * which the app carries itself. A new store channel (F-Droid, Windows) adds
 * its host here.
 */
const TRUSTED_STORES: Readonly<
  Record<NativePlatform, { protocols: readonly string[]; host: string }>
> = {
  android: { protocols: ['https:'], host: 'play.google.com' },
  ios: { protocols: ['https:'], host: 'apps.apple.com' },
  macos: { protocols: ['https:', 'macappstore:'], host: 'apps.apple.com' }
};

/** Whether `url` is a plain link into the store of `platform`. */
export function isTrustedStoreUrl(platform: NativePlatform, url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const store = TRUSTED_STORES[platform];
  return (
    store.protocols.includes(parsed.protocol) &&
    parsed.hostname === store.host &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === ''
  );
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
 * The store listing the app carries itself, used when the server provides no
 * (trusted) one. Android's URL derives from the package id; iOS and macOS need
 * the numeric App Store id from APP_STORE_IDS. Unknown ids (a fork, a dev
 * variant) get null, which hides the store button.
 */
export function defaultStoreUrl(platform: NativePlatform, appId: string): string | null {
  if (!appId) return null;
  if (platform === 'android') {
    return `https://play.google.com/store/apps/details?id=${encodeURIComponent(appId)}`;
  }
  const appStoreId = APP_STORE_IDS.get(appId);
  if (!appStoreId) return null;
  // macappstore:// opens the Mac App Store app directly instead of the browser.
  const scheme = platform === 'macos' ? 'macappstore' : 'https';
  return `${scheme}://apps.apple.com/app/id${appStoreId}`;
}
