import { describe, expect, it } from 'vitest';
import { shareDeepLinkToRoute, shareViewExit } from './deep-link';

describe('shareDeepLinkToRoute', () => {
  const NOTES = 'https://reapps.eu/notes';

  it('maps a prod share link to the in-app route, keeping the key fragment', () => {
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/s/AbCd1234EfGh5678#k=KEY&v=1', NOTES)).toBe(
      '/s/AbCd1234EfGh5678#k=KEY&v=1'
    );
  });

  it('maps a re/task link under the re/task base', () => {
    expect(shareDeepLinkToRoute('https://reapps.eu/task/s/Ab-_9#k=K', 'https://reapps.eu/task')).toBe(
      '/s/Ab-_9#k=K'
    );
  });

  it('handles the staging host when the build points there', () => {
    expect(
      shareDeepLinkToRoute('https://staging.reapps.eu/notes/s/XyZ#k=K', 'https://staging.reapps.eu/notes')
    ).toBe('/s/XyZ#k=K');
  });

  it('handles the local-emulator host when the build points there', () => {
    expect(shareDeepLinkToRoute('http://10.0.2.2/notes/s/SLUG#k=K&v=1', 'http://10.0.2.2/notes')).toBe(
      '/s/SLUG#k=K&v=1'
    );
  });

  it('accepts a share base with a trailing slash', () => {
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/s/ABC', `${NOTES}/`)).toBe('/s/ABC');
  });

  it('tolerates a trailing slash on the slug', () => {
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/s/ABC/', NOTES)).toBe('/s/ABC');
  });

  it('returns a fragment-less route when the link carries no key (page shows missing-key)', () => {
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/s/ABC', NOTES)).toBe('/s/ABC');
  });

  it('returns null for a link on another host, scheme or port', () => {
    expect(shareDeepLinkToRoute('https://evil.example/notes/s/ABC#k=K', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('https://staging.reapps.eu/notes/s/ABC', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('http://reapps.eu/notes/s/ABC', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('https://reapps.eu:8443/notes/s/ABC', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('myapp://reapps.eu/notes/s/ABC', NOTES)).toBeNull();
  });

  it('returns null for a share path outside the share base', () => {
    expect(shareDeepLinkToRoute('https://reapps.eu/task/s/ABC', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('https://reapps.eu/s/ABC', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('https://reapps.eu/other/notes/s/ABC', NOTES)).toBeNull();
  });

  it('returns null for a slug outside the base64url alphabet', () => {
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/s/AB%2F..%2Fapi', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/s/AB%3Fx=1', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/s/AB.C', NOTES)).toBeNull();
  });

  it('returns null for a non-share path', () => {
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/settings', NOTES)).toBeNull();
  });

  it('returns null for a share path with no slug', () => {
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/s/', NOTES)).toBeNull();
  });

  it('returns null for a nested path beyond the slug', () => {
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/s/ABC/extra', NOTES)).toBeNull();
  });

  it('returns null for a malformed URL or share base', () => {
    expect(shareDeepLinkToRoute('not a url', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('', NOTES)).toBeNull();
    expect(shareDeepLinkToRoute('https://reapps.eu/notes/s/ABC', '')).toBeNull();
  });
});

describe('shareViewExit', () => {
  it('reloads the start route when the document started on the share view', () => {
    // The boot bypass skipped storage and auth - whatever the previous route.
    expect(shareViewExit(null, true)).toBe('reload');
    expect(shareViewExit('/', true)).toBe('reload');
    expect(shareViewExit('/s/FIRSTslug1234567', true)).toBe('reload');
  });

  it('walks back to the screen the app showed before the link opened', () => {
    expect(shareViewExit('/', false)).toBe('back');
    expect(shareViewExit('/settings', false)).toBe('back');
    expect(shareViewExit('/auth/applock', false)).toBe('back');
    expect(shareViewExit('/all', false)).toBe('back');
    expect(shareViewExit('/lists/abc', false)).toBe('back');
  });

  it('goes home instead of reopening another share view (second link over the first)', () => {
    expect(shareViewExit('/s/FIRSTslug1234567', false)).toBe('home');
    expect(shareViewExit('/s/FIRSTslug1234567/', false)).toBe('home');
    expect(shareViewExit('/notes/s/FIRSTslug1234567', false)).toBe('home');
  });

  it('goes home without a previous route in a normally booted app', () => {
    expect(shareViewExit(null, false)).toBe('home');
    expect(shareViewExit(undefined, false)).toBe('home');
    expect(shareViewExit('', false)).toBe('home');
  });

  it('does not mistake a route that only contains "s" for a share view', () => {
    expect(shareViewExit('/settings/security/shares', false)).toBe('back');
    expect(shareViewExit('/s/', false)).toBe('back');
  });
});
