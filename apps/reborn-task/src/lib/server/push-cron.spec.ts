import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// `deliverOne` and `runTick` run for real against a stubbed web-push and
// `@reborn/database`. What matters is the reaction to each push-service
// answer: which rows change, and that failures the server health check counts
// stay logged as `web-push send failed`. The endpoint allowlist is the real
// one from `@reborn/types`.

const sendNotification = vi.fn();
vi.mock('web-push', () => ({
	default: {
		sendNotification: (...args: unknown[]) => sendNotification(...args),
		setVapidDetails: vi.fn()
	}
}));

// Any non-placeholder value turns the cron on; setVapidDetails is stubbed.
vi.mock('$env/dynamic/private', () => ({
	env: { VAPID_PUBLIC_KEY: 'test-public-key', VAPID_PRIVATE_KEY: 'test-private-key' }
}));

/** `tx.$queryRaw` of the tick: the advisory lock first, then the due rows. */
const queryRaw = vi.fn();
const pushSchedule = { update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() };
const userWebPushSubscription = { update: vi.fn() };
const mockPrisma = {
	// The transaction client carries the same delegates, so a write is seen
	// by the assertions below whether it ran inside a transaction or not.
	transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
		fn({ $queryRaw: queryRaw, pushSchedule, userWebPushSubscription })
	),
	pushSchedule,
	userWebPushSubscription
};
/** The cron's only way to the database: the `push` job context. */
const forJob = vi.fn<(job: string) => typeof mockPrisma>(() => mockPrisma);
vi.mock('@reborn/database', () => ({ forJob }));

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
	// Both writes in one transaction.
	expect(mockPrisma.transaction).toHaveBeenCalledTimes(1);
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

/** Every database call of the cron runs as the `push` job, never as an account. */
function expectOnlyThePushJob() {
	expect(forJob).toHaveBeenCalled();
	expect(forJob.mock.calls.every(([job]) => job === 'push')).toBe(true);
}

/** Make the next ticks find `rows` due (and win the advisory lock). */
function dueRows(rows: (typeof row)[]) {
	queryRaw.mockImplementation(async (strings: TemplateStringsArray) =>
		strings.join('').includes('pg_try_advisory_xact_lock') ? [{ acquired: true }] : rows
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mockPrisma.pushSchedule.deleteMany.mockResolvedValue({ count: 0 });
});

afterEach(() => {
	vi.useRealTimers();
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
		expectOnlyThePushJob();
	});

	it.each([404, 410])('deactivates a subscription the push service reports gone (%i)', async (status) => {
		sendNotification.mockRejectedValue(pushError(status));
		await deliver();

		expectDeactivated();
		expectOnlyThePushJob();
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

	it('hands web-push a socket timeout', async () => {
		sendNotification.mockResolvedValue({ statusCode: 201 });
		await deliver();

		expect(sendNotification).toHaveBeenCalledWith(
			{ endpoint: row.endpoint, keys: { p256dh: 'p256dh-key', auth: 'auth-secret' } },
			JSON.stringify({ type: 'task_reminder', task_id: 'task-1' }),
			{ TTL: 24 * 60 * 60, timeout: 10_000 }
		);
	});

	it('gives up on a send that never settles and retries it later', async () => {
		vi.useFakeTimers();
		sendNotification.mockReturnValue(new Promise(() => {}));
		const delivery = deliver();
		await vi.advanceTimersByTimeAsync(15_000);
		await delivery;

		expectRetryLater();
		expect(logger.error).toHaveBeenCalledWith(
			'web-push send failed:',
			expect.objectContaining({ id: 'schedule-1', status: undefined })
		);
	});

	it.each([
		'https://push.example/abc',
		'http://169.254.169.254/latest',
		'https://fcm.googleapis.com:8443/fcm/send/x',
		'https://evil.example%2Efcm.googleapis.com/x'
	])('never contacts an endpoint off the push services and deactivates it: %s', async (endpoint) => {
		const { deliverOne } = await import('./push-cron');
		await deliverOne({ ...row, endpoint });

		expect(sendNotification).not.toHaveBeenCalled();
		expectDeactivated();
		expect(logger.error).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith(
			'Subscription endpoint is not on a supported push service, deactivating:',
			{ subscription_id: 'sub-1' }
		);
	});
});

describe('runTick', () => {
	it('a send that never settles does not hold the next tick', async () => {
		vi.useFakeTimers();
		const { runTick } = await import('./push-cron');
		dueRows([row]);
		sendNotification.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({ statusCode: 201 });

		const first = runTick();
		await vi.advanceTimersByTimeAsync(15_000);
		await first;
		expectRetryLater();
		// The lock and the due rows are read in one transaction of the push job.
		expect(mockPrisma.transaction).toHaveBeenCalledTimes(1);
		expect(queryRaw).toHaveBeenCalledTimes(2);
		expectOnlyThePushJob();

		await runTick();
		expect(sendNotification).toHaveBeenCalledTimes(2);
		expect(mockPrisma.pushSchedule.update).toHaveBeenLastCalledWith({
			where: { id: 'schedule-1' },
			data: { sent_at: expect.any(Date) }
		});
	});

	it('stops starting sends when the tick budget is spent and leaves the rest due', async () => {
		vi.useFakeTimers();
		const { runTick } = await import('./push-cron');
		dueRows(Array.from({ length: 30 }, (_, index) => ({ ...row, id: `schedule-${index}` })));
		sendNotification.mockReturnValue(new Promise(() => {}));

		const tick = runTick();
		await vi.advanceTimersByTimeAsync(30 * 15_000);
		await tick;

		// 4 min of budget at 15 s per send: 16 sends, then the tick ends
		// before the next one (5 min) is due.
		expect(sendNotification).toHaveBeenCalledTimes(16);
		expect(logger.warn).toHaveBeenCalledWith(
			'Tick delivery budget spent; 14 due push notifications left for the next tick'
		);
	});
});
