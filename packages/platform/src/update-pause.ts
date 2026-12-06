/**
 * "Update required" pause of the native apps' server traffic.
 *
 * When the server's min_build is above this build, the app does not lock the
 * user out: it keeps working on the device and stops talking to the server
 * until the user updates - no sync, no session refresh, no sharing (decision
 * of 2026-12-06, guideline 62 §4). A full-screen lock gave a server
 * taken over a switch that turned the app off for everyone, and it locked out
 * for good anyone whose device cannot install the new build. The pause gives
 * such a server nothing it could not do already (stop answering), while an
 * outdated build still stops exchanging data with the server, which is where
 * the risks a required update guards against come from (synced and shared
 * content, protocol changes).
 *
 * The pause sits in the transport, a wrapper around `fetch`, so no request
 * path can slip past it: everything to the API origin is refused except
 * /app-config, through which the app learns that the requirement is gone.
 * Callers see the error of a dead network ("Failed to fetch"), which every
 * offline-first path already handles: changes stay queued, pulls wait, a
 * failed session refresh is transient (no sign-out), and the connectivity
 * probe reports offline. Lifting the pause and re-probing brings the app back
 * "online", and the usual reconnect sync sends the queue.
 */

import { requestUrl } from './request-url';

/** Starts like the browser's network error, so existing checks classify it. */
export const UPDATE_PAUSE_ERROR_MESSAGE = 'Failed to fetch: paused until the app is updated';

/** The endpoint the pause lets through, relative to the API base. */
const APP_CONFIG_PATH = '/app-config';

/**
 * Whether the pause refuses a request to `url`: any http(s) URL on the API's
 * origin except `<apiBase>/app-config`. Relative URLs resolve against
 * `pageUrl`; unparsable input is left to fetch, which rejects it anyway.
 */
export function isPausedRequest(url: string, apiBase: string, pageUrl: string): boolean {
  let target: URL;
  let api: URL;
  try {
    api = new URL(apiBase, pageUrl);
    target = new URL(url, pageUrl);
  } catch {
    return false;
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return false;
  if (target.origin !== api.origin) return false;
  return target.pathname !== `${api.pathname.replace(/\/+$/, '')}${APP_CONFIG_PATH}`;
}

export interface UpdatePauseOptions {
  /** The app's API base (absolute in the native builds, e.g. https://reapps.eu/notes/api). */
  apiBase: string;
  /** Read on every request: true while the pause is on. */
  isPaused: () => boolean;
}

/**
 * Wrap `globalThis.fetch` with the pause. Installed once, early, by the native
 * builds only: after the shell's own transport (CapacitorHttp on the phones,
 * `installDesktopFetch` on desktop), so it sits in front of it.
 */
export function installUpdatePause(options: UpdatePauseOptions): void {
  const inner = globalThis.fetch.bind(globalThis);
  const pageUrl = globalThis.location.href;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (options.isPaused() && isPausedRequest(requestUrl(input), options.apiBase, pageUrl)) {
      return Promise.reject(new TypeError(UPDATE_PAUSE_ERROR_MESSAGE));
    }
    return inner(input, init);
  };
}

/**
 * Remembers across launches that this build was paused, so the next launch
 * pauses from its first request instead of after the update check (which
 * runs a few seconds after start). Keyed by the bundled app version: a store
 * update that changes it starts unpaused and checks for itself. A store build
 * that keeps the version (a shell-only rebuild) starts paused, and its first
 * answered check lifts the pause a few seconds later. Every check overwrites
 * it; storage errors are ignored (the check still pauses within seconds).
 */
export interface PauseMemory {
  read(): boolean;
  write(paused: boolean): void;
}

export function createPauseMemory(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined,
  key: string,
  appVersion: string
): PauseMemory {
  return {
    read() {
      try {
        return !!appVersion && storage?.getItem(key) === appVersion;
      } catch {
        return false;
      }
    },
    write(paused) {
      try {
        if (paused) storage?.setItem(key, appVersion);
        else storage?.removeItem(key);
      } catch {
        // Private mode / quota: the pause still applies for this launch.
      }
    }
  };
}
