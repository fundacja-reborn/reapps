/**
 * The drawn selection reaches the editor's text column on every row, whatever
 * line happens to be rendered first.
 *
 * What went wrong: `drawSelection` (see `own-selection.ts`) paints a selection
 * over several rows as the part of its first row, one rectangle for the rows
 * in between and the part of its last row. The ends of a row and the
 * rectangle in between reach a left and a right edge that CodeMirror takes from
 * the padding of the FIRST `.cm-line` element in the DOM
 * (`rectanglesForRange`, @codemirror/view 6.43 and 6.44), assuming every line
 * has the same padding. Live Preview gives lines their own padding: list items
 * (1.5em and more), quotes, code and table-of-contents lines on the start
 * side, headings room for their buttons on the end side. Which line is first
 * depends on the scroll position, so after a scroll the selection could start
 * 58 px to the right of plain text, which stuck out to its left (and on the
 * right, by the room a heading keeps for its buttons). Measured 2026-12-05.
 *
 * What this does: a selection layer of our own draws the same rectangles,
 * asked from CodeMirror (`RectangleMarker.forRange`), and moves only the edges
 * that CodeMirror put at its line edges to the edges of the text column: the
 * line padding nearest to each side among the rendered lines. CodeMirror's own
 * selection layer is hidden, so nothing is painted twice. Rectangles that end
 * in the text keep their place, so the look is the same as before when the
 * first line had plain padding (the common case).
 *
 * An edge is recognised by its value, so one in the text that falls exactly on
 * CodeMirror's line edge moves too: a selection that starts at the start of a
 * list item, while a list item of the same depth is the first rendered line,
 * gets its first row painted from the text column instead of from the item's
 * text (under the bullet). The text itself is always covered.
 *
 * Should CodeMirror start taking these edges from the lines themselves, no
 * rectangle sits on the first line's edges any more, nothing is moved, and
 * this layer can be replaced by `drawSelection`'s own again.
 */
import { Direction, EditorView, RectangleMarker, layer, type ViewUpdate } from '@codemirror/view';
import type { Extension } from '@codemirror/state';

/** The class of our selection layer. CodeMirror's own is `cm-selectionLayer`. */
export const SELECTION_LAYER_CLASS = 'cm-rn-selectionLayer';

/** The class every selection rectangle gets (CodeMirror's, for the colors). */
const SELECTION_CLASS = 'cm-selectionBackground';

/** Horizontal edges in marker coordinates (px from the layer's origin). */
export interface Edges {
  left: number;
  right: number;
}

/** A rectangle as a `RectangleMarker` holds it. */
export interface MarkerBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Below this (px) two edges are the same one: both come from the same reads. */
const SAME_EDGE_PX = 0.01;

/**
 * Moves every rectangle edge that lies on the library's line edge to our own
 * edge, widening the rectangle; leaves everything else as it is. Returns null
 * when nothing moved.
 */
export function moveLineEdges(
  boxes: readonly MarkerBox[],
  library: Edges,
  own: Edges
): MarkerBox[] | null {
  // Only ever outwards: our edges come from the line nearest to each side.
  const left = Math.min(own.left, library.left);
  const right = Math.max(own.right, library.right);
  if (left === library.left && right === library.right) return null;
  let moved = false;
  const out = boxes.map((box) => {
    const boxRight = box.left + box.width;
    const newLeft = Math.abs(box.left - library.left) < SAME_EDGE_PX ? left : box.left;
    const newRight = Math.abs(boxRight - library.right) < SAME_EDGE_PX ? right : boxRight;
    if (newLeft === box.left && newRight === boxRight) return box;
    moved = true;
    return { ...box, left: newLeft, width: newRight - newLeft };
  });
  return moved ? out : null;
}

/**
 * Where marker coordinates start horizontally, as CodeMirror computes it
 * (`getBase` in @codemirror/view; not exported). Client x minus this gives a
 * marker's `left`.
 */
function markerOriginX(view: EditorView): number {
  const scroller = view.scrollDOM;
  const rect = scroller.getBoundingClientRect();
  const left =
    view.textDirection === Direction.LTR
      ? rect.left
      : rect.right - scroller.clientWidth * view.scaleX;
  return left - scroller.scrollLeft * view.scaleX;
}

/** The start-side inset of a line as CodeMirror counts it (padding plus a negative indent). */
function leftInset(style: CSSStyleDeclaration): number {
  return parseInt(style.paddingLeft) + Math.min(0, parseInt(style.textIndent));
}

/**
 * CodeMirror's line edges (from the first `.cm-line`, exactly as
 * `rectanglesForRange` reads them) and ours (the smallest inset on each side
 * among the rendered lines), both in marker coordinates.
 */
function lineEdges(view: EditorView): { library: Edges; own: Edges } {
  const content = view.contentDOM;
  const rect = content.getBoundingClientRect();
  const origin = markerOriginX(view);
  const first = content.querySelector('.cm-line');
  const firstStyle = first ? window.getComputedStyle(first) : null;
  const library = {
    left: rect.left + (firstStyle ? leftInset(firstStyle) : 0) - origin,
    right: rect.right - (firstStyle ? parseInt(firstStyle.paddingRight) : 0) - origin
  };
  let insetLeft = Infinity;
  let insetRight = Infinity;
  for (const line of content.querySelectorAll(':scope > .cm-line')) {
    const style = window.getComputedStyle(line);
    insetLeft = Math.min(insetLeft, leftInset(style));
    insetRight = Math.min(insetRight, parseInt(style.paddingRight));
  }
  if (!Number.isFinite(insetLeft) || !Number.isFinite(insetRight)) return { library, own: library };
  return {
    library,
    own: { left: rect.left + insetLeft - origin, right: rect.right - insetRight - origin }
  };
}

const selectionLayer = layer({
  above: false,
  class: SELECTION_LAYER_CLASS,
  markers(view) {
    const ranges = view.state.selection.ranges.filter((range) => !range.empty);
    if (!ranges.length) return [];
    const edges = lineEdges(view);
    const markers: RectangleMarker[] = [];
    for (const range of ranges) {
      const drawn = RectangleMarker.forRange(view, SELECTION_CLASS, range);
      const boxes = drawn.map((marker) => ({
        left: marker.left,
        top: marker.top,
        width: marker.width ?? 0,
        height: marker.height
      }));
      const moved = moveLineEdges(boxes, edges.library, edges.own);
      if (!moved) {
        markers.push(...drawn);
        continue;
      }
      for (const box of moved) {
        markers.push(new RectangleMarker(SELECTION_CLASS, box.left, box.top, box.width, box.height));
      }
    }
    return markers;
  },
  // The same moments as CodeMirror's selection layer. A change of the lines'
  // padding alone (Live Preview revealing a list marker) changes the
  // geometry, which redraws every layer anyway.
  update(update: ViewUpdate) {
    return update.docChanged || update.selectionSet || update.viewportChanged;
  }
});

/** CodeMirror's own selection layer keeps measuring, but is never shown. */
const hideLibraryLayer = EditorView.theme({
  '.cm-selectionLayer': { display: 'none' }
});

/** Selection rectangles that reach the text column; use with `drawSelection`. */
export function selectionToTextEdges(): Extension {
  return [selectionLayer, hideLibraryLayer];
}
