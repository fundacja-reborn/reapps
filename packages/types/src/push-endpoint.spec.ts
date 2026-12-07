import { describe, it, expect } from 'vitest';
import { isAllowedPushEndpoint } from './push-endpoint';
import {
  PushScheduleBodySchema,
  WebPushSubscriptionSchema,
  WebPushUnsubscribeSchema
} from './schemas/api/requests';

// Endpoints in the shapes the push services issue them.
const REAL_ENDPOINTS = [
  'https://fcm.googleapis.com/fcm/send/dQw4w9WgXcQ:APA91bHPRgkF3JUikC4ENAHEeMrd41Zxv3hVZjC9KtT8OvPVGJ-hQMRKRrZuJAEcl7B338qju59zJMjw2DELjzEvxwYv7hH5Ynpc1ODQ0aT4U4OFEeBHVUv-mDl7l1V3oNZf0DOh3cl',
  'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk_example-token_0123456789abcdef',
  'https://web.push.apple.com/QGuQyavXutnMKJxaGaskjfkpMNw3mUXVwM5YBFkWwrILGMfTzCt9Z9jHwz6JfpNSZXHaGkhJYswDJZuWMa_Ow2zfL9PtENfIvzPZsBSDNydm28m5LNSNgSKuVbcxMTVbqmxpjcrmNgK3ZSv1zk-ssddL4exEmoPVTSKZr5XMxyKa9Q',
  'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAD%2bexample%2ftoken%3d%3d'
];

describe('isAllowedPushEndpoint', () => {
  it.each(REAL_ENDPOINTS)('accepts a push service endpoint: %s', (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(true);
  });

  it('accepts a subdomain of a listed push service', () => {
    expect(isAllowedPushEndpoint('https://api.push.apple.com/token')).toBe(true);
    expect(isAllowedPushEndpoint('https://push.apple.com/token')).toBe(true);
  });

  it.each([
    ['another host', 'https://push.example/abc'],
    ['a host that only ends like a listed one', 'https://evilfcm.googleapis.com/fcm/send/x'],
    ['a listed host under another domain', 'https://fcm.googleapis.com.evil.example/fcm/send/x'],
    ['plain http', 'http://fcm.googleapis.com/fcm/send/x'],
    ['another scheme', 'wss://fcm.googleapis.com/fcm/send/x'],
    ['an explicit port', 'https://fcm.googleapis.com:8443/fcm/send/x'],
    ['the default port written out', 'https://fcm.googleapis.com:443/fcm/send/x'],
    ['user info', 'https://user:pass@fcm.googleapis.com/fcm/send/x'],
    ['a user name only', 'https://user@fcm.googleapis.com/fcm/send/x'],
    ['an IPv4 address', 'https://142.250.74.106/fcm/send/x'],
    ['a loopback address', 'https://127.0.0.1/fcm/send/x'],
    ['an IPv6 address', 'https://[::1]/fcm/send/x'],
    ['a punycode look-alike', 'https://xn--fcm-googleapis-com-abc.example/x'],
    ['a non-ASCII look-alike', 'https://fсm.googleapis.com/fcm/send/x'],
    ['a trailing dot', 'https://fcm.googleapis.com./fcm/send/x'],
    ['upper case (not canonical)', 'https://FCM.googleapis.com/fcm/send/x'],
    ['a percent-encoded dot in the host', 'https://evil.example%2Efcm.googleapis.com/x'],
    ['a tab in the host', 'https://evil.example\t.push.apple.com/x'],
    ['a backslash', 'https://fcm.googleapis.com\\@evil.example/x'],
    ['leading white space', ' https://fcm.googleapis.com/fcm/send/x'],
    ['no path', 'https://fcm.googleapis.com'],
    ['not a URL', 'fcm.googleapis.com/fcm/send/x'],
    ['an empty string', '']
  ])('rejects %s', (_label, endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(false);
  });

  it('rejects non-strings and over-long endpoints', () => {
    expect(isAllowedPushEndpoint(undefined)).toBe(false);
    expect(isAllowedPushEndpoint({ href: REAL_ENDPOINTS[0] })).toBe(false);
    expect(isAllowedPushEndpoint(`https://fcm.googleapis.com/${'a'.repeat(2048)}`)).toBe(false);
  });
});

describe('push request schemas', () => {
  const keys = { p256dh: 'p256dh-key', auth: 'auth-secret' };

  it('WebPushSubscriptionSchema accepts a push service endpoint and refuses others', () => {
    expect(WebPushSubscriptionSchema.safeParse({ endpoint: REAL_ENDPOINTS[0], keys }).success).toBe(true);
    expect(
      WebPushSubscriptionSchema.safeParse({ endpoint: 'https://push.example/abc', keys }).success
    ).toBe(false);
  });

  it('PushScheduleBodySchema refuses an endpoint off the push services', () => {
    expect(PushScheduleBodySchema.safeParse({ endpoint: REAL_ENDPOINTS[2], items: [] }).success).toBe(true);
    expect(
      PushScheduleBodySchema.safeParse({ endpoint: 'http://127.0.0.1:5432/', items: [] }).success
    ).toBe(false);
  });

  it('WebPushUnsubscribeSchema takes any URL string, but only a string', () => {
    expect(WebPushUnsubscribeSchema.safeParse({ endpoint: 'https://push.example/abc' }).success).toBe(true);
    expect(WebPushUnsubscribeSchema.safeParse({ endpoint: { not: null } }).success).toBe(false);
    expect(WebPushUnsubscribeSchema.safeParse({}).success).toBe(false);
  });
});
