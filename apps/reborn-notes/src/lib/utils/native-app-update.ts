import { get } from 'svelte/store';
import { toastStore } from '@reborn/ui';
import { createLogger, untilAborted } from '@reborn/utils';
import {
  createUpdateCheckSchedule,
  desktopUpdatePlatform,
  resolveNativeUpdate,
  UPDATE_CHECK_TIMEOUT_MS,
  type NativeShell,
  type NativeUpdateState,
  type UpdateCheckSchedule
} from '@reborn/platform';
import { getCapacitorAppInfo } from '@reborn/platform/native';
import { t } from '$lib/stores/i18n.store';
import { API_BASE } from '$lib/utils/api-base';
import { nativeChannel } from '$lib/utils/native-channel';
import { applyUpdateState } from '$lib/stores/app-update.store';
import { connectivityStore } from '$lib/stores/connectivity.store';

// No top-level side effects (logger included) - this module is imported
// unconditionally by +layout.svelte and must stay fully treeshakeable from
// the web bundle (same rule as native-auth-storage / native-master-key-vault).

// Paces the checks: resume events come in bursts, an answered check holds for
// 15 minutes, one without an answer is retried at most once a minute
// (createUpdateCheckSchedule). Created on first use: no top-level calls here.
let schedule: UpdateCheckSchedule | undefined;
let recommendedToastShown = false;

/** Capacitor shells: the App plugin. Other Capacitor platforms have no gate. */
async function readCapacitorShell(): Promise<NativeShell | null> {
  const info = await getCapacitorAppInfo();
  const { platform } = info;
  if (platform !== 'android' && platform !== 'ios') return null;
  return {
    platform,
    build: Number.parseInt(info.build, 10),
    appId: info.id,
    channel: nativeChannel()
  };
}

/** Desktop shell: its own `app_info` command (version, build, system). */
async function readDesktopShell(): Promise<NativeShell | null> {
  const { getDesktopAppInfo } = await import('@reborn/platform/desktop');
  const info = await getDesktopAppInfo();
  const platform = desktopUpdatePlatform(info?.platform ?? null);
  if (!info || !platform) return null;
  // `app_info` has no bundle id. The only desktop app with a store channel is
  // the Mac App Store one (eu.reapps.notes; the dev-sandbox variant points to
  // the same listing, harmlessly).
  return { platform, build: Number.parseInt(info.build, 10), appId: 'eu.reapps.notes' };
}

/**
 * Native min-version gate, runtime half (Faza 5, plan D5; pure logic +
 * rationale in `app-update.ts` of `@reborn/platform`). Fetches
 * /api/app-config, compares the shell's own build number (App.getInfo on the
 * phones, `app_info` on desktop) locally
 * and flips appUpdateStore: 'required' pauses the server traffic and shows
 * UpdateRequiredGate once per launch (then UpdatePausedBanner), 'recommended'
 * shows a one-per-session toast.
 *
 * Fail-open on ANY error: nothing changes and the app keeps working on the
 * device; a pause remembered from the last check of this build stays until a
 * check is answered. A server without an entry for this platform (e.g. before
 * `macos` was added) means no requirement. Never throws.
 *
 * Called deferred after boot and on resume from +layout.svelte. The dynamic
 * plugin imports are safe here precisely because this never runs on the hot
 * startup path (guideline 61 boot-wedge rule).
 */
export async function checkNativeUpdateGate(): Promise<void> {
  if (!__REBORN_NATIVE__) return;
  const now = Date.now();
  const checks = (schedule ??= createUpdateCheckSchedule());
  if (!checks.begin(now)) return;

  try {
    // One branch per build: a constant ternary is what the bundler folds, so
    // the desktop bundle drops the Capacitor plugins and the Capacitor one
    // the shell's commands.
    const shell = await (__REBORN_DESKTOP__ ? readDesktopShell() : readCapacitorShell());
    if (!shell) return;

    // With a time budget: a network that never answers (a VPN without
    // upstream) must not leave the check hanging. untilAborted: the native
    // shells' fetch may ignore the signal.
    const signal = AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS);
    const res = await untilAborted(fetch(`${API_BASE}/app-config`, { signal }), signal);
    if (!res.ok) return;
    const body: unknown = await untilAborted(res.json(), signal);
    // Only an answer holds for the long interval: after a failed check
    // (offline at launch) a later resume asks again, so a remembered pause
    // does not outlive the requirement by the whole interval.
    checks.answered(now);
    // The store link is the app's own, never the server's (resolveNativeUpdate).
    // An answer without an entry for this platform requires nothing.
    const state: NativeUpdateState = resolveNativeUpdate(body, shell) ?? {
      severity: 'ok',
      storeUrl: null
    };
    applyUpdateState(state, connectivityStore);
    const { severity, storeUrl } = state;

    if (severity === 'recommended' && !recommendedToastShown) {
      recommendedToastShown = true;
      const $t = get(t);
      // The FOSS APK has no store button: the text says where to update.
      toastStore.info($t('app.update_gate.recommended_title'), {
        description: $t(
          shell.channel === 'foss'
            ? 'app.update_gate.recommended_description_foss'
            : 'app.update_gate.recommended_description'
        ),
        ...(storeUrl
          ? {
              action: {
                label: $t('app.update_gate.open_store'),
                // External origin - Capacitor routes it to the system browser,
                // the desktop shell to the default app (external_links.rs).
                onClick: () => window.open(storeUrl, '_blank', 'noopener')
              }
            }
          : {})
      });
    }
  } catch (err) {
    createLogger('notes:app-update').debug('app-config check failed (fail-open)', err);
  }
}
