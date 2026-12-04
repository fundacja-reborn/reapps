import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// `deliverOne` runs for real against a stubbed web-push and `@reborn/database`.
// What matters is the reaction to each push-service answer: which rows change,
// and that failures the server health check counts stay logged as
// `web-push send failed`.

const sendNotification = vi.fn();
vi.mock('web-push', () => ({
	default: {
		sendNotification: (...args: unknown[]) => sendNotification(...args),
		setVapidDetails: vi.fn()
	}
}));

vi.mock('$env/dynamic/private', () => ({ env: {} }));

const mockPrisma = {
	$transaction: vi.fn(async (ops: unknown) => (Array.isArray(ops) ? Promise.all(ops) : ops)),
	pushSchedule: { update: vi.fn(), updateMany: vi.fn() },
	userWebPushSubscription: { update: vi.fn() }
};
vi.mock('@reborn/database', () => ({ prisma: mockPrisma }));

const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
vi.mock('@reborn/utils', () => ({ createLogger: () => logger }));

// ── Helpers ──────────────────────────────────────────────────────

const row = {
	id: 'schedule-1',
	subscription_id: 'sub-1',
	task_id: 'task-1',
	failure_count: 0,
	endpoint: 'https://web.push.apple.com/token',
	keys_encrypted: JSON.stringify({ p256dh: 'p256dh-key', auth: 'auth-secret' })
};

/** The shape web-push rejects with on a non-2xx answer (WebPushError). */
function pushError(statusCode: number, body = '') {
	return Object.assign(new Error('Received unexpected response code'), {
		name: 'WebPushError',
		statusCode,
		headers: {},
		body,
		endpoint: row.endpoint
	});
}

async function deliver() {
	const { deliverOne } = await import('./push-cron');
	await deliverOne(row);
}

function expectDeactivated() {
	expect(mockPrisma.userWebPushSubscription.update).toHaveBeenCalledWith({
		where: { id: 'sub-1' },
		data: { is_active: false }
	});
	expect(mockPrisma.pushSchedule.updateMany).toHaveBeenCalledWith({
		where: { subscription_id: 'sub-1', sent_at: null },
		data: { failed_at: expect.any(Date), failure_count: 3 }
	});
}

function expectRetryLater() {
	expect(mockPrisma.userWebPushSubscription.update).not.toHaveBeenCalled();
	expect(mockPrisma.pushSchedule.update).toHaveBeenCalledWith({
		where: { id: 'schedule-1' },
		data: { failed_at: expect.any(Date), failure_count: { increment: 1 } }
	});
}

beforeEach(() => {
	vi.clearAllMocks();
});

// ── Tests ────────────────────────────────────────────────────────

describe('deliverOne', () => {
	it('marks the schedule sent when the push service accepts the push', async () => {
		sendNotification.mockResolvedValue({ statusCode: 201 });
		await deliver();

		expect(mockPrisma.pushSchedule.update).toHaveBeenCalledWith({
			where: { id: 'schedule-1' },
			data: { sent_at: expect.any(Date) }
		});
		expect(logger.error).not.toHaveBeenCalled();
	});

	it.each([404, 410])('deactivates a subscription the push service reports gone (%i)', async (status) => {
		sendNotification.mockRejectedValue(pushError(status));
		await deliver();

		expectDeactivated();
		expect(logger.warn).toHaveBeenCalledWith('Subscription expired/gone, deactivating:', {
			subscription_id: 'sub-1',
			status
		});
	});

	// Production 2026-12-03: one Apple subscription bound to another VAPID key
	// failed on every reminder of its user, because 400 only bumped the retry count.
	it('deactivates an Apple subscription bound to another VAPID key and still logs the failure', async () => {
		sendNotification.mockRejectedValue(pushError(400, '{"reason":"VapidPkHashMismatch"}'));
		await deliver();

		expectDeactivated();
		expect(mockPrisma.pushSchedule.update).not.toHaveBeenCalled();
		expect(logger.error).toHaveBeenCalledWith(
			'web-push send failed:',
			expect.objectContaining({ id: 'schedule-1', status: 400 })
		);
	});

	it('retries other 400 answers instead of deactivating', async () => {
		sendNotification.mockRejectedValue(pushError(400, '{"reason":"BadWebPushTopic"}'));
		await deliver();

		expectRetryLater();
	});

	// 403 also covers server-side faults (clock skew, broken key pair) that hit
	// every subscription at once - deactivating would cut push off for everyone.
	it('retries a 403 instead of deactivating', async () => {
		sendNotification.mockRejectedValue(
			pushError(403, 'the VAPID credentials in the authorization header do not correspond')
		);
		await deliver();

		expectRetryLater();
		expect(logger.error).toHaveBeenCalledWith(
			'web-push send failed:',
			expect.objectContaining({ status: 403 })
		);
	});

	it('retries a failure without an HTTP status (network error)', async () => {
		sendNotification.mockRejectedValue(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
		await deliver();

		expectRetryLater();
	});
});
