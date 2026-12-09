import { describe, it, expect } from 'vitest';
import { escAttr, injectShareMeta, getShareOgStrings } from './share-og';

const PAGE = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '<title>re/notes</title>',
  '<script nonce="n">window.boot()</script>',
  '</head>',
  '<body>tail-marker</body>',
  '</html>'
].join('\n');

const ORIGIN = 'https://reapps.eu';
const IMAGE = `${ORIGIN}/notes/icons/icon-512.png`;

describe('injectShareMeta', () => {
  it('replaces the app title and adds the share card tags', () => {
    const out = injectShareMeta(PAGE, {
      locale: 'en',
      pageUrl: `${ORIGIN}/notes/s/abc`,
      ogImage: IMAGE
    });
    const { title } = getShareOgStrings('en');
    expect(out).not.toContain('<title>re/notes</title>');
    expect(out).toContain(`<title>${title}</title>`);
    expect(out).toContain(`<meta property="og:url" content="${ORIGIN}/notes/s/abc" />`);
    expect(out).toContain(`<meta property="og:image" content="${IMAGE}" />`);
  });

  it.each([`$'`, '$&', '$`', '$1', '$<x>', '$$'])(
    'copies %s in the share path literally',
    (pattern) => {
      const pageUrl = `${ORIGIN}/notes/s/x${pattern}y`;
      const out = injectShareMeta(PAGE, { locale: 'en', pageUrl, ogImage: IMAGE });
      expect(out).toContain(`<meta property="og:url" content="${escAttr(pageUrl)}" />`);
      // The rest of the document appears once: no part of it was spliced into the head.
      expect(out.split('tail-marker')).toHaveLength(2);
      expect(out.split('window.boot()')).toHaveLength(2);
      expect(out.split('<html')).toHaveLength(2);
    }
  );

  it('escapes markup in the share path', () => {
    const out = injectShareMeta(PAGE, {
      locale: 'en',
      pageUrl: `${ORIGIN}/notes/s/"><script>`,
      ogImage: IMAGE
    });
    expect(out).toContain('content="https://reapps.eu/notes/s/&quot;&gt;&lt;script&gt;"');
  });

  it('leaves a page without the app title untouched', () => {
    const page = '<head><title>other</title></head>';
    expect(injectShareMeta(page, { locale: 'pl', pageUrl: ORIGIN, ogImage: IMAGE })).toBe(page);
  });
});
