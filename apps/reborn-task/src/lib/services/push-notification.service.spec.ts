import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import {
	computeReminderFireAt,
	DEFAULT_NOTIFICATION_LEAD_MINUTES,
	DEFAULT_NOTIFICATION_ALL_DAY_TIME
} from './push-notification.service';

/**
 * `computeReminderFireAt` decides when a task reminder should fire.
 *
 * - has_time: leadMinutes before the due timestamp (a moment in time, TZ-agnostic).
 * - !has_time: due_date is UTC midnight; treat its UTC calendar day as the user's
 *   local calendar day and fire at allDayTime in local time.
 *
 * Tests run with TZ=Europe/Warsaw (set in CI / local dev). To stay robust across
 * environments we either (a) assert on TZ-agnostic invariants for has_time, or
 * (b) reconstruct the expected local timestamp the same way the production code
 * does, so the assertion holds in any timezone.
 */

describe('computeReminderFireAt', () => {
	const opts = {
		leadMinutes: DEFAULT_NOTIFICATION_LEAD_MINUTES,
		allDayTime: DEFAULT_NOTIFICATION_ALL_DAY_TIME
	};

	describe('has_time === true', () => {
		it('fires leadMinutes before due_date', () => {
			const due = '2026-05-10T14:30:00.000Z';
			const result = computeReminderFireAt({ due_date: due, has_time: true }, opts);
			expect(result).toBe(new Date(due).getTime() - 60 * 60 * 1000);
		});

		it('respects custom leadMinutes', () => {
			const due = '2026-05-10T14:30:00.000Z';
			const result = computeReminderFireAt(
				{ due_date: due, has_time: true },
				{ leadMinutes: 1440, allDayTime: '09:00' }
			);
			expect(result).toBe(new Date(due).getTime() - 24 * 60 * 60 * 1000);
		});

		it('treats leadMinutes=0 as fire at due time', () => {
			const due = '2026-05-10T14:30:00.000Z';
			const result = computeReminderFireAt(
				{ due_date: due, has_time: true },
				{ leadMinutes: 0, allDayTime: '09:00' }
			);
			expect(result).toBe(new Date(due).getTime());
		});
	});

	describe('has_time === false (date-only)', () => {
		it('fires at allDayTime in local time on the calendar day stored in due_date', () => {
			// due_date is UTC midnight - its UTC date components (Y/M/D) define the calendar day.
			const due = '2026-05-10T00:00:00.000Z';
			const result = computeReminderFireAt(
				{ due_date: due, has_time: false },
				{ leadMinutes: 60, allDayTime: '09:00' }
			);

			// Expected: local 2026-05-10 09:00. Reconstruct the same way prod does
			// so the assertion is timezone-agnostic.
			const expected = new Date(2026, 4, 10, 9, 0, 0, 0).getTime();
			expect(result).toBe(expected);
		});

		it('respects a custom allDayTime', () => {
			const due = '2026-05-10T00:00:00.000Z';
			const result = computeReminderFireAt(
				{ due_date: due, has_time: false },
				{ leadMinutes: 60, allDayTime: '18:30' }
			);
			const expected = new Date(2026, 4, 10, 18, 30, 0, 0).getTime();
			expect(result).toBe(expected);
		});

		it('does NOT subtract leadMinutes for date-only tasks', () => {
			const due = '2026-05-10T00:00:00.000Z';
			const result = computeReminderFireAt(
				{ due_date: due, has_time: false },
				{ leadMinutes: 1440, allDayTime: '09:00' }
			);
			// Result is 09:00 local on 2026-05-10, regardless of leadMinutes.
			const expected = new Date(2026, 4, 10, 9, 0, 0, 0).getTime();
			expect(result).toBe(expected);
		});

		it('falls back to default allDayTime on malformed input', () => {
			const due = '2026-05-10T00:00:00.000Z';
			const result = computeReminderFireAt(
				{ due_date: due, has_time: false },
				{ leadMinutes: 60, allDayTime: 'not-a-time' }
			);
			// Default is 09:00.
			const expected = new Date(2026, 4, 10, 9, 0, 0, 0).getTime();
			expect(result).toBe(expected);
		});

		it('uses UTC date components - does not shift calendar day across midnight TZ boundary', () => {
			// In TZ ahead of UTC (e.g. Warsaw +1/+2), `new Date('2026-05-10T00:00:00.000Z')`
			// would render as May 10 01:00–02:00 local. Using getDate() instead of
			// getUTCDate() would still return 10 here, so this test is defensive: ensure
			// we read UTC components - a regression that switched to local would still
			// land on the same day in this case but would break for users in negative
			// offsets (e.g. America/Los_Angeles where the same instant is May 9 17:00).
			const due = '2026-05-10T00:00:00.000Z';
			const result = computeReminderFireAt(
				{ due_date: due, has_time: false },
				{ leadMinutes: 0, allDayTime: '09:00' }
			);
			const taskLocalDate = new Date(result!);
			expect(taskLocalDate.getDate()).toBe(10);
			expect(taskLocalDate.getMonth()).toBe(4); // May (0-indexed)
			expect(taskLocalDate.getFullYear()).toBe(2026);
			expect(taskLocalDate.getHours()).toBe(9);
			expect(taskLocalDate.getMinutes()).toBe(0);
		});
	});

	describe('invalid inputs', () => {
		it('returns null when due_date is missing', () => {
			expect(computeReminderFireAt({ due_date: null, has_time: false }, opts)).toBeNull();
		});

		it('returns null when due_date is unparseable', () => {
			expect(computeReminderFireAt({ due_date: 'not-a-date', has_time: true }, opts)).toBeNull();
		});
	});

	describe('regression: pre-fix behaviour', () => {
		// Before the fix, all tasks (including date-only) used `dueMs - 60min`.
		// For a date-only task in PL summer (UTC+2), midnight UTC = 02:00 local;
		// fireAt = 01:00 local - i.e. 1 AM in the night BEFORE the user expected.
		// After the fix, date-only tasks fire at 09:00 local (default).
		it('date-only task fires in the morning, not at 01:00 local', () => {
			const due = '2026-05-10T00:00:00.000Z';
			const result = computeReminderFireAt(
				{ due_date: due, has_time: false },
				{ leadMinutes: 60, allDayTime: '09:00' }
			);
			const fired = new Date(result!);
			expect(fired.getHours()).toBe(9); // not 0/1/2 AM
		});
	});
});

describe('default constants', () => {
	it('DEFAULT_NOTIFICATION_LEAD_MINUTES is 60', () => {
		expect(DEFAULT_NOTIFICATION_LEAD_MINUTES).toBe(60);
	});

	it('DEFAULT_NOTIFICATION_ALL_DAY_TIME is 09:00', () => {
		expect(DEFAULT_NOTIFICATION_ALL_DAY_TIME).toBe('09:00');
	});
});


/**
 * A locked app has an empty decrypted task store. Syncing that as "no tasks"
 * would cancel every reminder, locally and on the server, on each lock.
 */
describe('syncScheduledNotifications without the master key', () => {
	// The unlocked path imports the i18n and settings stores lazily. The first
	// import transforms a large module graph, which on a busy CI runner took
	// longer than the 5 s budget of the test itself (timed out on PR #609).
	// Warm the modules here, under a budget of their own.
	beforeAll(async () => {
		await Promise.all([
			import('svelte/store'),
			import('$lib/stores/i18n.store'),
			import('$lib/stores/app-settings.store'),
			import('@reborn/crypto'),
			import('./push-notification.service')
		]);
	}, 60_000);

	async function setup(keyLoaded: boolean) {
		const { vi } = await import('vitest');
		const { pushNotificationService } = await import('./push-notification.service');
		const { cryptoManager } = await import('@reborn/crypto');

		const postMessage = vi.fn();
		const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
		vi.stubGlobal('fetch', fetchSpy);
		vi.stubGlobal('Notification', { permission: 'granted' });
		Object.defineProperty(navigator, 'serviceWorker', {
			configurable: true,
			value: { ready: Promise.resolve({ active: { postMessage } }) }
		});
		vi.spyOn(pushNotificationService, 'isSupported').mockReturnValue(true);
		vi.spyOn(cryptoManager, 'isInitialized').mockReturnValue(keyLoaded);

		return { pushNotificationService, postMessage, fetchSpy, vi };
	}

	it('leaves the schedule untouched while locked', async () => {
		const { pushNotificationService, postMessage, fetchSpy, vi } = await setup(false);

		await pushNotificationService.syncScheduledNotifications([]);

		expect(postMessage).not.toHaveBeenCalled();
		expect(fetchSpy).not.toHaveBeenCalled();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('still syncs an empty task list when unlocked', async () => {
		const { pushNotificationService, postMessage, vi } = await setup(true);

		await pushNotificationService.syncScheduledNotifications([]);

		expect(postMessage).toHaveBeenCalledWith({ type: 'CANCEL_ALL_NOTIFICATIONS' });
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});
});

/**
 * Logout ends this browser's reminders of the account, and the next login gets
 * them back without a page load (a login is a client-side navigation, so the
 * subscribe at app start does not run for it).
 */
describe('push subscription across logout and login', () => {
	// base64url of the bytes [1, 2, 3]: the VAPID key the server hands out.
	const VAPID_KEY = 'AQID';

	beforeAll(async () => {
		await Promise.all([
			import('svelte/store'),
			import('$lib/stores/i18n.store'),
			import('$lib/stores/app-settings.store'),
			import('$lib/stores/push-sync-error.store'),
			import('@reborn/crypto'),
			import('./push-notification.service')
		]);
	}, 60_000);

	afterEach(() => {
		localStorage.clear();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	function fakeSubscription(endpoint: string) {
		return {
			endpoint,
			options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer },
			toJSON: () => ({ endpoint, keys: { p256dh: 'p256dh', auth: 'auth' } }),
			unsubscribe: vi.fn(async () => true)
		};
	}

	/**
	 * A browser with `current` as its push subscription (or none) and a server
	 * that knows the endpoints in `activeOnServer` for the signed-in account
	 * and refuses the ones in `otherAccount` (403).
	 */
	async function setup(options: {
		current: ReturnType<typeof fakeSubscription> | null;
		activeOnServer?: string[];
		otherAccount?: string[];
		newEndpoint?: string;
	}) {
		const { pushNotificationService } = await import('./push-notification.service');
		const { cryptoManager } = await import('@reborn/crypto');

		const active = new Set(options.activeOnServer ?? []);
		const otherAccount = new Set(options.otherAccount ?? []);
		let current = options.current;
		const created = fakeSubscription(options.newEndpoint ?? 'https://push.example/new');

		const postMessage = vi.fn();
		const pushManager = {
			getSubscription: vi.fn(async () => current),
			subscribe: vi.fn(async () => {
				current = created;
				return created;
			})
		};
		const registration = { active: { postMessage }, pushManager };

		const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			const body = init?.body ? (JSON.parse(String(init.body)) as { endpoint?: string }) : {};
			if (url.endsWith('/vapid-public-key')) {
				return new Response(JSON.stringify({ publicKey: VAPID_KEY }), { status: 200 });
			}
			if (url.endsWith('/notifications/subscribe') && method === 'POST') {
				if (otherAccount.has(body.endpoint!)) return new Response('{}', { status: 403 });
				active.add(body.endpoint!);
				return new Response('{}', { status: 200 });
			}
			if (url.endsWith('/notifications/subscribe') && method === 'DELETE') {
				active.delete(body.endpoint!);
				return new Response('{}', { status: 200 });
			}
			if (url.endsWith('/notifications/schedule')) {
				return new Response('{}', { status: active.has(body.endpoint!) ? 200 : 404 });
			}
			return new Response('{}', { status: 500 });
		});

		vi.stubGlobal('fetch', fetchSpy);
		vi.stubGlobal('Notification', { permission: 'granted' });
		Object.defineProperty(navigator, 'serviceWorker', {
			configurable: true,
			value: {
				ready: Promise.resolve(registration),
				getRegistration: async () => registration
			}
		});
		vi.spyOn(pushNotificationService, 'isSupported').mockReturnValue(true);
		vi.spyOn(cryptoManager, 'isInitialized').mockReturnValue(true);
		vi.spyOn(cryptoManager, 'encryptText').mockResolvedValue('iv:device');
		localStorage.setItem('access_token', 'access');

		const scheduleCalls = () =>
			fetchSpy.mock.calls
				.filter(([url]) => String(url).endsWith('/notifications/schedule'))
				.map(([, init]) => (JSON.parse(String(init?.body)) as { endpoint: string }).endpoint);

		return { pushNotificationService, postMessage, pushManager, fetchSpy, active, scheduleCalls };
	}

	it('logout clears the planned reminders, deactivates the endpoint and ends the subscription', async () => {
		const subscription = fakeSubscription('https://push.example/old');
		const { pushNotificationService, postMessage, fetchSpy, active } = await setup({
			current: subscription,
			activeOnServer: ['https://push.example/old']
		});

		await pushNotificationService.cancelAllAndUnsubscribe();

		expect(postMessage).toHaveBeenCalledWith({ type: 'CANCEL_ALL_NOTIFICATIONS' });
		expect(fetchSpy).toHaveBeenCalledWith(
			expect.stringContaining('/api/notifications/subscribe'),
			expect.objectContaining({ method: 'DELETE' })
		);
		expect(active.has('https://push.example/old')).toBe(false);
		expect(subscription.unsubscribe).toHaveBeenCalled();
	});

	it('logout does not wait on a server that does not answer', async () => {
		const subscription = fakeSubscription('https://push.example/old');
		const { pushNotificationService } = await setup({ current: subscription });
		vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));

		await pushNotificationService.cancelAllAndUnsubscribe(50);

		// The browser side does not depend on the server answering.
		expect(subscription.unsubscribe).toHaveBeenCalled();
	});

	it('logout without a service worker registration settles', async () => {
		const { pushNotificationService } = await setup({ current: null });
		Object.defineProperty(navigator, 'serviceWorker', {
			configurable: true,
			value: { ready: new Promise(() => {}), getRegistration: async () => undefined }
		});

		await expect(pushNotificationService.cancelAllAndUnsubscribe(50)).resolves.toBeUndefined();
	});

	it('the first schedule sync after login saves the subscription again and retries on 404', async () => {
		// The browser still holds a subscription the server has as inactive.
		const { pushNotificationService, scheduleCalls, active } = await setup({
			current: fakeSubscription('https://push.example/kept')
		});
		const { pushSyncError } = await import('$lib/stores/push-sync-error.store');
		const { get } = await import('svelte/store');

		await pushNotificationService.syncScheduledNotifications([]);

		expect(scheduleCalls()).toEqual(['https://push.example/kept', 'https://push.example/kept']);
		expect(active.has('https://push.example/kept')).toBe(true);
		expect(get(pushSyncError)).toBeNull();
	});

	it('the first schedule sync after login subscribes when the browser has no subscription', async () => {
		const { pushNotificationService, pushManager, scheduleCalls } = await setup({ current: null });

		await pushNotificationService.syncScheduledNotifications([]);

		expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
		expect(scheduleCalls()).toEqual(['https://push.example/new']);
	});

	it("replaces a subscription the server has for another account (403)", async () => {
		const leftover = fakeSubscription('https://push.example/previous-account');
		const { pushNotificationService, pushManager } = await setup({
			current: leftover,
			otherAccount: ['https://push.example/previous-account']
		});

		const subscription = await pushNotificationService.subscribe();

		expect(leftover.unsubscribe).toHaveBeenCalled();
		expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
		expect(subscription?.endpoint).toBe('https://push.example/new');
	});

	it('creates one subscription when app start, the toggle and a sync ask at once', async () => {
		const { pushNotificationService, pushManager, active } = await setup({ current: null });

		const results = await Promise.all([
			pushNotificationService.subscribe(),
			pushNotificationService.subscribe(),
			pushNotificationService.subscribe()
		]);

		expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
		expect(new Set(results.map((subscription) => subscription?.endpoint))).toEqual(
			new Set(['https://push.example/new'])
		);
		expect([...active]).toEqual(['https://push.example/new']);
	});

	it('does not subscribe while signed out', async () => {
		const { pushNotificationService, pushManager, fetchSpy } = await setup({ current: null });
		localStorage.removeItem('access_token');

		expect(await pushNotificationService.subscribe()).toBeNull();
		expect(pushManager.subscribe).not.toHaveBeenCalled();
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
