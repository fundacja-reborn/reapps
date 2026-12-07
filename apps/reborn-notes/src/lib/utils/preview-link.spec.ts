import { describe, it, expect } from 'vitest';
import { newTabLinkUrl } from './preview-link';

const page = 'https://reapps.eu/notes/s/abc#k=secret';

describe('newTabLinkUrl', () => {
  it('opens links with a scheme in a new tab, as before', () => {
    expect(newTabLinkUrl('https://example.com/a', page)).toBe('https://example.com/a');
    expect(newTabLinkUrl('http://example.com/', page)).toBe('http://example.com/');
    expect(newTabLinkUrl('https://reapps.eu/notes/', page)).toBe('https://reapps.eu/notes/');
  });

  it('opens a protocol-relative link to another host in a new tab (O89)', () => {
    expect(newTabLinkUrl('//example.com/login', page)).toBe('https://example.com/login');
  });

  it('opens other spellings that resolve to another host in a new tab', () => {
    expect(newTabLinkUrl('\\\\example.com/x', page)).toBe('https://example.com/x');
    expect(newTabLinkUrl('/\\example.com/x', page)).toBe('https://example.com/x');
    expect(newTabLinkUrl('https:\\\\example.com', page)).toBe('https://example.com/');
    expect(newTabLinkUrl(' HTTPS://example.com', page)).toBe('https://example.com/');
  });

  it('leaves same-origin paths and other schemes to the browser', () => {
    expect(newTabLinkUrl('/notes/settings', page)).toBeNull();
    expect(newTabLinkUrl('other.md', page)).toBeNull();
    expect(newTabLinkUrl('//reapps.eu/notes/', page)).toBeNull();
    expect(newTabLinkUrl('mailto:a@example.com', page)).toBeNull();
    expect(newTabLinkUrl('tel:+48123', page)).toBeNull();
  });

  it('returns null for a link the URL parser rejects', () => {
    expect(newTabLinkUrl('https://exa mple.com', page)).toBeNull();
  });
});
