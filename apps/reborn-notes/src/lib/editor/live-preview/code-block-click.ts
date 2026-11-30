/**
 * A click on a rendered code block puts the caret where the click was, in the
 * code, instead of in front of the opening fence.
 *
 * The rendered block is one widget that replaces all of its lines
 * (`CodeBlockWidget`), and CodeMirror maps a click on a block widget to the
 * widget's edge: the start of the opening fence line. The block then turns
 * into its raw lines with the caret before the ```, where the first typed
 * character changes the fence (its language) instead of the code, and the
 * user has to walk the caret back to the place they clicked.
 *
 * This mouse selection style reads the clicked character from the widget's own
 * text before the block changes and maps it to the same character of the
 * source: the widget shows exactly the slice of the document between the
 * fences (`extractCodeText` in `decorations.ts`). A drag goes on from there,
 * so selecting part of the code with the mouse works too.
 *
 * With the caret inside, the block shows its fence lines, so the code moves
 * down by a line under a resting pointer. Once the new layout is measured, the
 * note is scrolled so the clicked line is back under the pointer: the clicked
 * text stays where it was (the content above moves up instead) and a drag
 * selects the text it passes over, not the line above it.
 *
 * Plain primary clicks only. Shift (extend), Cmd / Ctrl / Alt (more cursors,
 * context menu) and double / triple clicks keep CodeMirror's own handling.
 * The copy button stops its own mousedown, so it never reaches this.
 */
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/**
 * A pointer that moved less than this (px) since mousedown is still a click.
 * The block grows by its fence lines as soon as the caret enters it, so the
 * text under a resting pointer changes; a trackpad's tiny move after the press
 * would otherwise select from the caret to that other text.
 */
const CLICK_SLOP_PX = 4;

/**
 * The element that scrolls the note when it is not CodeMirror's own scroller:
 * the page's pane in the single-pane layouts (`parentScroll`), where Live
 * Preview runs. Null when `.cm-scroller` scrolls itself; CodeMirror then keeps
 * the top visible line in place on its own, and a second correction would
 * overshoot.
 */
function outerScrollContainer(view: EditorView): HTMLElement | null {
  const own = view.scrollDOM;
  if (own.scrollHeight > own.clientHeight + 1) return null;
  for (let el = own.parentElement; el; el = el.parentElement) {
    const overflowY = getComputedStyle(el).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
      return el;
    }
  }
  return null;
}

/**
 * After the next layout, scroll so the line holding `pos()` is under the
 * pointer row `pointerY` again (nothing when it already is).
 */
function keepLineUnderPointer(view: EditorView, pos: () => number, pointerY: number): void {
  view.requestMeasure({
    read(v) {
      const coords = v.coordsAtPos(pos());
      if (!coords || (pointerY >= coords.top && pointerY < coords.bottom)) return null;
      const container = outerScrollContainer(v);
      if (!container) return null;
      return { container, delta: (coords.top + coords.bottom) / 2 - pointerY };
    },
    write(shift) {
      if (shift) shift.container.scrollTop += shift.delta;
    }
  });
}

/** Where the code of a fenced block lies in the document. */
export interface CodeBlockBody {
  /** First character of the code (start of the first line after the fence). */
  from: number;
  /** End of the last code line. Equals `from` when the block has no code. */
  to: number;
}

/**
 * The code of the fenced block whose opening fence is on the line of `pos`.
 * Same range the widget shows: from the first to the last `CodeText`. A block
 * without code gets its first inner line (or the end of the fence line when
 * the closing fence follows right away), so typing starts inside the block.
 */
export function codeBlockBodyAt(state: EditorState, pos: number): CodeBlockBody | null {
  const doc = state.doc;
  const fenceLine = doc.lineAt(pos);
  let body: CodeBlockBody | null = null;
  syntaxTree(state).iterate({
    from: fenceLine.from,
    to: fenceLine.to,
    enter(node) {
      if (body) return false;
      if (node.name !== 'FencedCode') return undefined;
      if (doc.lineAt(node.from).number !== fenceLine.number) return false;
      let first = -1;
      let last = -1;
      for (let child = node.node.firstChild; child; child = child.nextSibling) {
        if (child.name !== 'CodeText') continue;
        if (first === -1) first = child.from;
        last = child.to;
      }
      if (first !== -1) {
        body = { from: first, to: last };
      } else {
        const lastLine = doc.lineAt(node.to);
        const inner =
          lastLine.number - fenceLine.number >= 2 ? doc.line(fenceLine.number + 1).from : fenceLine.to;
        body = { from: inner, to: inner };
      }
      return false;
    }
  });
  return body;
}

/**
 * Number of characters of `root`'s text before the caret position at the point
 * (x, y), or null when the point does not resolve to a place inside `root`.
 */
export function textOffsetAtPoint(root: Element, x: number, y: number): number | null {
  const doc = root.ownerDocument;
  let node: Node | null = null;
  let offset = 0;
  if (typeof doc.caretPositionFromPoint === 'function') {
    const caret = doc.caretPositionFromPoint(x, y);
    if (caret) {
      node = caret.offsetNode;
      offset = caret.offset;
    }
  } else if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node || !root.contains(node)) return null;
  const before = doc.createRange();
  before.setStart(root, 0);
  before.setEnd(node, offset);
  return before.toString().length;
}

/**
 * The clicked character of a rendered code block. `exact` is false when the
 * click was beside the text (the block's padding) and the caret goes to the
 * first character of the code instead. Null leaves the click to CodeMirror.
 */
function clickedCodePosition(
  view: EditorView,
  event: MouseEvent
): { pos: number; exact: boolean } | null {
  const target = event.target instanceof Element ? event.target : null;
  const block = target?.closest('.cm-lp-codeblock-outer');
  if (!block || !view.contentDOM.contains(block)) return null;
  let widgetFrom: number;
  try {
    widgetFrom = view.posAtDOM(block);
  } catch {
    return null;
  }
  const body = codeBlockBodyAt(view.state, widgetFrom);
  if (!body) return null;
  const pre = block.querySelector('pre.cm-lp-codeblock');
  const offset = pre ? textOffsetAtPoint(pre, event.clientX, event.clientY) : null;
  if (offset === null) return { pos: body.from, exact: false };
  return { pos: Math.min(body.from + offset, body.to), exact: true };
}

export const codeBlockClickSelection = EditorView.mouseSelectionStyle.of((view, event) => {
  if (event.button !== 0 || event.detail > 1) return null;
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return null;
  const clicked = clickedCodePosition(view, event);
  if (clicked === null) return null;
  let anchor = clicked.pos;
  const startX = event.clientX;
  const startY = event.clientY;
  // Only a click on the text itself pins its line under the pointer; a click
  // in the padding has no line there to keep.
  let pinLine = clicked.exact;
  return {
    get(current) {
      const still =
        Math.abs(current.clientX - startX) < CLICK_SLOP_PX &&
        Math.abs(current.clientY - startY) < CLICK_SLOP_PX;
      if (still) return EditorSelection.single(anchor);
      const head = view.posAtCoords({ x: current.clientX, y: current.clientY }, false);
      return EditorSelection.single(anchor, head);
    },
    update(update) {
      if (update.docChanged) anchor = update.changes.mapPos(anchor);
      // Asked for here, in the update that applies the click, not in `get()`:
      // between `get()` and that update a transaction filter reads the layout
      // (`bidi-line-edge.ts` asks `posAndSideAtCoords` about pointer
      // selections), which runs any pending measure on the old layout.
      if (pinLine && update.transactions.some((tr) => tr.isUserEvent('select.pointer'))) {
        pinLine = false;
        keepLineUnderPointer(view, () => anchor, startY);
      }
      return false;
    }
  };
});
