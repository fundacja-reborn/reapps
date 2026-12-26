import { building } from '$app/environment';
import { json } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import {
  authLimiter,
  refreshLimiter,
  registerLimiter,
  powLimiter,
  dataLimiter
} from '$lib/server/rate-limit';
import { getClientIp } from '$lib/server/client-ip';
import { verifyToken } from '@reborn/auth/server';
import { accountExists } from '$lib/server/auth';
import {
  findIdempotencyKey,
  storeIdempotencyResponse,
  cleanupExpiredKeys,
  cleanupExpiredShares,
  warnIfRowSecurityIsBypassed
} from '@reborn/database';
import { createLogger } from '@reborn/utils';
import { escAttr, injectShareMeta } from '$lib/server/share-og';
import { getAppLoadingStrings } from '$lib/server/app-loading-strings';
// Dependency-free subpath (no svelte-i18n / translation bundles on the server).
import { getTextDirection } from '@reborn/i18n/direction';
import { DEFAULT_LOCALE, isSupportedLocale, type SupportedLocale } from '@reborn/i18n/config';

const logger = createLogger('hooks.server');

// One warning in the log when the role this server connects to the database as
// is exempt from Row Level Security (a superuser or the owner of the tables).
if (!building && process.env.NODE_ENV !== 'test') {
  void warnIfRowSecurityIsBypassed();
}

// ── Rate-limited auth routes ──────────────────────────────────────

const BASE = process.env.PUBLIC_BASE_PATH ?? '';
const RATE_LIMITED_AUTH = new Set([`${BASE}/api/auth/login`, `${BASE}/api/auth/2fa/verify`]);
const RATE_LIMITED_REFRESH = new Set([
  `${BASE}/api/auth/refresh`,
  // Native (Capacitor) refresh takes the token in the body instead of the
  // cookie but is the same unauthenticated DB-hitting operation (audit 012 N1).
  `${BASE}/api/auth/refresh-native`,
  // Logout looks up the refresh token it is given without any other proof
  // (an expired access token must not block it), so it shares the budget
  // (audit 015 O71).
  `${BASE}/api/auth/logout`
]);
const RATE_LIMITED_REGISTER = new Set([`${BASE}/api/auth/register`]);
const RATE_LIMITED_POW = new Set([`${BASE}/api/auth/pow`]);

/** Maximum request body size: 1 MB. Larger payloads are rejected immediately. */
const MAX_BODY_BYTES = 1 * 1024 * 1024;

// ── Rate limiting ─────────────────────────────────────────────────

const rateLimitHandle: Handle = async ({ event, resolve }) => {
  const { pathname } = event.url;

  if (event.request.method === 'POST') {
    if (RATE_LIMITED_AUTH.has(pathname)) {
      const ip = getClientIp(event);
      if (!authLimiter.check(ip)) {
        const retryAfter = authLimiter.retryAfter(ip);
        return json(
          { success: false, error: 'Too many requests. Please try again later.' },
          { status: 429, headers: { 'Retry-After': String(retryAfter) } }
        );
      }
    }

    if (RATE_LIMITED_REFRESH.has(pathname)) {
      const ip = getClientIp(event);
      if (!refreshLimiter.check(ip)) {
        const retryAfter = refreshLimiter.retryAfter(ip);
        return json(
          { success: false, error: 'Too many requests. Please try again later.' },
          { status: 429, headers: { 'Retry-After': String(retryAfter) } }
        );
      }
    }

    if (RATE_LIMITED_REGISTER.has(pathname)) {
      const ip = getClientIp(event);
      if (!registerLimiter.check(ip)) {
        const retryAfter = registerLimiter.retryAfter(ip);
        return json(
          { success: false, error: 'Too many requests. Please try again later.' },
          { status: 429, headers: { 'Retry-After': String(retryAfter) } }
        );
      }
    }
  }

  if (event.request.method === 'GET') {
    if (RATE_LIMITED_POW.has(pathname)) {
      const ip = getClientIp(event);
      if (!powLimiter.check(ip)) {
        const retryAfter = powLimiter.retryAfter(ip);
        return json(
          { success: false, error: 'Too many requests. Please try again later.' },
          { status: 429, headers: { 'Retry-After': String(retryAfter) } }
        );
      }
    }
  }

  return resolve(event);
};

// ── Request size limit ────────────────────────────────────────────

const requestSizeHandle: Handle = async ({ event, resolve }) => {
  const contentLength = event.request.headers.get('content-length');
  if (contentLength && parseInt(contentLength, 10) > MAX_BODY_BYTES) {
    return json({ success: false, error: 'Request body too large' }, { status: 413 });
  }
  return resolve(event);
};

// ── Authentication ────────────────────────────────────────────────

const authHandle: Handle = async ({ event, resolve }) => {
  try {
    // Get token from Authorization header (API requests)
    let token: string | undefined;
    const authHeader = event.request.headers.get('authorization');
    if (authHeader?.startsWith('Bearer ')) {
      token = authHeader.slice(7);
    }

    if (token) {
      const tokenData = await verifyToken(token, 'access');
      if (tokenData) {
        event.locals.userId = tokenData.userId;
        // The token outlives a deleted account by up to 15 minutes (see
        // accountExists). The refresh endpoints answer for themselves: they
        // are where the device learns why (`account_deleted`). A database
        // error lands in the catch below and the request goes on as before.
        if (
          !event.url.pathname.startsWith(`${BASE}/api/auth/refresh`) &&
          !(await accountExists(tokenData.userId))
        ) {
          return json({ success: false, error: 'Unauthorized' }, { status: 401 });
        }
      }
    }
  } catch {
    // Don't fail the request, just continue without auth
  }

  return resolve(event);
};

// ── Per-user data endpoint rate limiting ──────────────────────────

/**
 * Abuse backstop for every /api/ data route. Auth routes keep their own,
 * stricter per-IP limiters above; health and app-config are public, cheap and
 * polled by monitors, so they stay out. Runs AFTER authHandle so it can key by
 * the stable userId - an IP key would punish users behind one NAT while doing
 * nothing against an attacker rotating IPs. Unauthenticated hits (e.g. public
 * share views) fall back to the IP key; the dedicated per-route limiters
 * (sharePublicLimiter et al.) stay the tighter bound there.
 */
const DATA_RATE_EXEMPT = new Set([`${BASE}/api/health`, `${BASE}/api/app-config`]);

const dataRateLimitHandle: Handle = async ({ event, resolve }) => {
  const { pathname } = event.url;
  if (
    pathname.startsWith(`${BASE}/api/`) &&
    !pathname.startsWith(`${BASE}/api/auth/`) &&
    !DATA_RATE_EXEMPT.has(pathname)
  ) {
    const key = event.locals.userId ?? `ip:${getClientIp(event)}`;
    if (!dataLimiter.check(key)) {
      const retryAfter = dataLimiter.retryAfter(key);
      return json(
        { success: false, error: 'Too many requests. Please try again later.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
      );
    }
  }
  return resolve(event);
};

// ── Security headers ──────────────────────────────────────────────

const securityHandle: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);

  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set(
    'Permissions-Policy',
    'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()'
  );

  if (process.env.NODE_ENV === 'production') {
    response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    // CSP is managed by SvelteKit kit.csp (nonce-based) in svelte.config.js
  }

  return response;
};

// ── Idempotency ───────────────────────────────────────────────────

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const idempotencyHandle: Handle = async ({ event, resolve }) => {
  const idempotencyKey = event.request.headers.get('idempotency-key');
  if (!idempotencyKey) return resolve(event);

  const { method } = event.request;
  if (!MUTATION_METHODS.has(method)) return resolve(event);

  const { pathname } = event.url;
  if (pathname.includes('/api/auth/')) return resolve(event);

  // userId set by authHandle earlier in sequence
  const userId = event.locals.userId;
  if (!userId) return resolve(event);

  // Check for cached response
  const cached = await findIdempotencyKey(idempotencyKey, userId);
  if (cached) {
    return new Response(cached.response_body, {
      status: cached.response_status,
      headers: {
        'Content-Type': 'application/json',
        'X-Idempotent-Replay': 'true'
      }
    });
  }

  // Process request normally
  const response = await resolve(event);

  // Cache only successful responses - caching errors would make retries useless
  // (pushSilently reuses the same Idempotency-Key for all retry attempts)
  if (response.status >= 200 && response.status < 300) {
    const clone = response.clone();
    const body = await clone.text();
    // Not awaited: the response does not wait for the cache write. A failed
    // write (a database hiccup, a key another account already holds) costs a
    // retry its shortcut and nothing else, so it is logged, never thrown: an
    // unhandled rejection would end the server process.
    storeIdempotencyResponse(idempotencyKey, userId, method, pathname, response.status, body).catch(
      (error: unknown) => logger.warn('Storing the idempotency response failed:', error)
    );
  }

  // Lazy cleanup (~1% of requests)
  if (Math.random() < 0.01) {
    cleanupExpiredKeys().catch((error: unknown) =>
      logger.warn('Cleanup of expired idempotency keys failed:', error)
    );
  }

  return response;
};

// ── Lazy cleanup of expired / revoked share snapshots ─────────────
//
// Runs on ~0.5% of resolved requests, regardless of auth or method, so that
// public share reads also drive cleanup. Idempotency cleanup is fine to
// stay scoped to mutations.
const shareCleanupHandle: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  if (Math.random() < 0.005) {
    cleanupExpiredShares().catch((error: unknown) =>
      logger.warn('Cleanup of expired shares failed:', error)
    );
  }
  return response;
};

const SHARE_PATH_PREFIX = `${BASE}/s/`;

// Locale detection middleware. Also injects OG / description meta tags for
// the public share page (/s/<slug>) so link-unfurl bots (Signal, Slack,
// Discord, iMessage) show a localized "End-to-end encrypted snapshot of a
// note shared with you" preview. The bots fetch the URL with no cookies and
// usually no Accept-Language, so we fall back to 'en' by default. SSR is
// disabled app-wide (+layout.ts), so this transformPageChunk is the only
// chance to put crawler-visible metadata into the response.
const localeHandle: Handle = async ({ event, resolve }) => {
  const cookieLocale = event.cookies.get('locale');
  let locale: SupportedLocale = DEFAULT_LOCALE;

  if (isSupportedLocale(cookieLocale)) {
    locale = cookieLocale;
  } else {
    const acceptLanguage = event.request.headers.get('accept-language');
    if (acceptLanguage) {
      const languages = acceptLanguage
        .split(',')
        .map((lang) => lang.split(';')[0].trim().split('-')[0].toLowerCase());
      const match = languages.find(isSupportedLocale);
      if (match) locale = match;
    }
  }

  const isSharePage = event.url.pathname.startsWith(SHARE_PATH_PREFIX);

  const loading = getAppLoadingStrings(locale);
  const initLoadingMsg = escAttr(loading.initLoading);
  const stallMsg = escAttr(loading.stall);
  const offlineMsg = escAttr(loading.offline);

  return resolve(event, {
    transformPageChunk: ({ html }) => {
      // Replacements are functions, not strings: a `$` in a value would
      // otherwise be read as a String.replace pattern.
      const out = html
        .replace('%lang%', () => locale)
        .replace('%dir%', () => getTextDirection(locale))
        .replace('%init_loading_msg%', () => initLoadingMsg)
        .replace('%stall_msg%', () => stallMsg)
        .replace('%offline_msg%', () => offlineMsg);
      if (!isSharePage) return out;

      return injectShareMeta(out, {
        locale,
        pageUrl: `${event.url.origin}${event.url.pathname}`,
        ogImage: `${event.url.origin}${BASE}/icons/icon-512.png`
      });
    }
  });
};

export const handle = sequence(requestSizeHandle, rateLimitHandle, authHandle, dataRateLimitHandle, idempotencyHandle, shareCleanupHandle, localeHandle, securityHandle);
