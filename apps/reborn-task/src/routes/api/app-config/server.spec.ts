import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveNativeUpdate } from '@reborn/platform';

const env: Record<string, string | undefined> = {};
vi.mock('$env/dynamic/private', () => ({ env }));

async function getConfig(): Promise<{ success: boolean; data: Record<string, unknown> }> {
	const { GET } = await import('./+server');
	const response = await (GET as unknown as () => Response)();
	return response.json();
}

afterEach(() => {
	for (const key of Object.keys(env)) delete env[key];
});

describe('GET /api/app-config (reborn-task)', () => {
	it('enforces nothing when no TASK_NATIVE_* variable is set', async () => {
		const body = await getConfig();
		expect(body.success).toBe(true);
		expect(body.data.native).toEqual({
			android: { min_build: 0, recommended_build: 0, store_url: null },
			ios: { min_build: 0, recommended_build: 0, store_url: null },
			macos: { min_build: 0, recommended_build: 0, store_url: null }
		});
		expect(typeof body.data.version).toBe('string');
	});

	it('reads the task-prefixed thresholds, not the re/notes ones', async () => {
		env.NATIVE_MIN_BUILD_ANDROID = '99';
		env.TASK_NATIVE_MIN_BUILD_ANDROID = '3';
		env.TASK_NATIVE_RECOMMENDED_BUILD_IOS = '7';
		const body = await getConfig();
		expect(
			resolveNativeUpdate(body, { platform: 'android', build: 2, appId: 'eu.reapps.task' })
		).toEqual({
			severity: 'required',
			storeUrl: 'https://play.google.com/store/apps/details?id=eu.reapps.task'
		});
		expect(
			resolveNativeUpdate(body, { platform: 'ios', build: 6, appId: 'eu.reapps.task' })
		).toEqual({
			severity: 'recommended',
			storeUrl: 'https://apps.apple.com/app/id6840377160'
		});
	});

	it('serves the Mac app its own task-prefixed thresholds', async () => {
		env.NATIVE_MIN_BUILD_MACOS = '99';
		env.TASK_NATIVE_MIN_BUILD_MACOS = '4';
		const body = await getConfig();
		expect(
			resolveNativeUpdate(body, { platform: 'macos', build: 3, appId: 'eu.reapps.task' })
		).toEqual({
			severity: 'required',
			storeUrl: 'macappstore://apps.apple.com/app/id6840377160'
		});
	});

	// Builds up to re/task 1.1.0 still open the server's link; newer ones
	// ignore it and open their own listing.
	it('still serves TASK_NATIVE_STORE_URL_* for older builds, which new builds ignore', async () => {
		env.TASK_NATIVE_MIN_BUILD_IOS = '9';
		env.TASK_NATIVE_STORE_URL_IOS = 'https://apps.apple.com/app/id1';
		const body = await getConfig();
		expect((body.data.native as Record<string, unknown>).ios).toEqual({
			min_build: 9,
			recommended_build: 0,
			store_url: 'https://apps.apple.com/app/id1'
		});
		expect(
			resolveNativeUpdate(body, { platform: 'ios', build: 1, appId: 'eu.reapps.task' })?.storeUrl
		).toBe('https://apps.apple.com/app/id6840377160');
	});
});
