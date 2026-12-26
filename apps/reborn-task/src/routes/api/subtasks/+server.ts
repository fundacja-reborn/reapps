import type { RequestHandler } from '@sveltejs/kit';
import { json } from '@sveltejs/kit';
import { forUser, type SubTask } from '@reborn/database';
import { createLogger } from '@reborn/utils';
import { validateBody, schemas, type SubtaskEncrypted } from '@reborn/types';
import { getUserFromToken } from '$lib/server/auth';
import { apiErrorResponse } from '$lib/server/api-error';

const logger = createLogger('SubtasksAPI');

/** A subtask row in the wire format the client stores. */
function toSubtaskResponse(subtask: SubTask, userId: string): SubtaskEncrypted {
	return {
		id: subtask.id,
		task_id: subtask.task_id,
		name_encrypted: subtask.name_encrypted,
		metadata_encrypted: subtask.metadata_encrypted ?? undefined,
		position: subtask.position,
		user_id: userId,
		created_at: subtask.created_at.toISOString(),
		updated_at: subtask.updated_at.toISOString(),
		deleted_at: subtask.deleted_at?.toISOString() ?? null,
		sync_status: 'synced' as const,
		last_sync_at: new Date().toISOString(),
		sync_version: subtask.sync_version
	};
}

export const GET: RequestHandler = async ({ request, url }) => {
	try {
		const userId = await getUserFromToken(request.headers.get('authorization'));

		if (!userId) {
			return json(
				{
					success: false,
					error: 'Unauthorized'
				},
				{ status: 401 }
			);
		}

		const db = forUser(userId);

		// Optional task filter for subtasks
		const taskId = url.searchParams.get('task_id');

		let subtasks: Array<{
			id: string;
			task_id: string;
			name_encrypted: string;
			metadata_encrypted: string | null;
			position: number;
			sync_version: number;
			created_at: Date;
			updated_at: Date;
			deleted_at: Date | null;
		}>;

		if (taskId) {
			// Get subtasks for specific task
			// Verify task belongs to user
			const task = await db.task.findFirst({
				where: {
					id: taskId,
					user_id: userId
				}
			});

			if (!task) {
				return json(
					{
						success: false,
						error: 'Task not found'
					},
					{ status: 404 }
				);
			}

			// Fetch all non-deleted subtasks for the task
			subtasks = await db.subTask.findMany({
				where: {
					task_id: taskId,
					deleted_at: null
				},
				orderBy: { position: 'asc' }
			});

			logger.info(`Fetched ${subtasks.length} subtasks for task ${taskId}`);
		} else {
			// Get all subtasks for user (for sync)
			// First get all user's tasks
			const userTasks = await db.task.findMany({
				where: {
					user_id: userId,
					deleted_at: null
				},
				select: { id: true }
			});

			const taskIds = userTasks.map((t: { id: string }) => t.id);

			// If user has no tasks, return empty array
			if (taskIds.length === 0) {
				logger.info(`No tasks found for user ${userId}, returning empty subtasks`);
				subtasks = [];
			} else {
				// Then get all non-deleted subtasks for those tasks
				subtasks = await db.subTask.findMany({
					where: {
						task_id: { in: taskIds },
						deleted_at: null
					},
					orderBy: [{ task_id: 'asc' }, { position: 'asc' }]
				});

				logger.info(`Fetched ${subtasks.length} subtasks for user ${userId}`);
			}
		}

		// Map to wire format - is_completed is inside metadata_encrypted
		const subtasksResponse: SubtaskEncrypted[] = subtasks.map((subtask) => ({
			id: subtask.id,
			task_id: subtask.task_id,
			name_encrypted: subtask.name_encrypted,
			metadata_encrypted: subtask.metadata_encrypted ?? undefined,
			position: subtask.position,
			user_id: userId,
			created_at: subtask.created_at.toISOString(),
			updated_at: subtask.updated_at.toISOString(),
			deleted_at: subtask.deleted_at?.toISOString() ?? null,
			sync_status: 'synced' as const,
			last_sync_at: new Date().toISOString(),
			sync_version: subtask.sync_version
		}));

		return json({
			success: true,
			data: subtasksResponse
		});
	} catch (error: unknown) {
		return apiErrorResponse(error, logger, 'GET /api/subtasks');
	}
};

export const POST: RequestHandler = async ({ request }) => {
	try {
		const userId = await getUserFromToken(request.headers.get('authorization'));

		if (!userId) {
			return json(
				{
					success: false,
					error: 'Unauthorized'
				},
				{ status: 401 }
			);
		}

		const db = forUser(userId);

		const body = await request.json();
		const validation = validateBody(schemas.CreateSubtaskRequestSchema, body);
		if (!validation.success) {
			return json(
				{ success: false, error: validation.error, details: validation.details },
				{ status: 400 }
			);
		}
		const data = validation.data;

		// A create that is sent again finds the subtask already here (the first
		// request got through and its answer was lost). Answer with the subtask
		// as it is now instead of failing on the duplicate id.
		if (data.id) {
			const existing = await db.subTask.findFirst({
				where: { id: data.id },
				include: { task: { select: { user_id: true } } }
			});
			if (existing && existing.task.user_id === userId) {
				logger.info(`Subtask ${existing.id} already exists - create answered with it`);
				return json({ success: true, data: toSubtaskResponse(existing, userId) });
			}
		}

		// Verify task belongs to user
		const task = await db.task.findFirst({
			where: {
				id: data.task_id,
				user_id: userId
			}
		});

		if (!task) {
			return json(
				{
					success: false,
					error: 'Task not found'
				},
				{ status: 404 }
			);
		}

		// Get the highest order_index for the task
		const maxOrderSubtask = await db.subTask.findFirst({
			where: {
				task_id: data.task_id
			},
			orderBy: { position: 'desc' }
		});

		const nextPosition = maxOrderSubtask ? maxOrderSubtask.position + 1000 : 1000;

		// Create the subtask - is_completed inside metadata_encrypted
		const subtask = await db.subTask.create({
			data: {
				id: data.id || undefined,
				task_id: data.task_id,
				name_encrypted: data.name_encrypted,
				metadata_encrypted: data.metadata_encrypted || null,
				position: data.position ?? nextPosition
			}
		});

		logger.info(`Created subtask ${subtask.id} for task ${data.task_id}`);

		return json(
			{
				success: true,
				data: toSubtaskResponse(subtask, userId)
			},
			{ status: 201 }
		);
	} catch (error: unknown) {
		return apiErrorResponse(error, logger, 'POST /api/subtasks');
	}
};
