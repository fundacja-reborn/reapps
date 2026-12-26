import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createLogger } from '@reborn/utils';
import { forUser } from '@reborn/database';
import { activeSessionsWhere, staleSessionsWhere } from '@reborn/auth/server';
import { getTokenInfo } from '$lib/server/auth';

const logger = createLogger('Notes-Sessions');

/** GET /api/auth/sessions - list active sessions */
export const GET: RequestHandler = async ({ request, cookies }) => {
  try {
    const info = await getTokenInfo(request.headers.get('authorization'));
    if (!info) return json({ success: false, error: 'Unauthorized' }, { status: 401 });
    const db = forUser(info.userId);

    // Use session_id cookie (set at login) - JWT sessionId is a random UUID that
    // never matches UserSession.id, so cookie is the reliable source. Native
    // clients can't deliver that cookie cross-site, so they send it as a header
    // (display-only: the list is already user-scoped via the Bearer token).
    const currentSessionId =
      cookies.get('session_id') ?? request.headers.get('x-reborn-session-id') ?? null;

    // The devices that can still reach the account: active sessions that hold a
    // usable refresh token (audit 015 N2).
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
      .then((result) => {
        if (result.count > 0)
          logger.info(`Cleaned up ${result.count} expired sessions for user ${info.userId}`);
      })
      .catch((err: unknown) => logger.debug('Session cleanup failed:', err));

    return json({
      success: true,
      data: sessions,
      currentSessionId
    });
  } catch (error: unknown) {
    logger.error('Get sessions error:', error);
    return json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
};
