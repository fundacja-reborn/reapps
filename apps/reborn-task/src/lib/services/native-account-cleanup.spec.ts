import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `clearNativeAccountTraces` - the one entry point the sign-out paths call
 * (audit 015 N3, N4). The phone halves are flag-free and tested against
 * mocked plugins (`clearPhoneReminders` in native-reminders.spec.ts,
 * `purgeExportCache` in @reborn/platform's shell.spec.ts); which paths call
 * this is pinned in native-sign-out.regression.spec.ts.
 */

const cancelNativeReminders = vi.hoisted(() => vi.fn(async () => undefined));
const purgeNativeExports = vi.hoisted(() => vi.fn(async () => undefined));
const purgeExportCache = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('$lib/services/native-reminders', () => ({ cancelNativeReminders }));
vi.mock('$lib/utils/download', () => ({ purgeNativeExports }));
vi.mock('@reborn/platform/native', () => ({
	blobToBase64: vi.fn(),
	purgeExportCache,
	shareFileFromCache: vi.fn()
}));

import { clearNativeAccountTraces } from './native-account-cleanup';

beforeEach(() => {
	vi.clearAllMocks();
});

describe('clearNativeAccountTraces', () => {
	it('ends the reminders and removes the exported files', async () => {
		await clearNativeAccountTraces();
		expect(cancelNativeReminders).toHaveBeenCalledTimes(1);
		expect(purgeNativeExports).toHaveBeenCalledTimes(1);
		// The whole directory, not the start-up sweep that spares this run.
		expect(purgeNativeExports).toHaveBeenCalledWith();
	});

	it('waits for both before it resolves (the caller redirects next)', async () => {
		let releaseReminders: () => void = () => {};
		cancelNativeReminders.mockImplementationOnce(
			() => new Promise<undefined>((resolve) => (releaseReminders = () => resolve(undefined)))
		);
		let done = false;
		const run = clearNativeAccountTraces().then(() => (done = true));
		await Promise.resolve();
		expect(done).toBe(false);
		releaseReminders();
		await run;
		expect(done).toBe(true);
	});
});

describe('purgeNativeExports on the web build', () => {
	it('resolves without touching the Capacitor bridge', async () => {
		const actual =
			await vi.importActual<typeof import('$lib/utils/download')>('$lib/utils/download');
		await actual.purgeNativeExports();
		await actual.purgeNativeExports({ earlierRunsOnly: true });
		expect(purgeExportCache).not.toHaveBeenCalled();
	});
});
