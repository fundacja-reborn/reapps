import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createLogger } from '@reborn/utils';
import { verifyToken } from '@reborn/auth/server';
import { forUser, isRowSecurityDenied } from '@reborn/database';
import { validateBody, schemas } from '@reborn/types';
import { notificationLimiter } from '$lib/server/rate-limit';

const logger = createLogger('NotificationsSubscribe');

/**
 * Most active push subscriptions one account keeps. Each one is a browser
 * profile with notifications on, and every reminder is written once per
 * active subscription (`schedule` fans out), so the cap also bounds that
 * fan-out. Saving one more deactivates the least recently saved ones
 * (`last_used_at`): a browser still in use re-saves its subscription at every
 * app start, so what drops out is a browser that has not opened re/task for
 * the longest time, and it comes back on its next start.
 */
const MAX_ACTIVE_SUBSCRIPTIONS_PER_USER = 20;

async function getUserId(authHeader: string | null): Promise<string | null> {
	const token = authHeader?.replace('Bearer ', '');
	if (!token) return null;
	try {
		const data = await verifyToken(token, 'access');
		return data?.userId ?? null;
	} catch {
		return null;
	}
}

/**
 * POST /api/notifications/subscribe
 * Save a Web Push subscription for the current user.
 */
export const POST: RequestHandler = async ({ request }) => {
	try {
		const userId = await getUserId(request.headers.get('authorization'));
		if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
		const db = forUser(userId);

		if (!notificationLimiter.check(userId)) {
			const retryAfter = notificationLimiter.retryAfter(userId);
			return json(
				{ success: false, error: 'Too many requests. Please try again later.' },
				{ status: 429, headers: { 'Retry-After': String(retryAfter) } }
			);
		}

		const body = await request.json();
		const validation = validateBody(schemas.WebPushSubscriptionSchema, body);
		if (!validation.success) {
			return json({ success: false, error: validation.error }, { status: 400 });
		}

		const { endpoint, keys, device_info_encrypted } = validation.data;

		// Ownership check: if subscription exists for another user, reject
		const existing = await db.userWebPushSubscription.findUnique({
			where: { endpoint },
			select: { user_id: true }
		});
		if (existing && existing.user_id !== userId) {
			return json({ success: false, error: 'Forbidden' }, { status: 403 });
		}

		try {
			await db.transaction(async (tx) => {
				// Upsert by endpoint (same browser may re-subscribe)
				await tx.userWebPushSubscription.upsert({
					where: { endpoint },
					create: {
						user_id: userId,
						endpoint,
						keys_encrypted: JSON.stringify(keys),
						device_info_encrypted: device_info_encrypted ?? null,
						is_active: true
					},
					update: {
						keys_encrypted: JSON.stringify(keys),
						device_info_encrypted: device_info_encrypted ?? null,
						is_active: true
					}
				});

				// Keep the newest MAX_ACTIVE_SUBSCRIPTIONS_PER_USER; the row just
				// saved is the newest (`last_used_at` is @updatedAt). The rest go
				// inactive with their pending schedule, like DELETE below.
				const surplus = await tx.userWebPushSubscription.findMany({
					where: { user_id: userId, is_active: true },
					orderBy: [{ last_used_at: 'desc' }, { id: 'asc' }],
					skip: MAX_ACTIVE_SUBSCRIPTIONS_PER_USER,
					select: { id: true }
				});
				if (surplus.length > 0) {
					const ids = surplus.map((sub) => sub.id);
					await tx.userWebPushSubscription.updateMany({
						where: { id: { in: ids }, user_id: userId },
						data: { is_active: false }
					});
					await tx.pushSchedule.deleteMany({
						where: { subscription_id: { in: ids }, user_id: userId, sent_at: null }
					});
				}
			});
		} catch (error) {
			// Row Level Security hides a subscription of another account from the
			// lookup above (two accounts in one browser share an endpoint), so the
			// upsert reaches that row and the database refuses the write. Nothing
			// else in this transaction can be refused: the rest touches own rows.
			if (isRowSecurityDenied(error)) {
				return json({ success: false, error: 'Forbidden' }, { status: 403 });
			}
			throw error;
		}

		return json({ success: true });
	} catch (error: unknown) {
		logger.error('Subscribe error:', error);
		return json({ success: false, error: 'Internal server error' }, { status: 500 });
	}
};

/**
 * DELETE /api/notifications/subscribe
 * Deactivate a Web Push subscription (notifications turned off, logout) and
 * drop its pending schedule: an inactive subscription is never woken, so the
 * rows would only keep reminder times on the server.
 */
export const DELETE: RequestHandler = async ({ request }) => {
	try {
		const userId = await getUserId(request.headers.get('authorization'));
		if (!userId) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
		const db = forUser(userId);

		if (!notificationLimiter.check(userId)) {
			const retryAfter = notificationLimiter.retryAfter(userId);
			return json(
				{ success: false, error: 'Too many requests. Please try again later.' },
				{ status: 429, headers: { 'Retry-After': String(retryAfter) } }
			);
		}

		const validation = validateBody(schemas.WebPushUnsubscribeSchema, await request.json());
		if (!validation.success) {
			return json({ success: false, error: validation.error }, { status: 400 });
		}
		const { endpoint } = validation.data;

		await db.transaction(async (tx) => {
			await tx.userWebPushSubscription.updateMany({
				where: { user_id: userId, endpoint },
				data: { is_active: false }
			});
			await tx.pushSchedule.deleteMany({
				where: { user_id: userId, sent_at: null, subscription: { is: { endpoint } } }
			});
		});

		return json({ success: true });
	} catch (error: unknown) {
		logger.error('Unsubscribe error:', error);
		return json({ success: false, error: 'Internal server error' }, { status: 500 });
	}
};
