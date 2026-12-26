import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// "Log out everywhere" signs every device of the account out, so the server
// must stop waking any of them with reminders too: their push subscriptions go
// inactive and the pending schedule is dropped. Runs the handler for real
// against a stubbed `@reborn/database`; the JWT helpers are stubbed.

// What `db.transaction(fn)` hands to `fn`. Its own spies, so a statement inside
// the transaction can be told from one made outside it.
const mockTx = {
	userWebPushSubscription: { updateMany: vi.fn() },
	pushSchedule: { deleteMany: vi.fn() }
};

// The client scoped to the account (`forUser(userId)`).
const mockPrisma = {
	refreshToken: { deleteMany: vi.fn() },
	userSession: { updateMany: vi.fn() },
	userWebPushSubscription: { updateMany: vi.fn() },
	pushSchedule: { deleteMany: vi.fn() },
	transaction: vi.fn(async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx))
};

const forUser = vi.fn(() => mockPrisma);

vi.mock('@reborn/database', () => ({ forUser }));

vi.mock('@reborn/utils', () => ({
	createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

const verifyToken = vi.fn();
const blacklistAccessToken = vi.fn();
vi.mock('@reborn/auth/server', () => ({
	verifyToken: (...args: unknown[]) => verifyToken(...args),
	blacklistAccessToken: (...args: unknown[]) => blacklistAccessToken(...args)
}));

// ── Helpers ──────────────────────────────────────────────────────

async function callLogoutAll() {
	const { POST } = await import('./+server');
	const event = {
		request: new Request('http://localhost/api/auth/logout-all', {
			method: 'POST',
			headers: { Authorization: 'Bearer access' }
		}),
		cookies: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }
	};
	const response = await (POST as unknown as (event: unknown) => Promise<Response>)(event);
	return response.status;
}

beforeEach(() => {
	vi.clearAllMocks();
	verifyToken.mockResolvedValue({ userId: 'user-1' });
	blacklistAccessToken.mockResolvedValue(undefined);
	mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 2 });
	mockPrisma.userSession.updateMany.mockResolvedValue({ count: 2 });
	mockTx.userWebPushSubscription.updateMany.mockResolvedValue({ count: 2 });
	mockTx.pushSchedule.deleteMany.mockResolvedValue({ count: 3 });
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/auth/logout-all - reminders (reborn-task)', () => {
	it('deactivates every push subscription of the account and drops its pending schedule', async () => {
		expect(await callLogoutAll()).toBe(200);

		expect(forUser).toHaveBeenCalledWith('user-1');
		// Both inside one transaction, none outside it.
		expect(mockPrisma.transaction).toHaveBeenCalledTimes(1);
		expect(mockTx.userWebPushSubscription.updateMany).toHaveBeenCalledWith({
			where: { user_id: 'user-1' },
			data: { is_active: false }
		});
		expect(mockTx.pushSchedule.deleteMany).toHaveBeenCalledWith({
			where: { user_id: 'user-1', sent_at: null }
		});
		expect(mockPrisma.userWebPushSubscription.updateMany).not.toHaveBeenCalled();
		expect(mockPrisma.pushSchedule.deleteMany).not.toHaveBeenCalled();
	});

	it('touches no subscription when the token names no account', async () => {
		verifyToken.mockRejectedValue(new Error('expired'));

		expect(await callLogoutAll()).toBe(200);

		expect(forUser).not.toHaveBeenCalled();
		expect(mockPrisma.transaction).not.toHaveBeenCalled();
		expect(mockTx.userWebPushSubscription.updateMany).not.toHaveBeenCalled();
		expect(mockTx.pushSchedule.deleteMany).not.toHaveBeenCalled();
	});
});
