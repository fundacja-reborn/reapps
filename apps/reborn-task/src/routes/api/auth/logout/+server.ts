import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createLogger } from '@reborn/utils';
import {
	handleLogout,
	createDefaultHandlerOptions,
	verifyToken,
	NATIVE_SESSION_HEADER
} from '@reborn/auth/server';
import { forLogin, forRefreshToken, forUser } from '@reborn/database';

const logger = createLogger('AuthLogout');

/**
 * The refresh token a native shell sends in the body. The web client sends no
 * body (its token is the httpOnly cookie), so a missing or malformed body means
 * "no token", never an error: logout must not fail on it.
 */
async function readBodyRefreshToken(request: Request): Promise<string | undefined> {
	try {
		const body = (await request.json()) as { refresh_token?: unknown } | null;
		const token = body?.refresh_token;
		return typeof token === 'string' && token.length > 0 && token.length <= 2048
			? token
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * POST /api/auth/logout - end the session of THIS device only.
 *
 * Other devices keep their sessions; ending all of them is `/logout-all`. The
 * device names its session with what it holds. Web: the httpOnly `refresh_token`
 * and `session_id` cookies. Native: no cookie reaches this cross-site call, so the
 * shell sends its refresh token in the body and its session id in a header.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	try {
		// Get token to identify user
		const authHeader = request.headers.get('authorization');
		const token = authHeader?.replace('Bearer ', '');

		let userId: string | undefined;

		if (token) {
			try {
				const tokenData = await verifyToken(token, 'access');
				userId = tokenData?.userId;
			} catch (error: unknown) {
				// Token might be invalid, but we still want to clear cookies
				logger.warn('Invalid token during logout:', error);
			}
		}

		// End the session of THIS device only: the web names it with its httpOnly
		// cookies, a native shell with its body token and session header. Other
		// devices keep their sessions; ending all of them is /logout-all. With an
		// expired access token the refresh token alone still names the user. A
		// session id never does, not even the httpOnly cookie: it is not a secret
		// (audit 015 O68), so it only narrows an otherwise authorised logout.
		const sessionId =
			cookies.get('session_id') ?? request.headers.get(NATIVE_SESSION_HEADER) ?? undefined;
		const refreshToken = cookies.get('refresh_token') ?? (await readBodyRefreshToken(request));
		if (userId || refreshToken) {
			const result = await handleLogout(
				userId,
				// The handler reads the presented refresh token by its value, then
				// ends the token family and the device's UserSession as its account.
				createDefaultHandlerOptions({ forUser, forLogin, forRefreshToken }),
				token,
				{ refreshToken, sessionId }
			);

			if (!result.success) {
				logger.warn('Logout handler failed:', result.error);
			}
		}

		// Clear the auth cookies regardless. The access token is not one of them:
		// it lives in localStorage (@reborn/auth auth-fetch), so logout revokes it
		// server-side instead of deleting it here. (Audit 014 O67.)
		cookies.delete('refresh_token', {
			path: '/'
		});

		cookies.delete('session_id', {
			path: '/'
		});

		logger.info('User logged out successfully');

		return json({
			success: true,
			message: 'Logged out successfully'
		});
	} catch (error: unknown) {
		logger.error('Logout error:', error);
		return json({ success: false, error: 'Internal server error' }, { status: 500 });
	}
};
