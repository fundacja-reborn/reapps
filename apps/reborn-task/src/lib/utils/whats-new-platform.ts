import type { ReleasePlatform } from '@reborn/i18n';

/**
 * Resolve the current platform for release-notes filtering, as re/notes does
 * (apps/reborn-notes/src/lib/utils/whats-new-platform.ts). Web (and PWA) is
 * 'web'; the native shell reports 'android' / 'ios', the desktop shell its
 * system ('macos', later 'windows'). The __REBORN_NATIVE__ guard lets the
 * bundler drop the @capacitor/core import (and collapse this to the constant
 * 'web') from the web build, mirroring native-version-info.ts.
 */
let cached: Promise<ReleasePlatform> | null = null;

export function resolveWhatsNewPlatform(): Promise<ReleasePlatform> {
	// One branch per build: constant ternaries are what the bundler folds (code
	// after an early return on a build flag stays in the bundle), so the web
	// build keeps only the 'web' answer and drops both shells.
	cached ??= !__REBORN_NATIVE__
		? Promise.resolve('web')
		: __REBORN_DESKTOP__
			? resolveDesktopPlatform()
			: resolveCapacitorPlatform();
	return cached;
}

async function resolveCapacitorPlatform(): Promise<ReleasePlatform> {
	try {
		const { Capacitor } = await import('@capacitor/core');
		const p = Capacitor.getPlatform();
		return p === 'android' || p === 'ios' ? p : 'web';
	} catch {
		return 'web';
	}
}

async function resolveDesktopPlatform(): Promise<ReleasePlatform> {
	const { getDesktopAppInfo } = await import('@reborn/platform/desktop');
	// An unknown answer keeps the web filter.
	return (await getDesktopAppInfo())?.platform ?? 'web';
}
