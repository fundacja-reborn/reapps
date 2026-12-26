import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// POST replaces the account's pending reminders and writes one row per
// reminder and active subscription. Bounds checked here: the endpoint is on a
// push service, every `fire_at` lies between a day ago and eight days ahead,
// and one request writes at most 2000 rows.

const mockPrisma = {
	userWebPushSubscription: { findFirst: vi.fn(), findMany: vi.fn() },
	pushSchedule: { deleteMany: vi.fn(), createMany: vi.fn() },
	transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma))
};

/** The route's only way to the database: the client of the signed-in account. */
const forUser = vi.fn<(userId: string) => typeof mockPrisma>(() => mockPrisma);
vi.mock('@reborn/database', () => ({ forUser }));

vi.mock('@reborn/utils', () => ({
	createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

const verifyToken = vi.fn();
vi.mock('@reborn/auth/server', () => ({
	verifyToken: (...args: unknown[]) => verifyToken(...args)
}));

// ── Helpers ──────────────────────────────────────────────────────

const NOW = Date.parse('2026-12-07T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ENDPOINT = 'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABtoken';

function item(offsetMs: number, index = 0) {
	return {
		task_id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
		fire_at: new Date(NOW + offsetMs).toISOString()
	};
}

function subscriptions(count: number) {
	return Array.from({ length: count }, (_, index) => ({ id: `sub-${index}` }));
}

async function callPost(body: unknown) {
	const { POST } = await import('./+server');
	const event = {
		request: new Request('http://localhost/api/notifications/schedule', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer access' },
			body: JSON.stringify(body)
		})
	};
	const response = await (POST as unknown as (event: unknown) => Promise<Response>)(event);
	return response.status;
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOW);
	verifyToken.mockResolvedValue({ userId: 'user-1' });
	mockPrisma.userWebPushSubscription.findFirst.mockResolvedValue({ id: 'sub-0' });
	mockPrisma.userWebPushSubscription.findMany.mockResolvedValue(subscriptions(2));
	mockPrisma.pushSchedule.deleteMany.mockResolvedValue({ count: 0 });
	mockPrisma.pushSchedule.createMany.mockResolvedValue({ count: 0 });
});

afterEach(() => {
	vi.useRealTimers();
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/notifications/schedule (reborn-task)', () => {
	it('writes every reminder once per active subscription', async () => {
		expect(await callPost({ endpoint: ENDPOINT, items: [item(HOUR, 1), item(2 * DAY, 2)] })).toBe(200);

		expect(forUser).toHaveBeenCalledWith('user-1');
		expect(forUser.mock.calls.every(([userId]) => userId === 'user-1')).toBe(true);
		expect(mockPrisma.transaction).toHaveBeenCalledTimes(1);
		expect(mockPrisma.pushSchedule.deleteMany).toHaveBeenCalledWith({
			where: { user_id: 'user-1', sent_at: null }
		});
		const rows = mockPrisma.pushSchedule.createMany.mock.calls[0][0].data;
		expect(rows).toHaveLength(4);
		expect(rows[0]).toEqual({
			user_id: 'user-1',
			subscription_id: 'sub-0',
			task_id: item(HOUR, 1).task_id,
			fire_at: new Date(NOW + HOUR)
		});
	});

	it('accepts the edges of the fire_at range', async () => {
		expect(await callPost({ endpoint: ENDPOINT, items: [item(-DAY, 1), item(8 * DAY, 2)] })).toBe(200);
	});

	it.each([
		['more than a day ago', -DAY - 1000],
		['far in the past', Date.parse('1970-01-01T00:00:00Z') - NOW],
		['more than eight days ahead', 8 * DAY + 1000]
	])('refuses a fire_at %s', async (_label, offset) => {
		expect(await callPost({ endpoint: ENDPOINT, items: [item(HOUR, 1), item(offset, 2)] })).toBe(400);
		expect(mockPrisma.transaction).not.toHaveBeenCalled();
	});

	it('refuses an endpoint off the push services', async () => {
		expect(await callPost({ endpoint: 'https://push.example/abc', items: [item(HOUR)] })).toBe(400);
		expect(mockPrisma.userWebPushSubscription.findFirst).not.toHaveBeenCalled();
	});

	it('refuses more than 2000 rows and keeps the previous schedule', async () => {
		mockPrisma.userWebPushSubscription.findMany.mockResolvedValue(subscriptions(5));
		const items = Array.from({ length: 401 }, (_, index) => item(HOUR, index));

		expect(await callPost({ endpoint: ENDPOINT, items })).toBe(422);
		expect(mockPrisma.transaction).not.toHaveBeenCalled();
	});

	it('writes exactly 2000 rows', async () => {
		mockPrisma.userWebPushSubscription.findMany.mockResolvedValue(subscriptions(5));
		const items = Array.from({ length: 400 }, (_, index) => item(HOUR, index));

		expect(await callPost({ endpoint: ENDPOINT, items })).toBe(200);
		expect(mockPrisma.pushSchedule.createMany.mock.calls[0][0].data).toHaveLength(2000);
	});

	it("answers 404 when the caller's subscription is not active", async () => {
		mockPrisma.userWebPushSubscription.findFirst.mockResolvedValue(null);

		expect(await callPost({ endpoint: ENDPOINT, items: [item(HOUR)] })).toBe(404);
		expect(mockPrisma.transaction).not.toHaveBeenCalled();
	});
});
