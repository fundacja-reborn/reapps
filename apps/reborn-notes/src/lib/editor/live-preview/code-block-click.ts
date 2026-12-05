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
 *
 * A tap with a finger goes another way (`codeBlockTapSelection`): CodeMirror
 * ignores the mouse events a browser makes up after a touch, and the browser
 * itself puts the caret where the tap lands, which on the rendered block is
 * again its edge, in front of the opening fence. The tap is left to the
 * browser (focus, on-screen keyboard, long press, scrolling) and only the
 * caret it produces is moved to the tapped character. The first tap into an
 * unfocused editor in Firefox produces no caret change at all (see
 * `codeBlockTapSelection`), so it is finished on the tap's click.
 */
import { syntaxTree } from '@codemirror/language';
import {
  Annotation,
  EditorSelection,
  EditorState,
  type Extension,
  type Text
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { readScrollStack, restoreScrollStack, type ScrollPosition } from '../focus-keep-scroll';
// A pointer that moved less than this (px) since mousedown is still a click.
// The block grows by its fence lines as soon as the caret enters it, so the
// text under a resting pointer changes; a trackpad's tiny move after the press
// would otherwise select from the caret to that other text. The same holds for
// every click in Live Preview (`still-click.ts`), hence one value for both.
import { CLICK_SLOP_PX } from '../still-click';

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

/** How many frames in a row the clicked line may be put back under the pointer. */
const LINE_CORRECTION_FRAMES = 3;

/**
 * After the new layout is settled, scroll so the line holding `pos()` is under
 * the pointer row `pointerY` again (nothing when it already is).
 *
 * Measured one frame later, not in the measure cycle of the click's update:
 * CodeMirror keeps the top visible line in place itself, also in a scrolling
 * parent while the editor has focus or was just touched (@codemirror/view
 * 6.43, `scroll.scrollTop += diff` after the measure requests). When the click
 * moves the caret out of a code block ABOVE, that block folds back into its
 * widget, everything below moves up, and CodeMirror scrolls it back. A
 * correction measured in the same cycle saw the moved layout too, so the note
 * was moved twice: on a block a long way above the clicked one the view landed
 * that far above the clicked line (2026-12-01, -1139 px from here plus
 * -1156 px from CodeMirror). One frame later only what CodeMirror leaves is
 * corrected: the clicked block's own new lines (fences, wrapped code) above
 * the clicked one.
 *
 * A long note may still be settling then (lines whose height CodeMirror only
 * estimated get measured once they come into view, and it keeps its top line
 * again), so after a correction the line is checked again in the next frame,
 * up to {@link LINE_CORRECTION_FRAMES} times, until it stays under the pointer.
 */
function keepLineUnderPointer(
  view: EditorView,
  pos: () => number,
  pointerY: number,
  frames: number = LINE_CORRECTION_FRAMES
): void {
  const win = view.dom.ownerDocument.defaultView ?? window;
  win.requestAnimationFrame(() => {
    if (!view.dom.isConnected) return;
    view.requestMeasure({
      read(v) {
        const coords = v.coordsAtPos(pos());
        if (!coords || (pointerY >= coords.top && pointerY < coords.bottom)) return null;
        const container = outerScrollContainer(v);
        if (!container) return null;
        return { container, delta: (coords.top + coords.bottom) / 2 - pointerY };
      },
      write(shift) {
        if (!shift) return;
        shift.container.scrollTop += shift.delta;
        if (frames > 1) keepLineUnderPointer(view, pos, pointerY, frames - 1);
      }
    });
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
 * The character of a rendered code block at the point (x, y) of a click or a
 * tap on `target`. `exact` is false when the point was beside the text (the
 * block's padding) and the caret goes to the first character of the code
 * instead. Null when `target` is not in a rendered code block.
 */
function codePositionAt(
  view: EditorView,
  target: EventTarget | null,
  x: number,
  y: number
): { pos: number; exact: boolean } | null {
  const element = target instanceof Element ? target : null;
  const block = element?.closest('.cm-lp-codeblock-outer');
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
  const offset = pre ? textOffsetAtPoint(pre, x, y) : null;
  if (offset === null) return { pos: body.from, exact: false };
  return { pos: Math.min(body.from + offset, body.to), exact: true };
}

export const codeBlockClickSelection = EditorView.mouseSelectionStyle.of((view, event) => {
  if (event.button !== 0 || event.detail > 1) return null;
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return null;
  const clicked = codePositionAt(view, event.target, event.clientX, event.clientY);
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

/**
 * A finger that moved less than this (px) between touching and lifting made a
 * tap. More is a swipe: the note or the code block was scrolled.
 */
const TAP_SLOP_PX = 10;

/**
 * A touch held longer than this (ms) is a press, not a tap: the browser's own
 * long press (select a word, context menu) stays as it is.
 */
const TAP_MAX_MS = 500;

/**
 * How long (ms) after the finger lifts the browser's caret for the tap may
 * still arrive. The tap itself (focus, caret) follows the lift within a few
 * frames.
 */
const TAP_CARET_WINDOW_MS = 600;

/**
 * Marks the transaction that put the caret on the tapped character. The
 * value is the row (client y) of the tap, where the tapped line stays.
 */
const tappedCodeLine = Annotation.define<number>();

/** A tap on a rendered code block, waiting for the browser's caret. */
interface PendingTap {
  /** The document the tap was read from; any change makes `pos` stale. */
  doc: Text;
  /** The tapped character of the code. */
  pos: number;
  /** Row of the tap, or null when it was beside the text. */
  pointerY: number | null;
  /** `Date.now()` after which the tap no longer waits. */
  until: number;
  /** The editor had no focus when the finger came down: the tap focuses it. */
  focuses: boolean;
  /** Scroll positions when the finger lifted, before the tap's focus. */
  scroll: ScrollPosition[];
}

/**
 * Whether the browser's selection is where the editor state has its caret,
 * i.e. CodeMirror has nothing left to read from it. False while a change of
 * the browser's selection still waits to be read (it then arrives as a
 * `select` transaction) or when the selection is outside the editor.
 */
function domCaretMatchesState(view: EditorView): boolean {
  const selection = view.dom.ownerDocument.getSelection();
  const node = selection?.focusNode;
  if (!selection || !node || !view.contentDOM.contains(node)) return false;
  try {
    return view.posAtDOM(node, selection.focusOffset) === view.state.selection.main.head;
  } catch {
    return false;
  }
}

/**
 * A tap on a rendered code block puts the caret on the tapped character of
 * the code, as a click does (`codeBlockClickSelection`).
 *
 * The browser handles the tap: it focuses the editor (opening the on-screen
 * keyboard) and places its caret, which CodeMirror reads into a selection
 * (user event `select`). On the rendered block that caret lands on the
 * widget's edge, in front of the opening fence. Here the lift of a finger
 * that tapped the block reads the tapped character from the widget's text,
 * while the block is still rendered, and the first selection that comes from
 * the browser right after is moved to that character. Then the tapped line is
 * kept where the finger was, as for a click.
 *
 * Everything else stays with the browser: a swipe (the note or the block's
 * horizontal scroll), a long press, a second finger, a tap that only stops a
 * fling (no caret follows it), a tap on the copy button, and a selected range
 * (long press, double tap) are never changed.
 *
 * The first tap into an unfocused editor in Firefox (Gecko) brings no caret
 * change to move: focusing the editor puts the browser's caret at the start
 * of the content, CodeMirror keeps that for a touch (it resets it only for a
 * mouse), and right after Edit opens the editor state has its caret there too,
 * so no transaction follows and the caret stayed at the start of the note.
 * The tap's click (the last event the browser makes up for a tap) finishes
 * such a tap: when the editor is focused, nothing moved the caret and the
 * browser's selection matches the state, it puts the caret on the tapped
 * character itself, after putting back any scrolling the focus caused.
 *
 * A factory, not a constant: the pending tap is state of one editor.
 */
export function codeBlockTapSelection(): Extension {
  let touch: { x: number; y: number; time: number; focused: boolean } | null = null;
  let pending: PendingTap | null = null;

  const watchTouch = EditorView.domEventObservers({
    touchstart(event, view) {
      pending = null;
      const first = event.touches[0];
      touch =
        event.touches.length === 1 && first
          ? { x: first.clientX, y: first.clientY, time: Date.now(), focused: view.hasFocus }
          : null;
    },
    touchmove(event) {
      const now = event.touches[0];
      if (
        !touch ||
        event.touches.length !== 1 ||
        !now ||
        Math.abs(now.clientX - touch.x) >= TAP_SLOP_PX ||
        Math.abs(now.clientY - touch.y) >= TAP_SLOP_PX
      ) {
        touch = null;
      }
    },
    touchcancel() {
      touch = null;
    },
    touchend(event, view) {
      const start = touch;
      touch = null;
      const lifted = event.changedTouches[0];
      if (!start || !lifted || event.touches.length !== 0) return;
      if (Date.now() - start.time > TAP_MAX_MS) return;
      if (
        Math.abs(lifted.clientX - start.x) >= TAP_SLOP_PX ||
        Math.abs(lifted.clientY - start.y) >= TAP_SLOP_PX
      ) {
        return;
      }
      // The copy button (and anything else interactive in a widget) keeps
      // its own tap; it does not move the caret.
      if (event.target instanceof Element && event.target.closest('button, a, input')) return;
      const tapped = codePositionAt(view, event.target, lifted.clientX, lifted.clientY);
      if (!tapped) return;
      pending = {
        doc: view.state.doc,
        pos: tapped.pos,
        pointerY: tapped.exact ? lifted.clientY : null,
        until: Date.now() + TAP_CARET_WINDOW_MS,
        focuses: !start.focused,
        scroll: readScrollStack(view.contentDOM)
      };
    },
    // Last event of a tap: a first tap whose caret change never came (Gecko).
    click(_event, view) {
      const tap = pending;
      if (!tap?.focuses || !view.hasFocus) return;
      if (Date.now() > tap.until || view.state.doc !== tap.doc) {
        pending = null;
        return;
      }
      const { selection } = view.state;
      if (selection.ranges.length !== 1 || !selection.main.empty) return;
      // A browser caret still to be read comes as a transaction: moveTapCaret.
      if (selection.main.head === tap.pos || !domCaretMatchesState(view)) return;
      pending = null;
      restoreScrollStack(tap.scroll);
      view.dispatch({
        selection: EditorSelection.cursor(tap.pos),
        userEvent: 'select',
        annotations: tap.pointerY === null ? [] : tappedCodeLine.of(tap.pointerY)
      });
    }
  });

  const moveTapCaret = EditorState.transactionFilter.of((tr) => {
    const tap = pending;
    if (!tap || !tr.selection || tr.docChanged || !tr.isUserEvent('select')) return tr;
    // The first selection after the tap is the tap's own, whatever it is.
    pending = null;
    if (Date.now() > tap.until || tr.startState.doc !== tap.doc) return tr;
    const { main } = tr.selection;
    if (tr.selection.ranges.length !== 1 || !main.empty || main.head === tap.pos) return tr;
    return [
      tr,
      {
        selection: EditorSelection.cursor(tap.pos),
        annotations: tap.pointerY === null ? [] : tappedCodeLine.of(tap.pointerY)
      }
    ];
  });

  // After the update that applied the caret, not in the filter: the new
  // layout (the block's raw lines) has to be in the DOM before it is measured.
  const keepTappedLine = EditorView.updateListener.of((update) => {
    for (const tr of update.transactions) {
      const pointerY = tr.annotation(tappedCodeLine);
      if (pointerY === undefined) continue;
      const { view } = update;
      keepLineUnderPointer(view, () => view.state.selection.main.head, pointerY);
    }
  });

  return [watchTouch, moveTapCaret, keepTappedLine];
}
