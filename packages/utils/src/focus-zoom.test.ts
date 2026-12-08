// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import {
  isIosDevice,
  isIosSafari,
  preventSafariFocusZoom,
  viewportWithoutFocusZoom,
  type FocusZoomNavigator
} from './focus-zoom';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

const SAFARI_IPHONE = `${IPHONE} Version/18.6 Mobile/15E148 Safari/604.1`;
/** A web app opened from the Home Screen, and any WKWebView (the native shells too). */
const WEBVIEW_IPHONE = `${IPHONE} Mobile/15E148`;

function nav(userAgent: string, maxTouchPoints = 5, standalone?: boolean): FocusZoomNavigator {
  return { userAgent, maxTouchPoints, standalone };
}

describe('isIosDevice', () => {
  it.each([
    ['iPhone', nav(SAFARI_IPHONE)],
    ['iPad', nav(`${IPAD} Version/18.6 Mobile/15E148 Safari/604.1`)],
    ['iPadOS with the desktop (Mac) user agent', nav(`${MAC} Version/18.6 Safari/605.1.15`, 5)]
  ])('%s', (_name, n) => {
    expect(isIosDevice(n)).toBe(true);
  });

  it.each([
    ['a Mac (no touch points)', nav(`${MAC} Version/18.6 Safari/605.1.15`, 0)],
    [
      'Android',
      nav('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36')
    ]
  ])('not %s', (_name, n) => {
    expect(isIosDevice(n)).toBe(false);
  });
});

describe('isIosSafari', () => {
  it.each([
    ['Safari on iPhone', nav(SAFARI_IPHONE)],
    ['Safari on iPad', nav(`${IPAD} Version/18.6 Mobile/15E148 Safari/604.1`)],
    ['Safari on iPadOS with the desktop user agent', nav(`${MAC} Version/18.6 Safari/605.1.15`, 5)],
    ['a web app opened from the Home Screen', nav(WEBVIEW_IPHONE, 5, true)]
  ])('%s', (_name, n) => {
    expect(isIosSafari(n)).toBe(true);
  });

  // These keep pinch zoom only without maximum-scale=1.
  it.each([
    ['Chrome on iPhone', nav(`${IPHONE} CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1`)],
    ['Firefox on iPhone', nav(`${IPHONE} FxiOS/133.0 Mobile/15E148 Safari/605.1.15`)],
    ['Edge on iPhone', nav(`${IPHONE} Version/18.0 EdgiOS/131.0.2903.68 Mobile/15E148 Safari/604.1`)],
    ['DuckDuckGo on iPhone', nav(`${SAFARI_IPHONE} Ddg/18.6`)],
    ['the Google app on iPhone', nav(`${IPHONE} GSA/343.0.695551749 Mobile/15E148 Safari/604.1`)],
    ['an in-app browser (Facebook)', nav(`${WEBVIEW_IPHONE} [FBAN/FBIOS;FBAV/490.0.0]`)],
    ['a WKWebView in an app (the native shells)', nav(WEBVIEW_IPHONE)],
    ['Safari on a Mac', nav(`${MAC} Version/18.6 Safari/605.1.15`, 0)],
    [
      'Chrome on Android',
      nav('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36')
    ]
  ])('not %s', (_name, n) => {
    expect(isIosSafari(n)).toBe(false);
  });
});

describe('viewportWithoutFocusZoom', () => {
  it('adds maximum-scale=1 to the web viewport', () => {
    expect(viewportWithoutFocusZoom('width=device-width, initial-scale=1, viewport-fit=cover')).toBe(
      'width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1'
    );
  });

  it.each([
    'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover',
    'width=device-width,maximum-scale=2',
    'maximum-scale = 1'
  ])('keeps a viewport that sets a maximum scale already: %s', (content) => {
    expect(viewportWithoutFocusZoom(content)).toBe(content);
  });

  it('copes with an empty viewport', () => {
    expect(viewportWithoutFocusZoom('  ')).toBe('maximum-scale=1');
  });
});

describe('preventSafariFocusZoom', () => {
  const WEB = 'width=device-width, initial-scale=1, viewport-fit=cover';

  function setViewport(content: string | null): void {
    document.head.innerHTML = content === null ? '' : `<meta name="viewport" content="${content}" />`;
  }
  const viewport = () => document.querySelector('meta[name="viewport"]')?.getAttribute('content');

  beforeEach(() => setViewport(WEB));

  it('limits the scale in Safari on iOS, once', () => {
    expect(preventSafariFocusZoom(document, nav(SAFARI_IPHONE))).toBe(true);
    expect(viewport()).toBe(`${WEB}, maximum-scale=1`);
    expect(preventSafariFocusZoom(document, nav(SAFARI_IPHONE))).toBe(false);
    expect(viewport()).toBe(`${WEB}, maximum-scale=1`);
  });

  it('leaves other iOS browsers, Android and desktop alone', () => {
    for (const n of [
      nav(`${IPHONE} CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1`),
      nav('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'),
      nav(`${MAC} Version/18.6 Safari/605.1.15`, 0)
    ]) {
      expect(preventSafariFocusZoom(document, n)).toBe(false);
    }
    expect(viewport()).toBe(WEB);
  });

  it('leaves the native template as it is', () => {
    const native = 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover';
    setViewport(native);
    expect(preventSafariFocusZoom(document, nav(WEBVIEW_IPHONE, 5, true))).toBe(false);
    expect(viewport()).toBe(native);
  });

  it('does nothing without a viewport tag or outside a browser', () => {
    setViewport(null);
    expect(preventSafariFocusZoom(document, nav(SAFARI_IPHONE))).toBe(false);
    expect(preventSafariFocusZoom(null, nav(SAFARI_IPHONE))).toBe(false);
    expect(preventSafariFocusZoom(document, null)).toBe(false);
  });
});
