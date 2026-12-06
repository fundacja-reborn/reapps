/**
 * Runtime platform selector for re/task.
 *
 * Web is the default. The Capacitor branch (`createCapacitorPlatform` from
 * `@reborn/platform/native`, shared with re/notes) is selected only when
 * `__REBORN_NATIVE__` is true, so it is dead-code-eliminated from the web
 * bundle - keeping the web runtime unchanged. The desktop (Tauri) branch
 * (`createDesktopPlatform` from `@reborn/platform/desktop`, shared with
 * re/notes) likewise only when `__REBORN_DESKTOP__` is true.
 *
 * Capability home: `@reborn/platform` (interface + web impls),
 * `@reborn/platform/native` (Capacitor impls) and `@reborn/platform/desktop`
 * (desktop impls). See guideline 61.
 */
// First on purpose: the desktop shell's HTTP transport must be in place
// before the connectivity probe below sends its first request.
import './desktop-transport';
// Second, for the same reason: the update pause wraps that transport.
import './update-pause-transport';
import { base } from '$app/paths';
import { getConnectivity } from '@reborn/api-client';
import { createWebPlatform, type Platform } from '@reborn/platform';
import { createDesktopPlatform } from '@reborn/platform/desktop';
import { createCapacitorPlatform } from '@reborn/platform/native';
import { API_BASE } from '$lib/utils/api-base';

// Web connectivity: the same active HTTP probe as before, bound to this app's
// same-origin `/api/health`. On Capacitor the device network state, checked by
// the same probe against the remote API (the local assets answer same-origin
// regardless of upstream, and a VPN with no upstream still reports
// "connected"); the desktop shell probes the remote API alone.
const webPlatform = (): Platform =>
	createWebPlatform({ network: getConnectivity({ endpoint: `${base}/api/health` }) });
const capacitorPlatform = (): Platform =>
	createCapacitorPlatform({ probe: getConnectivity({ endpoint: `${API_BASE}/health` }) });
const desktopPlatform = (): Platform =>
	createDesktopPlatform({ network: getConnectivity({ endpoint: `${API_BASE}/health` }) });

// The desktop (Tauri) shell is a native build without the Capacitor bridge, so
// it is checked first; each build keeps exactly one implementation (a constant
// ternary is what the bundler folds).
export const platform: Platform = __REBORN_DESKTOP__
	? desktopPlatform()
	: __REBORN_NATIVE__
		? capacitorPlatform()
		: webPlatform();
