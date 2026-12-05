// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { type MarkerBox, SELECTION_LAYER_CLASS, moveLineEdges } from './selection-edges';
import { ownSelection } from './own-selection';

/**
 * A selection over several rows as CodeMirror draws it when the first rendered
 * line is a nested list item (64 px of padding) and plain lines have 6 px:
 * the part of the first row (from the text to the line edge), the rows in
 * between, and the part of the last row (from the line edge to the text).
 * Numbers from the measurement of 2026-12-05 (content from 16 to 469 px).
 */
const LIBRARY = { left: 80, right: 467 };
const OWN = { left: 22, right: 467 };
const firstRow: MarkerBox = { left: 250, top: 100, width: 467 - 250, height: 27 };
const between: MarkerBox = { left: 80, top: 127, width: 467 - 80, height: 300 };
const lastRow: MarkerBox = { left: 80, top: 427, width: 200 - 80, height: 27 };

describe('moveLineEdges', () => {
  it('widens the rows in between and the open end of the last row to the text column', () => {
    const moved = moveLineEdges([firstRow, between, lastRow], LIBRARY, OWN);
    expect(moved).toEqual([
      firstRow,
      { ...between, left: 22, width: 467 - 22 },
      { ...lastRow, left: 22, width: 200 - 22 }
    ]);
  });

  it('keeps edges that end in the text', () => {
    // First row from its text, last row to its text: neither is a line edge.
    const moved = moveLineEdges([firstRow, between, lastRow], LIBRARY, OWN)!;
    expect(moved[0].left).toBe(250);
    expect(moved[2].left + moved[2].width).toBe(200);
  });

  it('moves the right edge when a heading with buttons was the first line', () => {
    // Heading: 34 px of end padding; plain lines 2 px.
    const library = { left: 22, right: 435 };
    const own = { left: 22, right: 467 };
    const top: MarkerBox = { left: 300, top: 0, width: 135, height: 27 };
    const middle: MarkerBox = { left: 22, top: 27, width: 413, height: 54 };
    const moved = moveLineEdges([top, middle], library, own);
    expect(moved).toEqual([
      { ...top, width: 467 - 300 },
      { ...middle, width: 467 - 22 }
    ]);
  });

  it('changes nothing when the first line has the plain padding', () => {
    expect(moveLineEdges([firstRow, between, lastRow], OWN, OWN)).toBeNull();
  });

  it('changes nothing for a selection within one row', () => {
    const word: MarkerBox = { left: 120, top: 100, width: 40, height: 27 };
    expect(moveLineEdges([word], LIBRARY, OWN)).toBeNull();
  });

  it('never moves an edge inwards', () => {
    // Our edges are the outermost line padding; a narrower pair is ignored.
    const narrower = { left: 90, right: 460 };
    expect(moveLineEdges([firstRow, between, lastRow], LIBRARY, narrower)).toBeNull();
  });
});

describe('selectionToTextEdges (in the editor)', () => {
  let view: EditorView | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
  });

  it('draws the selection in its own layer next to the hidden one of CodeMirror', () => {
    const state = EditorState.create({
      doc: 'one\ntwo',
      extensions: ownSelection({ finePointer: true, reducedMotion: false })
    });
    view = new EditorView({ state, parent: document.body });
    expect(view.scrollDOM.querySelector(`.cm-layer.${SELECTION_LAYER_CLASS}`)).not.toBeNull();
    expect(view.scrollDOM.querySelector('.cm-layer.cm-selectionLayer')).not.toBeNull();
  });
});
