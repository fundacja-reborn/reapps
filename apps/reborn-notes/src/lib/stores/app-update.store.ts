import { get, writable } from 'svelte/store';
import {
  createPauseMemory,
  type NativeUpdateState,
  type PauseMemory,
  type PlatformNetwork
} from '@reborn/platform';

export interface AppUpdateState extends NativeUpdateState {
  /**
   * Server traffic paused until the app is updated (`update-pause.ts` in
   * @reborn/platform): `required` from this launch's check, or remembered
   * from the last check of this build until this launch's first one answers.
   */
  paused: boolean;
  /** "Continue without sync" was chosen on the gate; resets on every launch. */
  gateDismissed: boolean;
}

let memory: PauseMemory | undefined;

/** The pause remembered across launches of this build (native only). */
export function updatePauseMemory(): PauseMemory {
  memory ??= createPauseMemory(
    globalThis.localStorage,
    'reborn-notes:update-pause',
    __APP_VERSION__
  );
  return memory;
}

/**
 * Result of the native min-version check (native-app-update.ts). Stays at 'ok'
 * forever on web: the checker only runs inside the native shell and the gate
 * markup in +layout.svelte is native-gated, so the web bundle
 * dead-code-eliminates both (the constant ternary below folds to false).
 */
export const appUpdateStore = writable<AppUpdateState>({
  severity: 'ok',
  storeUrl: null,
  paused: __REBORN_NATIVE__ ? updatePauseMemory().read() : false,
  gateDismissed: false
});

/** Screens where a local-mode user talks to the server after all. */
const ACCOUNT_ROUTES: readonly string[] = ['/auth/login', '/auth/register'];

/**
 * Whether UpdatePausedBanner shows. Always while the check says 'required',
 * except in local mode (no account): nothing syncs there, so a banner that
 * cannot be closed would announce a pause of something the user does not
 * have. It comes back on the sign-in and sign-up screens, where a local-mode
 * user does reach for the server and the pause is why that fails.
 */
export function pausedBannerVisible(
  state: Pick<AppUpdateState, 'severity'>,
  localOnly: boolean,
  routeId: string | null
): boolean {
  if (state.severity !== 'required') return false;
  return !localOnly || (routeId !== null && ACCOUNT_ROUTES.includes(routeId));
}

/** "Continue without sync": close the gate for this launch, the pause stays. */
export function dismissUpdateGate(): void {
  appUpdateStore.update((state) => ({ ...state, gateDismissed: true }));
}

/**
 * Publish an update check result (native-app-update.ts). `required` pauses the
 * app's server traffic and is remembered for the next launch of this build;
 * any other answer lifts the pause. Entering the pause re-checks connectivity
 * (`network`), which then reads offline, so the sync loops stand down at once;
 * leaving it re-checks again, and the app's usual "back online" sync sends
 * what was queued meanwhile. `gateDismissed` survives: one gate per launch.
 */
export function applyUpdateState(
  state: NativeUpdateState,
  network: Pick<PlatformNetwork, 'markFailure' | 'refresh'> | null
): void {
  const wasPaused = get(appUpdateStore).paused;
  const paused = state.severity === 'required';
  appUpdateStore.update((current) => ({ ...current, ...state, paused }));
  updatePauseMemory().write(paused);
  if (paused && !wasPaused) network?.markFailure();
  else if (!paused && wasPaused) void network?.refresh();
}
