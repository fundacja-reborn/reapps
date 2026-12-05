import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// DELETE ends one browser's reminders (notifications turned off, logout): the
// subscription goes inactive and its pending schedule is dropped, so no
// reminder time stays on the server for a browser that is never woken. Only
// the caller's own subscription is touched.

const mockPrisma = {
	userWebPushSubscription: { updateMany: vi.fn() },
	pushSchedule: { deleteMany: vi.fn() },
	$transaction: vi.fn(async (operations: Promise<unknown>[]) => Promise.all(operations))
};

vi.mock('@reborn/database', () => ({ prisma: mockPrisma }));

vi.mock('@reborn/utils', () => ({
	createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

const verifyToken = vi.fn();
vi.mock('@reborn/auth/server', () => ({
	verifyToken: (...args: unknown[]) => verifyToken(...args)
}));

// ── Helpers ──────────────────────────────────────────────────────

async function callDelete(body: unknown) {
	const { DELETE } = await import('./+server');
	const event = {
		request: new Request('http://localhost/api/notifications/subscribe', {
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer access' },
			body: JSON.stringify(body)
		})
	};
	const response = await (DELETE as unknown as (event: unknown) => Promise<Response>)(event);
	return response.status;
}

beforeEach(() => {
	vi.clearAllMocks();
	verifyToken.mockResolvedValue({ userId: 'user-1' });
	mockPrisma.userWebPushSubscription.updateMany.mockResolvedValue({ count: 1 });
	mockPrisma.pushSchedule.deleteMany.mockResolvedValue({ count: 4 });
});

// ── Tests ────────────────────────────────────────────────────────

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
		expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
	});

	it('refuses without a signed-in account', async () => {
		verifyToken.mockRejectedValue(new Error('expired'));

		expect(await callDelete({ endpoint: 'https://push.example/abc' })).toBe(401);
		expect(mockPrisma.userWebPushSubscription.updateMany).not.toHaveBeenCalled();
		expect(mockPrisma.pushSchedule.deleteMany).not.toHaveBeenCalled();
	});
});
