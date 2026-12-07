/**
 * Which Web Push endpoints the server accepts and delivers to.
 *
 * A browser's `PushSubscription.endpoint` is a URL on its vendor's push
 * service. The server POSTs to it on every reminder, so an endpoint is only
 * accepted when it points at one of those services:
 *
 * - `fcm.googleapis.com` - Chrome and the Chromium browsers on FCM (Brave,
 *   Opera, Samsung Internet, Vivaldi);
 * - `updates.push.services.mozilla.com` - Firefox;
 * - `push.apple.com` - Safari (`web.push.apple.com`); Apple asks servers to
 *   allow any subdomain of `push.apple.com`;
 * - `notify.windows.com` - Edge on Windows (WNS, `<node>.notify.windows.com`);
 *   Microsoft documents that WNS channels always use this domain.
 *
 * A host matches when it equals an entry or is a subdomain of it. The URL must
 * also be `https:` on the default port, without user info, and already in its
 * canonical form (`new URL(endpoint).href === endpoint`). The last rule keeps
 * this check and the push library in agreement: `web-push` reads the endpoint
 * with Node's legacy `url.parse`, which reads some non-canonical strings to a
 * different host than the WHATWG parser does. Real endpoints are canonical,
 * since push services issue them as URLs.
 *
 * Shared by the request schemas (`subscribe`, `schedule`) and by the push cron,
 * which also checks rows saved before this rule existed. Free of Zod and of
 * Node APIs, so it runs in any runtime.
 */

export const PUSH_SERVICE_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com'
] as const;

/** Longest endpoint the API stores (matches the schema bound). */
export const PUSH_ENDPOINT_MAX_LENGTH = 2048;

/**
 * The WHATWG `URL` every runtime of this package provides (browsers, Node,
 * service workers). Declared here, in this module only, because the package
 * compiles against `lib: ES2022` without DOM types.
 */
interface WhatwgUrl {
  readonly href: string;
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly port: string;
  readonly hostname: string;
}
declare const URL: new (input: string) => WhatwgUrl;

export function isAllowedPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string' || endpoint.length > PUSH_ENDPOINT_MAX_LENGTH) return false;

  let url: WhatwgUrl;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }

  if (url.href !== endpoint) return false;
  if (url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '') return false;
  if (url.port !== '') return false;

  const host = url.hostname;
  return PUSH_SERVICE_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}
