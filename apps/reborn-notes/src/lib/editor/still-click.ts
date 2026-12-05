/**
 * A click stays a click until the pointer moves: a tiny move while the button
 * is down does not turn the caret it set into a selection.
 *
 * What went wrong: in Live Preview a click that moves the caret changes the
 * layout at once. Leaving a selection (or a line with `**`, `##` or a code
 * block) hides the markdown it revealed, entering a line reveals its own, so
 * the text under a resting pointer is another text a moment later. CodeMirror
 * selects from the clicked position to the position under the pointer on every
 * pointer move while the button is down, with no threshold. The one-pixel
 * wobble of a trackpad click (or a mouse) then selected from the click to the
 * text that had slid under the pointer: a click below a selection seemed not
 * to clear it, or left a new one, until a click without the wobble
 * (2026-12-05: `left_click_drag` by 1 px selected "s narrow window ... visible.").
 *
 * So after a plain click (primary button, no modifier, single click) the
 * caret it set stays until the pointer has moved {@link CLICK_SLOP_PX} or
 * more from where the button went down. Pointer selections in between are
 * dropped. Past that it is CodeMirror's drag as before, from the clicked
 * position (kept by CodeMirror as a document position, so the layout change
 * does not move it).
 *
 * Untouched: a press inside the selection (CodeMirror starts a drag there and
 * sets nothing until the button goes up), shift-click, Cmd / Ctrl / Alt
 * clicks, double and triple clicks, and the mouse events a browser makes up
 * after a touch (CodeMirror ignores those for 2 s, and so does this).
 *
 * A factory, not a constant: the press is state of one editor.
 */
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/**
 * A pointer that moved less than this (px, in either direction) since the
 * button went down is still a click.
 */
export const CLICK_SLOP_PX = 4;

/** Mouse events this soon (ms) after a touch were made up by the browser (as CodeMirror counts). */
const AFTER_TOUCH_MS = 2000;

/** A press of the primary button that is still a click. */
interface Press {
  x: number;
  y: number;
  /** The press has applied its own selection (the caret it set). */
  selected: boolean;
  /** The pointer went {@link CLICK_SLOP_PX} or further: from now on a drag. */
  moved: boolean;
}

/** Whether a mouse event is a plain single click of the primary button. */
export function isPlainClick(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    event.detail === 1 &&
    !event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  );
}

/** Whether the pointer is {@link CLICK_SLOP_PX} or more away from the press. */
export function beyondSlop(press: { x: number; y: number }, x: number, y: number): boolean {
  return Math.abs(x - press.x) >= CLICK_SLOP_PX || Math.abs(y - press.y) >= CLICK_SLOP_PX;
}

export function stillClick(): Extension {
  let press: Press | null = null;
  let lastTouch = 0;
  let unwatch: (() => void) | null = null;

  function release() {
    press = null;
    unwatch?.();
    unwatch = null;
  }

  const watchPress = EditorView.domEventObservers({
    touchstart() {
      lastTouch = Date.now();
    },
    // Observers run before CodeMirror's own mousedown handler, so the press is
    // known when that handler applies the click's caret.
    mousedown(event, view) {
      release();
      if (!isPlainClick(event) || Date.now() - lastTouch < AFTER_TOUCH_MS) return;
      const current: Press = { x: event.clientX, y: event.clientY, selected: false, moved: false };
      press = current;
      // On the document and in the capture phase, like CodeMirror's own drag
      // listeners but ahead of them: the move is counted before CodeMirror
      // selects for it.
      const doc = view.dom.ownerDocument;
      const move = (e: MouseEvent) => {
        if (e.buttons === 0) release();
        else if (beyondSlop(current, e.clientX, e.clientY)) current.moved = true;
      };
      doc.addEventListener('mousemove', move, true);
      doc.addEventListener('mouseup', release, true);
      unwatch = () => {
        doc.removeEventListener('mousemove', move, true);
        doc.removeEventListener('mouseup', release, true);
      };
    }
  });

  const keepCaret = EditorState.transactionFilter.of((tr) => {
    if (!press || press.moved || !tr.selection || tr.docChanged) return tr;
    if (!tr.isUserEvent('select.pointer')) return tr;
    // The first pointer selection of the press is the click's own caret.
    if (!press.selected) {
      press.selected = true;
      return tr;
    }
    // A still pointer over text that moved under it: keep the caret.
    return [];
  });

  return [watchPress, keepCaret];
}
