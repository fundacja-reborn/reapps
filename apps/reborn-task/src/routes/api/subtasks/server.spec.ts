import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// POST creates a subtask under the id the client chose. The client's queue sends
// a create again until it gets a success (a lost answer, an app closed in the
// middle of the request), so a second POST with the same id must answer with
// the stored row instead of failing on the duplicate key (which was a 500 on
// every attempt).

const mockDb = {
	subTask: { findFirst: vi.fn(), create: vi.fn() },
	task: { findFirst: vi.fn() }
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
		request: new Request('http://localhost/api/subtasks', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer access' },
			body: JSON.stringify(body)
		})
	};
	const response = await (handlers.POST as unknown as (event: unknown) => Promise<Response>)(event);
	return { status: response.status, body: await response.json() };
}

const SUBTASK_ID = '33333333-3333-4333-8333-333333333333';
const TASK_ID = '11111111-1111-4111-8111-111111111111';

const REQUEST = {
	id: SUBTASK_ID,
	task_id: TASK_ID,
	name_encrypted: 'aXY=:c3VidGFzaw=='
};

function storedSubtask(overrides: Record<string, unknown> = {}) {
	return {
		id: SUBTASK_ID,
		task_id: TASK_ID,
		name_encrypted: 'aXY=:c3VidGFzaw==',
		metadata_encrypted: null,
		position: 1000,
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
	mockDb.subTask.findFirst.mockResolvedValue(null);
	mockDb.subTask.create.mockResolvedValue(storedSubtask());
	mockDb.task.findFirst.mockResolvedValue({ id: TASK_ID, user_id: 'user-1' });
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/subtasks (reborn-task)', () => {
	it('creates a subtask under the id the client sent', async () => {
		const { status, body } = await post(REQUEST);

		expect(status).toBe(201);
		expect(body.data.id).toBe(SUBTASK_ID);
		expect(forUser).toHaveBeenCalledWith('user-1');
		expect(mockDb.subTask.create.mock.calls[0][0].data).toMatchObject({
			id: SUBTASK_ID,
			task_id: TASK_ID
		});
	});

	it('answers a repeated create with the stored subtask instead of creating it again', async () => {
		mockDb.subTask.findFirst.mockResolvedValueOnce({
			...storedSubtask({ sync_version: 4 }),
			task: { user_id: 'user-1' }
		});

		const { status, body } = await post(REQUEST);

		expect(status).toBe(200);
		expect(body.success).toBe(true);
		expect(body.data).toMatchObject({
			id: SUBTASK_ID,
			task_id: TASK_ID,
			user_id: 'user-1',
			sync_version: 4,
			sync_status: 'synced'
		});
		expect(mockDb.subTask.create).not.toHaveBeenCalled();
		expect(mockDb.task.findFirst).not.toHaveBeenCalled();
	});

	it('does not answer with a subtask of another account', async () => {
		mockDb.subTask.findFirst.mockResolvedValueOnce({
			...storedSubtask(),
			task: { user_id: 'user-2' }
		});
		mockDb.task.findFirst.mockResolvedValue(null);

		const { status, body } = await post(REQUEST);

		expect(status).toBe(404);
		expect(body.error).toBe('Task not found');
		expect(body.data).toBeUndefined();
	});

	it('answers 401 without a valid access token', async () => {
		verifyToken.mockResolvedValue(null);

		expect((await post(REQUEST)).status).toBe(401);
		expect(forUser).not.toHaveBeenCalled();
	});
});
