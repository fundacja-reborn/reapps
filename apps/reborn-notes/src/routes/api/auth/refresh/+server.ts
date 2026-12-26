import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createLogger } from '@reborn/utils';
import {
  handleRefreshToken,
  createDefaultHandlerOptions,
  REFRESH_TOKEN_TTL_SECONDS
} from '@reborn/auth/server';
import { forLogin, forRefreshToken, forUser } from '@reborn/database';

const logger = createLogger('NotesAuthRefresh');

// CONTRACT: `cookies.get('refresh_token')` returns the value after
// `cookie.parse()` (the override-pinned `cookie@0.7.2` package). That parser:
//   - strips a pair of surrounding `"` (RFC 6265 quoted-string), and
//   - runs `decodeURIComponent` on any value containing `%` (falling back to
//     the raw string if the decode throws).
// The returned value is passed 1:1 into `findUnique({ where: { token } })`,
// so the DB row must hold exactly the string that `cookies.set(name, value)`
// originally serialized. A parser regression (e.g. cookie@1.x stopped
// auto-unquoting) silently invalidates every existing session.
// Round-trip test: ./server.spec.ts (covers 4 variants - baseline, `=`
// padding, surrounding quotes, URL-encoded `%20`).
export const POST: RequestHandler = async ({ cookies }) => {
  try {
    // Read refresh token exclusively from httpOnly cookie - never from request body.
    // This ensures the token is not exposed to client-side JS (XSS protection).
    const refreshToken = cookies.get('refresh_token');

    if (!refreshToken) {
      return json({ success: false, error: 'No refresh token provided' }, { status: 401 });
    }

    const result = await handleRefreshToken(
      { refresh_token: refreshToken },
      // The handler reads the token by its value, then rotates it and slides
      // the device's session (audit 015 N2) as the account the token names.
      createDefaultHandlerOptions({ forUser, forLogin, forRefreshToken })
    );

    if (result.success && result.data?.refreshToken) {
      cookies.set('refresh_token', result.data.refreshToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: REFRESH_TOKEN_TTL_SECONDS,
        path: '/'
      });

      // Renew the session cookie with the token's session: it used to be set only
      // at login and expired after 30 days while the refresh token lived on, and
      // a token that just got its first session needs it named.
      if (result.sessionId) {
        cookies.set('session_id', result.sessionId, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          maxAge: REFRESH_TOKEN_TTL_SECONDS,
          path: '/'
        });
      }

      const { refreshToken: newRefreshToken, accessToken, ...responseData } = result.data;
      return json({
        success: true,
        data: {
          ...responseData,
          access_token: accessToken
          // refresh_token is sent exclusively via httpOnly cookie - never in response body
        }
      });
    } else {
      // `code` (account_deleted) rides the 401: see RefreshTokenResult.
      return json(
        {
          success: false,
          error: result.error || 'Token refresh failed',
          ...(result.code ? { code: result.code } : {})
        },
        { status: 401 }
      );
    }
  } catch (error: unknown) {
    logger.error('Token refresh error:', error);
    return json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
};
