import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// POST creates a task list under the id the client chose. The client's queue sends
// a create again until it gets a success (a lost answer, an app closed in the
// middle of the request), so a second POST with the same id must answer with
// the stored row instead of failing on the duplicate key (which was a 500 on
// every attempt).

const mockDb = {
	taskList: { findFirst: vi.fn(), count: vi.fn(), updateMany: vi.fn(), create: vi.fn() }
};

/** The route's only way to the database: the client of the signed-in account. */
const forUser = vi.fn<(userId: string) => typeof mockDb>(() => mockDb);
vi.mock('@reborn/database', () => ({ forUser }));

vi.mock('@reborn/utils', () => ({
	createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

const verifyToken = vi.fn();
vi.mock('@reborn/auth/server', () => ({
	verifyToken: (...args: unknown[]) => verifyToken(...args)
}));

// ── Helpers ──────────────────────────────────────────────────────

async function post(body: unknown) {
	const handlers = await import('./+server');
	const event = {
		request: new Request('http://localhost/api/tasklists', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer access' },
			body: JSON.stringify(body)
		})
	};
	const response = await (handlers.POST as unknown as (event: unknown) => Promise<Response>)(event);
	return { status: response.status, body: await response.json() };
}

const LIST_ID = '22222222-2222-4222-8222-222222222222';

const REQUEST = {
	id: LIST_ID,
	name_encrypted: 'aXY=:bGlzdA==',
	order_index: 0,
	is_default: true
};

function storedList(overrides: Record<string, unknown> = {}) {
	return {
		id: LIST_ID,
		user_id: 'user-1',
		name_encrypted: 'aXY=:bGlzdA==',
		metadata_encrypted: null,
		order_index: 0,
		is_default: true,
		created_at: new Date('2026-12-26T10:00:00.000Z'),
		updated_at: new Date('2026-12-26T10:00:00.000Z'),
		deleted_at: null,
		sync_version: 0,
		...overrides
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	verifyToken.mockResolvedValue({ userId: 'user-1' });
	mockDb.taskList.findFirst.mockResolvedValue(null);
	mockDb.taskList.count.mockResolvedValue(0);
	mockDb.taskList.updateMany.mockResolvedValue({ count: 0 });
	mockDb.taskList.create.mockResolvedValue(storedList());
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/tasklists (reborn-task)', () => {
	it('creates a list under the id the client sent', async () => {
		const { status, body } = await post(REQUEST);

		expect(status).toBe(201);
		expect(body.data.id).toBe(LIST_ID);
		expect(forUser).toHaveBeenCalledWith('user-1');
		expect(mockDb.taskList.create.mock.calls[0][0].data).toMatchObject({
			id: LIST_ID,
			user_id: 'user-1',
			is_default: true
		});
	});

	it('answers a repeated create with the stored list and leaves the other lists alone', async () => {
		mockDb.taskList.findFirst.mockResolvedValueOnce(storedList({ sync_version: 2 }));
		mockDb.taskList.count.mockResolvedValue(3);

		const { status, body } = await post(REQUEST);

		expect(status).toBe(200);
		expect(body.success).toBe(true);
		expect(body.data).toMatchObject({ id: LIST_ID, sync_version: 2, sync_status: 'synced' });
		// Looked up among the caller's own lists only.
		expect(mockDb.taskList.findFirst).toHaveBeenCalledWith({
			where: { id: LIST_ID, user_id: 'user-1' }
		});
		expect(mockDb.taskList.create).not.toHaveBeenCalled();
		// The default-list bookkeeping of a real create must not run.
		expect(mockDb.taskList.count).not.toHaveBeenCalled();
		expect(mockDb.taskList.updateMany).not.toHaveBeenCalled();
	});

	it('answers 401 without a valid access token', async () => {
		verifyToken.mockResolvedValue(null);

		expect((await post(REQUEST)).status).toBe(401);
		expect(forUser).not.toHaveBeenCalled();
	});
});
