import { get } from 'svelte/store';
import { API_BASE } from '$lib/utils/api-base';
import { authFetch } from '$lib/utils/auth-fetch';
import { createSyncedSettingsService } from '@reborn/storage';
import { localOnly } from '$lib/stores/local-mode.store';

/**
 * App-level singleton of the E2E synced settings service. Wires the shared
 * implementation to this app's `authFetch` (single-flight 401 refresh) and
 * the API origin.
 *
 * `basePath` is `API_BASE` without `/api`, as in re/notes: on the web that is
 * this app's path (`/task`), in the native shells (phones, Mac) the remote
 * server (`https://reapps.eu/task`). The app's own `base` would send the
 * native apps to their local files instead of the server, so their settings
 * never synced (found 2026-12-05).
 *
 * `isSyncEnabled` gates out local-only / no-account mode: without it, a settings
 * mutation would PUT /api/settings → 401 → refresh (also 401) → session-expired
 * banner, even though there is no account. Disabled while local-only; re-enabled
 * automatically once the user upgrades (localOnly flips back to false).
 */
export const syncedSettings = createSyncedSettingsService({
	authFetch,
	basePath: API_BASE.replace(/\/api$/, ''),
	appName: 'reborn-task',
	isSyncEnabled: () => !get(localOnly)
});
