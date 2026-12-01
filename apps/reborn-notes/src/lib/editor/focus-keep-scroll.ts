/**
 * Keeps the scroll position when a click focuses the editor in an embedded
 * WebKit view (the Mac app's WKWebView, the iOS / iPadOS app's WKWebView).
 *
 * What happened (Mac app, 2026-11-30): a long note opened in Preview, switched
 * to Edit (Live Preview) and scrolled down. The first click into the editor, on
 * a code block, threw the view to the top of the note and selected everything
 * from the text now under the pointer down to the code block.
 *
 * Why: when WebKit focuses an editable element whose selection lies outside it,
 * it puts the caret at the element's first position and scrolls it into view,
 * and since Safari 26 it does so even with `focus({ preventScroll: true })`.
 * CodeMirror works around that (focus, then put back the scroll position of
 * every ancestor), but it recognises Safari 26 by `Version/26` in the user
 * agent. An embedded WKWebView does not send `Version/` (its user agent ends at
 * `(KHTML, like Gecko)`), so there CodeMirror trusts `preventScroll` and the
 * view jumps to the top of the note. CodeMirror then reads the click position
 * from the same screen coordinates over the scrolled note, and the selection
 * runs from the clicked place to whatever is now under the pointer.
 *
 * Fix: a mousedown handler that runs before CodeMirror's own (handlers from
 * extensions always do). When the editor is not focused yet, it focuses it and
 * puts the scroll positions back itself, the same thing CodeMirror does in
 * Safari 26. CodeMirror then finds the editor focused and only places the caret.
 *
 * Embedded WebKit only: Chrome and Firefox honour `preventScroll`, and Safari
 * 26+ gets CodeMirror's own workaround. On a WebKit older than 26 the extra
 * restore finds nothing to put back.
 */
import { EditorView } from '@codemirror/view';
import { Prec, type Extension } from '@codemirror/state';

type NavigatorInfo = Pick<Navigator, 'vendor' | 'userAgent'>;

/**
 * WebKit without `Version/` in the user agent: a WKWebView inside an app, where
 * CodeMirror cannot tell the WebKit version (Safari sends `Version/NN`).
 */
export function isEmbeddedWebKit(
  nav: NavigatorInfo | null = typeof navigator === 'undefined' ? null : navigator
): boolean {
  if (!nav) return false;
  return /Apple Computer/.test(nav.vendor ?? '') && !/\bVersion\/\d/.test(nav.userAgent ?? '');
}

export interface ScrollPosition {
  node: Element;
  top: number;
  left: number;
}

/** Scroll positions of `dom` and every ancestor (through shadow roots). */
export function readScrollStack(dom: Element): ScrollPosition[] {
  const stack: ScrollPosition[] = [];
  for (let cur: Node | null = dom; cur; ) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as Element;
      stack.push({ node: el, top: el.scrollTop, left: el.scrollLeft });
    }
    cur = cur.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? ((cur as ShadowRoot).host ?? null) : cur.parentNode;
  }
  return stack;
}

/** Put back the positions read by {@link readScrollStack}. */
export function restoreScrollStack(stack: ScrollPosition[]): void {
  for (const { node, top, left } of stack) {
    if (node.scrollTop !== top) node.scrollTop = top;
    if (node.scrollLeft !== left) node.scrollLeft = left;
  }
}

/** Focus the editor and put back any scrolling the focus caused. */
export function focusKeepingScroll(view: EditorView): void {
  const stack = readScrollStack(view.contentDOM);
  view.contentDOM.focus({ preventScroll: true });
  restoreScrollStack(stack);
}

/**
 * CodeMirror ignores mouse events that follow a touch (the browser synthesises
 * them after a tap); the tap focuses the editor natively. Same window here.
 */
const TOUCH_GRACE_MS = 2000;

/**
 * The extension. Empty outside an embedded WebKit. Highest precedence, so the
 * editor is already focused when other mousedown handlers call `view.focus()`
 * (the list-marker click forwarding), which would otherwise hit the same jump.
 */
export function focusKeepScroll(embedded: boolean = isEmbeddedWebKit()): Extension {
  if (!embedded) return [];
  let lastTouch = 0;
  return Prec.highest([
    EditorView.domEventObservers({
      touchstart() {
        lastTouch = Date.now();
      }
    }),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || view.hasFocus) return false;
        if (Date.now() - lastTouch < TOUCH_GRACE_MS) return false;
        focusKeepingScroll(view);
        // Not handled: CodeMirror goes on to place the caret.
        return false;
      }
    })
  ]);
}
