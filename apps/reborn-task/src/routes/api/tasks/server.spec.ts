import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// POST creates a task under the id the client chose. The client's queue sends
// a create again until it gets a success (a lost answer, an app closed in the
// middle of the request), so a second POST with the same id must answer with
// the stored row instead of failing on the duplicate key (which was a 500 on
// every attempt).

const mockDb = {
	task: { findFirst: vi.fn(), create: vi.fn() },
	taskList: { findFirst: vi.fn() }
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
		request: new Request('http://localhost/api/tasks', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer access' },
			body: JSON.stringify(body)
		})
	};
	const response = await (handlers.POST as unknown as (event: unknown) => Promise<Response>)(event);
	return { status: response.status, body: await response.json() };
}

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const LIST_ID = '22222222-2222-4222-8222-222222222222';

const REQUEST = {
	id: TASK_ID,
	task_list_id: LIST_ID,
	title_encrypted: 'aXY=:dGl0bGU=',
	metadata_encrypted: 'aXY=:bWV0YQ=='
};

function storedTask(overrides: Record<string, unknown> = {}) {
	return {
		id: TASK_ID,
		user_id: 'user-1',
		task_list_id: LIST_ID,
		title_encrypted: 'aXY=:dGl0bGU=',
		description_encrypted: null,
		metadata_encrypted: 'aXY=:bWV0YQ==',
		recurrence_rule_encrypted: null,
		parent_task_id: null,
		is_template: 0,
		position: 10000,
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
	mockDb.task.findFirst.mockResolvedValue(null);
	mockDb.task.create.mockResolvedValue(storedTask());
	mockDb.taskList.findFirst.mockResolvedValue({ id: LIST_ID, user_id: 'user-1' });
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/tasks (reborn-task)', () => {
	it('creates a task under the id the client sent', async () => {
		const { status, body } = await post(REQUEST);

		expect(status).toBe(201);
		expect(body.data.id).toBe(TASK_ID);
		expect(forUser).toHaveBeenCalledWith('user-1');
		expect(mockDb.task.create).toHaveBeenCalledTimes(1);
		expect(mockDb.task.create.mock.calls[0][0].data).toMatchObject({
			id: TASK_ID,
			user_id: 'user-1',
			task_list_id: LIST_ID
		});
	});

	it('answers a repeated create with the stored task instead of creating it again', async () => {
		// Edited from another device since the first create got through.
		mockDb.task.findFirst.mockResolvedValueOnce(
			storedTask({ title_encrypted: 'aXY=:bmV3ZXI=', sync_version: 3 })
		);

		const { status, body } = await post(REQUEST);

		expect(status).toBe(200);
		expect(body.success).toBe(true);
		expect(body.data).toMatchObject({
			id: TASK_ID,
			title_encrypted: 'aXY=:bmV3ZXI=',
			sync_version: 3,
			sync_status: 'synced'
		});
		// Looked up among the caller's own tasks only.
		expect(mockDb.task.findFirst).toHaveBeenCalledWith({
			where: { id: TASK_ID, user_id: 'user-1' }
		});
		expect(mockDb.task.create).not.toHaveBeenCalled();
		expect(mockDb.taskList.findFirst).not.toHaveBeenCalled();
	});

	it('answers with the stored task even when its list is gone by now', async () => {
		mockDb.task.findFirst.mockResolvedValueOnce(storedTask());
		mockDb.taskList.findFirst.mockResolvedValue(null);

		expect((await post(REQUEST)).status).toBe(200);
	});

	it('still refuses a new task for a list the account does not have', async () => {
		mockDb.taskList.findFirst.mockResolvedValue(null);

		const { status, body } = await post(REQUEST);

		expect(status).toBe(404);
		expect(body.error).toBe('List not found');
		expect(mockDb.task.create).not.toHaveBeenCalled();
	});

	it('does not look for an existing task when the client sent no id', async () => {
		const { id: _id, ...withoutId } = REQUEST;

		expect((await post(withoutId)).status).toBe(201);
		// Only the position lookup, never one by id.
		for (const [args] of mockDb.task.findFirst.mock.calls) {
			expect(args.where).not.toHaveProperty('id');
		}
	});

	it('answers 401 without a valid access token', async () => {
		verifyToken.mockResolvedValue(null);

		expect((await post(REQUEST)).status).toBe(401);
		expect(forUser).not.toHaveBeenCalled();
	});
});
