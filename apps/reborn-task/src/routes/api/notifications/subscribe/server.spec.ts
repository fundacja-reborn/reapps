import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// POST saves a browser's subscription: only endpoints on the push services,
// and at most 20 active ones per account (the least recently saved go
// inactive). DELETE ends one browser's reminders (notifications turned off,
// logout): the subscription goes inactive and its pending schedule is dropped,
// so no reminder time stays on the server for a browser that is never woken.
// Only the caller's own subscription is touched.

const mockPrisma = {
	userWebPushSubscription: {
		findUnique: vi.fn(),
		findMany: vi.fn(),
		upsert: vi.fn(),
		updateMany: vi.fn()
	},
	pushSchedule: { deleteMany: vi.fn() },
	transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma))
};

/** The route's only way to the database: the client of the signed-in account. */
const forUser = vi.fn<(userId: string) => typeof mockPrisma>(() => mockPrisma);
/** What the database answers when a policy refuses a write (see isRowSecurityDenied). */
const ROW_SECURITY_REFUSAL = Object.assign(new Error('new row violates row-level security policy'), {
	code: 'P2010'
});
vi.mock('@reborn/database', () => ({
	forUser,
	isRowSecurityDenied: (error: unknown) => error === ROW_SECURITY_REFUSAL
}));

vi.mock('@reborn/utils', () => ({
	createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

const verifyToken = vi.fn();
vi.mock('@reborn/auth/server', () => ({
	verifyToken: (...args: unknown[]) => verifyToken(...args)
}));

// ── Helpers ──────────────────────────────────────────────────────

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc:APA91b-token';
const KEYS = { p256dh: 'p256dh-key', auth: 'auth-secret' };

async function call(method: 'POST' | 'DELETE', body: unknown) {
	const handlers = await import('./+server');
	const event = {
		request: new Request('http://localhost/api/notifications/subscribe', {
			method,
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer access' },
			body: JSON.stringify(body)
		})
	};
	const response = await (handlers[method] as unknown as (event: unknown) => Promise<Response>)(event);
	return response.status;
}

const callPost = (body: unknown) => call('POST', body);
const callDelete = (body: unknown) => call('DELETE', body);

beforeEach(() => {
	vi.clearAllMocks();
	verifyToken.mockResolvedValue({ userId: 'user-1' });
	mockPrisma.userWebPushSubscription.findUnique.mockResolvedValue(null);
	mockPrisma.userWebPushSubscription.findMany.mockResolvedValue([]);
	mockPrisma.userWebPushSubscription.upsert.mockResolvedValue({});
	mockPrisma.userWebPushSubscription.updateMany.mockResolvedValue({ count: 1 });
	mockPrisma.pushSchedule.deleteMany.mockResolvedValue({ count: 4 });
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/notifications/subscribe (reborn-task)', () => {
	it('saves a subscription on a push service', async () => {
		expect(await callPost({ endpoint: ENDPOINT, keys: KEYS })).toBe(200);

		expect(mockPrisma.userWebPushSubscription.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { endpoint: ENDPOINT },
				create: expect.objectContaining({ user_id: 'user-1', endpoint: ENDPOINT, is_active: true })
			})
		);
		expect(mockPrisma.userWebPushSubscription.updateMany).not.toHaveBeenCalled();
		expect(forUser).toHaveBeenCalledWith('user-1');
		expect(forUser.mock.calls.every(([userId]) => userId === 'user-1')).toBe(true);
	});

	it.each([
		'https://push.example/abc',
		'http://fcm.googleapis.com/fcm/send/abc',
		'https://fcm.googleapis.com:4444/fcm/send/abc',
		'https://127.0.0.1/abc'
	])('refuses an endpoint off the push services: %s', async (endpoint) => {
		expect(await callPost({ endpoint, keys: KEYS })).toBe(400);
		expect(mockPrisma.userWebPushSubscription.upsert).not.toHaveBeenCalled();
	});

	it('keeps the 20 most recently saved subscriptions and ends the rest', async () => {
		mockPrisma.userWebPushSubscription.findMany.mockResolvedValue([{ id: 'sub-old-1' }, { id: 'sub-old-2' }]);

		expect(await callPost({ endpoint: ENDPOINT, keys: KEYS })).toBe(200);

		expect(mockPrisma.userWebPushSubscription.findMany).toHaveBeenCalledWith({
			where: { user_id: 'user-1', is_active: true },
			orderBy: [{ last_used_at: 'desc' }, { id: 'asc' }],
			skip: 20,
			select: { id: true }
		});
		expect(mockPrisma.userWebPushSubscription.updateMany).toHaveBeenCalledWith({
			where: { id: { in: ['sub-old-1', 'sub-old-2'] }, user_id: 'user-1' },
			data: { is_active: false }
		});
		expect(mockPrisma.pushSchedule.deleteMany).toHaveBeenCalledWith({
			where: { subscription_id: { in: ['sub-old-1', 'sub-old-2'] }, user_id: 'user-1', sent_at: null }
		});
	});

	it("refuses another account's endpoint", async () => {
		mockPrisma.userWebPushSubscription.findUnique.mockResolvedValue({ user_id: 'user-2' });

		expect(await callPost({ endpoint: ENDPOINT, keys: KEYS })).toBe(403);
		expect(mockPrisma.userWebPushSubscription.upsert).not.toHaveBeenCalled();
	});

	it("refuses another account's endpoint that row security hid from the lookup", async () => {
		// The lookup finds nothing (the row is not visible), the upsert reaches
		// it and the database refuses the write.
		mockPrisma.userWebPushSubscription.findUnique.mockResolvedValue(null);
		mockPrisma.userWebPushSubscription.upsert.mockRejectedValue(ROW_SECURITY_REFUSAL);

		expect(await callPost({ endpoint: ENDPOINT, keys: KEYS })).toBe(403);
		expect(mockPrisma.userWebPushSubscription.updateMany).not.toHaveBeenCalled();
	});

	it('keeps any other database error a server error', async () => {
		mockPrisma.userWebPushSubscription.upsert.mockRejectedValue(new Error('connection lost'));

		expect(await callPost({ endpoint: ENDPOINT, keys: KEYS })).toBe(500);
	});
});

describe('DELETE /api/notifications/subscribe (reborn-task)', () => {
	it("deactivates the caller's subscription and drops its pending schedule", async () => {
		expect(await callDelete({ endpoint: 'https://push.example/abc' })).toBe(200);

		expect(mockPrisma.userWebPushSubscription.updateMany).toHaveBeenCalledWith({
			where: { user_id: 'user-1', endpoint: 'https://push.example/abc' },
			data: { is_active: false }
		});
		expect(mockPrisma.pushSchedule.deleteMany).toHaveBeenCalledWith({
			where: {
				user_id: 'user-1',
				sent_at: null,
				subscription: { is: { endpoint: 'https://push.example/abc' } }
			}
		});
		expect(mockPrisma.transaction).toHaveBeenCalledTimes(1);
		expect(forUser).toHaveBeenCalledWith('user-1');
	});

	it.each([{}, { endpoint: { not: null } }, { endpoint: 'not a url' }])(
		'refuses a body without an endpoint URL: %j',
		async (body) => {
			expect(await callDelete(body)).toBe(400);
			expect(mockPrisma.transaction).not.toHaveBeenCalled();
		}
	);

	it('refuses without a signed-in account', async () => {
		verifyToken.mockRejectedValue(new Error('expired'));

		expect(await callDelete({ endpoint: 'https://push.example/abc' })).toBe(401);
		expect(mockPrisma.userWebPushSubscription.updateMany).not.toHaveBeenCalled();
		expect(mockPrisma.pushSchedule.deleteMany).not.toHaveBeenCalled();
		expect(forUser).not.toHaveBeenCalled();
	});
});
