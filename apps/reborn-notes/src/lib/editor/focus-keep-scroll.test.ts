// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { EditorView } from '@codemirror/view';
import { focusKeepScroll, isEmbeddedWebKit } from './focus-keep-scroll';

const APPLE = 'Apple Computer, Inc.';

describe('isEmbeddedWebKit', () => {
  it('is true for the WKWebView of the Mac app (no Version/ in the user agent)', () => {
    const userAgent =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
    expect(isEmbeddedWebKit({ vendor: APPLE, userAgent })).toBe(true);
  });

  it('is true for the WKWebView of the iOS app', () => {
    const userAgent =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    expect(isEmbeddedWebKit({ vendor: APPLE, userAgent })).toBe(true);
  });

  it('is false for Safari, which CodeMirror recognises by Version/', () => {
    const userAgent =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
    expect(isEmbeddedWebKit({ vendor: APPLE, userAgent })).toBe(false);
  });

  it('is false for Chrome and Firefox', () => {
    const chrome =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
    expect(isEmbeddedWebKit({ vendor: 'Google Inc.', userAgent: chrome })).toBe(false);
    const firefox = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15.0; rv:140.0) Gecko/20100101 Firefox/140.0';
    expect(isEmbeddedWebKit({ vendor: '', userAgent: firefox })).toBe(false);
  });

  it('is false without a navigator', () => {
    expect(isEmbeddedWebKit(null)).toBe(false);
  });
});

describe('focusKeepScroll', () => {
  let view: EditorView | null = null;
  let scroller: HTMLElement | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    scroller?.remove();
    scroller = null;
  });

  it('adds nothing outside an embedded WebKit', () => {
    expect(focusKeepScroll(false)).toEqual([]);
  });

  /**
   * An editor in a scrolled container whose focus behaves like WebKit 26 in an
   * app: it throws the container to the top whatever `preventScroll` says.
   */
  function mountInScrolledContainer(): { editor: EditorView; container: HTMLElement; calls: unknown[] } {
    const container = document.createElement('div');
    document.body.appendChild(container);
    scroller = container;
    const editor = new EditorView({
      doc: 'line\n'.repeat(50),
      extensions: focusKeepScroll(true),
      parent: container
    });
    view = editor;
    container.scrollTop = 1400;
    const calls: unknown[] = [];
    const nativeFocus = HTMLElement.prototype.focus;
    editor.contentDOM.focus = function (options?: FocusOptions) {
      calls.push(options);
      nativeFocus.call(this, options);
      container.scrollTop = 0;
    };
    return { editor, container, calls };
  }

  function mousedown(target: HTMLElement, button = 0): void {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button }));
  }

  it('focuses the editor on the first click and puts the scroll position back', () => {
    const { editor, container, calls } = mountInScrolledContainer();
    mousedown(editor.contentDOM);
    expect(calls[0]).toEqual({ preventScroll: true });
    expect(document.activeElement).toBe(editor.contentDOM);
    expect(container.scrollTop).toBe(1400);
  });

  it('leaves a secondary-button press alone', () => {
    const { editor, calls } = mountInScrolledContainer();
    mousedown(editor.contentDOM, 2);
    expect(calls).toEqual([]);
  });

  it('leaves the mousedown that follows a tap to the tap', () => {
    const { editor, calls } = mountInScrolledContainer();
    const touch = new Event('touchstart', { bubbles: true });
    // jsdom has no TouchEvent; CodeMirror's own touch observer reads targetTouches.
    Object.defineProperty(touch, 'targetTouches', { value: [{ clientX: 0, clientY: 0 }] });
    editor.contentDOM.dispatchEvent(touch);
    mousedown(editor.contentDOM);
    expect(calls).toEqual([]);
  });
});
