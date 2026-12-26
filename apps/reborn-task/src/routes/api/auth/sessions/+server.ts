import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createLogger } from '@reborn/utils';
import {
	activeSessionsWhere,
	NATIVE_SESSION_HEADER,
	staleSessionsWhere,
	verifyToken
} from '@reborn/auth/server';
import { forUser } from '@reborn/database';

const logger = createLogger('Sessions');

async function getTokenInfo(
	authHeader: string | null
): Promise<{ userId: string; sessionId?: string } | null> {
	const token = authHeader?.replace('Bearer ', '');
	if (!token) return null;
	try {
		const data = await verifyToken(token, 'access');
		if (!data?.userId) return null;
		return { userId: data.userId, sessionId: data.sessionId };
	} catch {
		return null;
	}
}

/**
 * GET /api/auth/sessions
 * Returns list of active sessions for the current user
 */
export const GET: RequestHandler = async ({ request, cookies }) => {
	try {
		const info = await getTokenInfo(request.headers.get('authorization'));
		if (!info) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
		const db = forUser(info.userId);

		// Use session_id cookie (set at login) - JWT sessionId is a random UUID that
		// never matches UserSession.id, so cookie is the reliable source. A native
		// shell never delivers that cookie cross-site and names its session in a
		// header instead; it only picks which row is highlighted as "this device".
		const currentSessionId =
			cookies.get('session_id') ?? request.headers.get(NATIVE_SESSION_HEADER) ?? null;

		// The devices that can still reach the account: active sessions that hold
		// a usable refresh token (audit 015 N2).
		const now = new Date();
		const sessions = await db.userSession.findMany({
			where: activeSessionsWhere(info.userId, now),
			orderBy: { login_at: 'desc' },
			select: { id: true, login_at: true, expires_at: true, device_info_encrypted: true }
		});

		// Piggyback cleanup: remove stale sessions (non-blocking). Never one that
		// still holds a usable refresh token.
		db.userSession
			.deleteMany({ where: staleSessionsWhere(info.userId, now) })
			.then((result: { count: number }) => {
				if (result.count > 0)
					logger.info(`Cleaned up ${result.count} expired sessions for user ${info.userId}`);
			})
			.catch((err: unknown) => logger.debug('Session cleanup failed:', err));

		return json({ success: true, data: sessions, currentSessionId });
	} catch (error: unknown) {
		logger.error('Get sessions error:', error);
		return json({ success: false, error: 'Internal server error' }, { status: 500 });
	}
};
