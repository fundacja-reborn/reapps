// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { CLICK_SLOP_PX, beyondSlop, isPlainClick, stillClick } from './still-click';

const DOC = 'first line of text\nsecond line of text\nthird line of text';

describe('isPlainClick', () => {
  const click = (init: MouseEventInit) => new MouseEvent('mousedown', { button: 0, detail: 1, ...init });

  it('takes a single click of the primary button', () => {
    expect(isPlainClick(click({}))).toBe(true);
  });

  it('leaves extending, adding, double and triple clicks and other buttons alone', () => {
    expect(isPlainClick(click({ shiftKey: true }))).toBe(false);
    expect(isPlainClick(click({ metaKey: true }))).toBe(false);
    expect(isPlainClick(click({ ctrlKey: true }))).toBe(false);
    expect(isPlainClick(click({ altKey: true }))).toBe(false);
    expect(isPlainClick(click({ detail: 2 }))).toBe(false);
    expect(isPlainClick(click({ detail: 3 }))).toBe(false);
    expect(isPlainClick(click({ button: 2 }))).toBe(false);
  });
});

describe('beyondSlop', () => {
  const press = { x: 100, y: 200 };

  it('counts a wobble below the slop as no move', () => {
    expect(beyondSlop(press, 100, 200)).toBe(false);
    expect(beyondSlop(press, 100 + CLICK_SLOP_PX - 1, 200 - (CLICK_SLOP_PX - 1))).toBe(false);
  });

  it('counts the slop or more in either direction as a move', () => {
    expect(beyondSlop(press, 100 + CLICK_SLOP_PX, 200)).toBe(true);
    expect(beyondSlop(press, 100, 200 - CLICK_SLOP_PX)).toBe(true);
  });
});

describe('stillClick (in the editor)', () => {
  let view: EditorView | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
  });

  /**
   * An editor whose own mouse handling is stopped (jsdom has no layout to
   * select from): the test plays CodeMirror's part by dispatching the
   * pointer selections it would.
   */
  function mount(): EditorView {
    const state = EditorState.create({
      doc: DOC,
      extensions: [stillClick(), EditorView.domEventHandlers({ mousedown: () => true })]
    });
    view = new EditorView({ state, parent: document.body });
    return view;
  }

  function press(editor: EditorView, init: MouseEventInit = {}) {
    editor.contentDOM.dispatchEvent(
      new MouseEvent('mousedown', { button: 0, detail: 1, buttons: 1, clientX: 50, clientY: 50, ...init })
    );
  }

  function moveTo(x: number, y: number, buttons = 1) {
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, buttons }));
  }

  function release() {
    document.dispatchEvent(new MouseEvent('mouseup', { clientX: 50, clientY: 50 }));
  }

  function select(editor: EditorView, anchor: number, head = anchor, userEvent = 'select.pointer') {
    editor.dispatch({ selection: EditorSelection.single(anchor, head), userEvent });
  }

  it('applies the caret of the click', () => {
    const editor = mount();
    press(editor);
    select(editor, 25);
    expect(editor.state.selection.main).toMatchObject({ anchor: 25, head: 25 });
  });

  it('keeps the caret when the pointer wobbles over text that moved under it', () => {
    const editor = mount();
    press(editor);
    select(editor, 25);
    moveTo(51, 51);
    // What CodeMirror selects once the layout under the still pointer changed.
    select(editor, 25, 40);
    expect(editor.state.selection.main).toMatchObject({ anchor: 25, head: 25 });
  });

  it('selects as before once the pointer moved the slop or more', () => {
    const editor = mount();
    press(editor);
    select(editor, 25);
    moveTo(50 + CLICK_SLOP_PX, 50);
    select(editor, 25, 40);
    expect(editor.state.selection.main).toMatchObject({ anchor: 25, head: 40 });
    // A drag that comes back near the start is still a drag.
    moveTo(51, 50);
    select(editor, 25, 30);
    expect(editor.state.selection.main).toMatchObject({ anchor: 25, head: 30 });
  });

  it('lets the release of a press inside the selection set its caret', () => {
    // CodeMirror selects nothing on such a press, only on the release.
    const editor = mount();
    select(editor, 5, 30, 'select');
    press(editor);
    release();
    select(editor, 12);
    expect(editor.state.selection.main).toMatchObject({ anchor: 12, head: 12 });
  });

  it('ends with the release of the button', () => {
    const editor = mount();
    press(editor);
    select(editor, 25);
    release();
    select(editor, 25, 40);
    expect(editor.state.selection.main).toMatchObject({ anchor: 25, head: 40 });
  });

  it('ends when a move reports no button (the release was not seen)', () => {
    const editor = mount();
    press(editor);
    select(editor, 25);
    moveTo(50, 50, 0);
    select(editor, 25, 40);
    expect(editor.state.selection.main).toMatchObject({ anchor: 25, head: 40 });
  });

  it('leaves a shift-click and a double click to CodeMirror', () => {
    const editor = mount();
    press(editor, { shiftKey: true });
    select(editor, 5);
    select(editor, 5, 40);
    expect(editor.state.selection.main).toMatchObject({ anchor: 5, head: 40 });
    release();
    press(editor, { detail: 2 });
    select(editor, 19, 25);
    select(editor, 19, 38);
    expect(editor.state.selection.main).toMatchObject({ anchor: 19, head: 38 });
  });

  it('leaves the mouse events after a touch alone', () => {
    const editor = mount();
    // jsdom has no TouchEvent; CodeMirror's own observer reads `targetTouches`.
    const touch = new Event('touchstart');
    Object.defineProperty(touch, 'targetTouches', { value: [] });
    editor.contentDOM.dispatchEvent(touch);
    press(editor);
    select(editor, 25);
    select(editor, 25, 40);
    expect(editor.state.selection.main).toMatchObject({ anchor: 25, head: 40 });
  });

  it('does not stop typing or keyboard selection during a press', () => {
    const editor = mount();
    press(editor);
    select(editor, 25);
    select(editor, 25, 30, 'select');
    expect(editor.state.selection.main).toMatchObject({ anchor: 25, head: 30 });
    editor.dispatch({ changes: { from: 0, insert: 'x' }, selection: { anchor: 1 }, userEvent: 'input.type' });
    expect(editor.state.doc.toString().startsWith('xfirst')).toBe(true);
    expect(editor.state.selection.main.head).toBe(1);
  });
});
