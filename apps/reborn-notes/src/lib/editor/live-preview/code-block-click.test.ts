// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { ensureSyntaxTree } from '@codemirror/language';
import { codeBlockBodyAt, textOffsetAtPoint } from './code-block-click';
import { createLivePreviewExtension, getMarkdownExtension } from './index';

function stateOf(doc: string): EditorState {
  const state = EditorState.create({ doc, extensions: getMarkdownExtension() });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

/** jsdom has no caretPositionFromPoint: the tests put a stub on the document. */
type CaretAt = (x: number, y: number) => { offsetNode: Node; offset: number } | null;
const caretHost = document as unknown as { caretPositionFromPoint?: CaretAt };
const originalCaret = caretHost.caretPositionFromPoint;

/**
 * The line correction is measured one frame later (after CodeMirror's own
 * scroll anchoring). The tests run animation frames at once.
 */
function framesNow(): void {
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    callback(0);
    return 0;
  });
}

describe('codeBlockBodyAt', () => {
  it('gives the code between the fences, as the widget shows it', () => {
    const doc = 'Intro\n\n```js\nconst a = 1;\nconst b = 2;\n```\n\nAfter';
    const state = stateOf(doc);
    const body = codeBlockBodyAt(state, doc.indexOf('```js'));
    expect(body).not.toBeNull();
    expect(state.doc.sliceString(body!.from, body!.to)).toBe('const a = 1;\nconst b = 2;');
  });

  it('finds the block from any position on its opening fence line', () => {
    const doc = '```\ncode\n```';
    const state = stateOf(doc);
    expect(codeBlockBodyAt(state, 2)).toEqual({ from: 4, to: 8 });
  });

  it('finds a block that opens inside a list item', () => {
    const doc = '- item\n\n  ```\n  code\n  ```\n';
    const state = stateOf(doc);
    const fenceLine = state.doc.line(3);
    const body = codeBlockBodyAt(state, fenceLine.from);
    expect(body).not.toBeNull();
    expect(state.doc.sliceString(body!.from, body!.to)).toBe('code');
  });

  it('puts the caret on the first inner line of a block of blank lines', () => {
    const doc = '```\n\n\n```';
    const state = stateOf(doc);
    // The parser marks the blank lines as code, the same slice the widget shows.
    expect(codeBlockBodyAt(state, 0)?.from).toBe(4);
  });

  it('puts the caret after the opening fence of a block with no inner line', () => {
    const doc = '```py\n```';
    const state = stateOf(doc);
    expect(codeBlockBodyAt(state, 0)).toEqual({ from: 5, to: 5 });
  });

  it('finds nothing on a line that does not open a code block', () => {
    const doc = 'Text\n\n```\ncode\n```';
    const state = stateOf(doc);
    expect(codeBlockBodyAt(state, 0)).toBeNull();
    // The closing fence line belongs to the block but does not open it.
    expect(codeBlockBodyAt(state, doc.lastIndexOf('```'))).toBeNull();
  });
});

describe('textOffsetAtPoint', () => {
  afterEach(() => {
    caretHost.caretPositionFromPoint = originalCaret;
    document.body.innerHTML = '';
  });

  function pointAt(node: Node, offset: number): void {
    caretHost.caretPositionFromPoint = () => ({ offsetNode: node, offset });
  }

  it('counts the characters before the point across highlight spans', () => {
    const pre = document.createElement('pre');
    pre.innerHTML = '<code><span>const</span> a = <span>1</span>;\nnext</code>';
    document.body.appendChild(pre);
    const one = pre.querySelectorAll('span')[1].firstChild!;
    pointAt(one, 1);
    expect(textOffsetAtPoint(pre, 0, 0)).toBe('const a = 1'.length);
  });

  it('is null when the point resolves outside the element', () => {
    const pre = document.createElement('pre');
    pre.textContent = 'code';
    const outside = document.createElement('p');
    outside.textContent = 'elsewhere';
    document.body.append(pre, outside);
    pointAt(outside.firstChild!, 2);
    expect(textOffsetAtPoint(pre, 0, 0)).toBeNull();
  });
});

describe('codeBlockClickSelection (in the editor)', () => {
  let view: EditorView | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    caretHost.caretPositionFromPoint = originalCaret;
    vi.restoreAllMocks();
  });

  function mount(text: string): EditorView {
    framesNow();
    const state = EditorState.create({
      doc: text,
      extensions: [getMarkdownExtension(), createLivePreviewExtension()]
    });
    ensureSyntaxTree(state, state.doc.length, 5000);
    view = new EditorView({ state, parent: document.body });
    return view;
  }

  /** The selection the editor's mouse selection styles give for a press on `target`. */
  function pressOn(editor: EditorView, target: Element, init: MouseEventInit = {}) {
    const event = new MouseEvent('mousedown', { button: 0, detail: 1, ...init });
    Object.defineProperty(event, 'target', { value: target });
    for (const make of editor.state.facet(EditorView.mouseSelectionStyle)) {
      const style = make(editor, event);
      if (style) return style.get(event, false, false);
    }
    return null;
  }

  it('puts the caret on the clicked character of the code, not before the fence', () => {
    const text = 'Intro\n\n```\nfirst line\nsecond line\n```\n';
    const editor = mount(text);
    const code = editor.contentDOM.querySelector('.cm-lp-codeblock code');
    expect(code).not.toBeNull();
    // Click on the "c" of "second".
    caretHost.caretPositionFromPoint = () => ({
      offsetNode: code!.firstChild!,
      offset: 'first line\nse'.length
    });
    const selection = pressOn(editor, code!);
    expect(selection).not.toBeNull();
    expect(selection!.main.empty).toBe(true);
    expect(selection!.main.head).toBe(text.indexOf('second') + 2);
  });

  it('falls back to the first character of the code when the click is beside the text', () => {
    const text = '```\ncode\n```\n';
    const editor = mount(text);
    const pre = editor.contentDOM.querySelector('.cm-lp-codeblock')!;
    caretHost.caretPositionFromPoint = () => null;
    const selection = pressOn(editor, pre);
    expect(selection!.main.head).toBe(text.indexOf('code'));
  });

  it('asks for the line correction only once the click selection is applied', () => {
    // Not while building the selection: a transaction filter (bidi-line-edge)
    // reads the layout before the selection lands and would run the measure on
    // the old layout, where the block is still the widget.
    const text = '```\nfirst line\nsecond line\n```\n';
    const editor = mount(text);
    const code = editor.contentDOM.querySelector('.cm-lp-codeblock code')!;
    caretHost.caretPositionFromPoint = () => ({ offsetNode: code.firstChild!, offset: 3 });
    const requestMeasure = vi.spyOn(editor, 'requestMeasure');
    const event = new MouseEvent('mousedown', { button: 0, detail: 1 });
    Object.defineProperty(event, 'target', { value: code });
    const style = editor.state
      .facet(EditorView.mouseSelectionStyle)
      .map((make) => make(editor, event))
      .find((s) => s !== null)!;
    const selection = style.get(event, false, false);
    expect(requestMeasure).not.toHaveBeenCalled();

    const updateWith = (userEvent: string) =>
      ({
        docChanged: false,
        transactions: [
          editor.state.update({ selection: EditorSelection.create(selection.ranges), userEvent })
        ]
      }) as unknown as ViewUpdate;
    style.update(updateWith('select'));
    expect(requestMeasure).not.toHaveBeenCalled();
    style.update(updateWith('select.pointer'));
    expect(requestMeasure).toHaveBeenCalledTimes(1);
    style.update(updateWith('select.pointer'));
    expect(requestMeasure).toHaveBeenCalledTimes(1);
  });

  it('measures the line correction a frame later, after CodeMirror keeps its top line', () => {
    // Measuring in the click's own cycle corrected a block folding ABOVE the
    // clicked one a second time, on top of CodeMirror's anchoring.
    const text = '```\nfirst line\nsecond line\n```\n';
    const editor = mount(text);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const code = editor.contentDOM.querySelector('.cm-lp-codeblock code')!;
    caretHost.caretPositionFromPoint = () => ({ offsetNode: code.firstChild!, offset: 3 });
    const requestMeasure = vi.spyOn(editor, 'requestMeasure');
    const event = new MouseEvent('mousedown', { button: 0, detail: 1 });
    Object.defineProperty(event, 'target', { value: code });
    const style = editor.state
      .facet(EditorView.mouseSelectionStyle)
      .map((make) => make(editor, event))
      .find((s) => s !== null)!;
    const selection = style.get(event, false, false);
    style.update({
      docChanged: false,
      transactions: [
        editor.state.update({
          selection: EditorSelection.create(selection.ranges),
          userEvent: 'select.pointer'
        })
      ]
    } as unknown as ViewUpdate);
    const corrections = () => requestMeasure.mock.calls.filter(([request]) => request).length;
    expect(corrections()).toBe(0);
    expect(frames).toHaveLength(1);
    frames[0](0);
    expect(corrections()).toBe(1);
  });

  it('leaves shift-clicks and double clicks to CodeMirror', () => {
    const editor = mount('```\ncode\n```\n');
    const code = editor.contentDOM.querySelector('.cm-lp-codeblock code')!;
    caretHost.caretPositionFromPoint = () => ({ offsetNode: code.firstChild!, offset: 1 });
    const own = (init: MouseEventInit) => {
      const event = new MouseEvent('mousedown', { button: 0, detail: 1, ...init });
      Object.defineProperty(event, 'target', { value: code });
      return editor.state.facet(EditorView.mouseSelectionStyle).some((make) => make(editor, event));
    };
    expect(own({})).toBe(true);
    expect(own({ shiftKey: true })).toBe(false);
    expect(own({ detail: 2 })).toBe(false);
    expect(own({ button: 2 })).toBe(false);
  });
});

describe('codeBlockTapSelection (in the editor)', () => {
  let view: EditorView | null = null;
  let now = 1_000_000;

  afterEach(() => {
    view?.destroy();
    view = null;
    caretHost.caretPositionFromPoint = originalCaret;
    vi.restoreAllMocks();
  });

  function mount(text: string): EditorView {
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    framesNow();
    const state = EditorState.create({
      doc: text,
      extensions: [getMarkdownExtension(), createLivePreviewExtension()]
    });
    ensureSyntaxTree(state, state.doc.length, 5000);
    view = new EditorView({ state, parent: document.body });
    return view;
  }

  interface Point {
    x: number;
    y: number;
  }

  /** jsdom has no Touch: the events carry plain objects with the client coordinates. */
  function touch(type: string, target: Element, down: Point[], changed: Point[]): void {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const list = (points: Point[]) => points.map((p) => ({ clientX: p.x, clientY: p.y }));
    Object.defineProperty(event, 'touches', { value: list(down) });
    Object.defineProperty(event, 'targetTouches', { value: list(down) });
    Object.defineProperty(event, 'changedTouches', { value: list(changed) });
    target.dispatchEvent(event);
  }

  /** A finger down at `from`, lifted at `to` after `ms`. */
  function tap(target: Element, from: Point, to: Point = from, ms = 100): void {
    touch('touchstart', target, [from], [from]);
    if (to !== from) touch('touchmove', target, [to], [to]);
    now += ms;
    touch('touchend', target, [], [to]);
  }

  /** The caret the browser places for a tap, read into the editor as CodeMirror does. */
  function browserCaret(editor: EditorView, anchor: number, head = anchor): void {
    editor.dispatch({ selection: EditorSelection.single(anchor, head), userEvent: 'select' });
  }

  const text = 'Intro\n\n```\nfirst line\nsecond line\n```\n';
  const fence = text.indexOf('```');

  function codeOf(editor: EditorView): Element {
    const code = editor.contentDOM.querySelector('.cm-lp-codeblock code');
    expect(code).not.toBeNull();
    // The tap lands on the "c" of "second".
    caretHost.caretPositionFromPoint = () => ({
      offsetNode: code!.firstChild!,
      offset: 'first line\nse'.length
    });
    return code!;
  }

  it('moves the caret the browser put before the fence to the tapped character', () => {
    const editor = mount(text);
    tap(codeOf(editor), { x: 50, y: 40 });
    browserCaret(editor, fence);
    expect(editor.state.selection.main.empty).toBe(true);
    expect(editor.state.selection.main.head).toBe(text.indexOf('second') + 2);
  });

  it('keeps the tapped line under the finger once the new layout is in', () => {
    const editor = mount(text);
    const code = codeOf(editor);
    const requestMeasure = vi.spyOn(editor, 'requestMeasure');
    // CodeMirror asks for its own measure (no argument) on every update; the
    // line correction is a request with a read / write pair.
    const lineCorrections = () => requestMeasure.mock.calls.filter(([request]) => request).length;
    tap(code, { x: 50, y: 40 });
    expect(lineCorrections()).toBe(0);
    browserCaret(editor, fence);
    expect(lineCorrections()).toBe(1);
    browserCaret(editor, 0);
    expect(lineCorrections()).toBe(1);
  });

  it('does not move the note for a tap beside the text', () => {
    const editor = mount(text);
    const pre = editor.contentDOM.querySelector('.cm-lp-codeblock')!;
    caretHost.caretPositionFromPoint = () => null;
    const requestMeasure = vi.spyOn(editor, 'requestMeasure');
    tap(pre, { x: 300, y: 40 });
    browserCaret(editor, fence);
    expect(requestMeasure.mock.calls.filter(([request]) => request)).toHaveLength(0);
  });

  it('changes only the first selection after the tap', () => {
    const editor = mount(text);
    tap(codeOf(editor), { x: 50, y: 40 });
    browserCaret(editor, fence);
    browserCaret(editor, fence);
    expect(editor.state.selection.main.head).toBe(fence);
  });

  it('leaves a swipe, a long press and a late caret to the browser', () => {
    const editor = mount(text);
    const code = codeOf(editor);

    tap(code, { x: 50, y: 40 }, { x: 50, y: 70 });
    browserCaret(editor, fence);
    expect(editor.state.selection.main.head).toBe(fence);

    browserCaret(editor, 0);
    tap(code, { x: 50, y: 40 }, { x: 50, y: 40 }, 800);
    browserCaret(editor, fence);
    expect(editor.state.selection.main.head).toBe(fence);

    browserCaret(editor, 0);
    tap(code, { x: 50, y: 40 });
    now += 2000;
    browserCaret(editor, fence);
    expect(editor.state.selection.main.head).toBe(fence);
  });

  it('leaves a selected range (long press, double tap) as it is', () => {
    const editor = mount(text);
    tap(codeOf(editor), { x: 50, y: 40 });
    const word = text.indexOf('second');
    browserCaret(editor, word, word + 'second'.length);
    expect(editor.state.selection.main.from).toBe(word);
    expect(editor.state.selection.main.to).toBe(word + 'second'.length);
  });

  it('ignores a tap on the copy button and a tap outside code blocks', () => {
    const editor = mount(text);
    codeOf(editor);
    const copy = editor.contentDOM.querySelector('.cm-lp-code-copy')!;
    tap(copy, { x: 50, y: 40 });
    browserCaret(editor, fence);
    expect(editor.state.selection.main.head).toBe(fence);

    browserCaret(editor, text.length);
    const intro = editor.contentDOM.querySelector('.cm-line')!;
    tap(intro, { x: 5, y: 5 });
    browserCaret(editor, 2);
    expect(editor.state.selection.main.head).toBe(2);
  });

  it('drops the tap when the note changed before the caret came', () => {
    const editor = mount(text);
    tap(codeOf(editor), { x: 50, y: 40 });
    editor.dispatch({ changes: { from: 0, insert: 'New ' } });
    browserCaret(editor, fence + 4);
    expect(editor.state.selection.main.head).toBe(fence + 4);
  });

  it('puts a tap beside the text on the first character of the code', () => {
    const editor = mount(text);
    const pre = editor.contentDOM.querySelector('.cm-lp-codeblock')!;
    caretHost.caretPositionFromPoint = () => null;
    tap(pre, { x: 300, y: 40 });
    browserCaret(editor, fence);
    expect(editor.state.selection.main.head).toBe(text.indexOf('first'));
  });

  describe('first tap into an unfocused editor (Firefox)', () => {
    /** jsdom does not focus a contenteditable; the test says when the editor has focus. */
    function focusable(editor: EditorView): { focus: () => void; blur: () => void } {
      let focused = false;
      Object.defineProperty(editor, 'hasFocus', { get: () => focused, configurable: true });
      return {
        focus: () => {
          focused = true;
        },
        blur: () => {
          focused = false;
        }
      };
    }

    /** What Gecko does on focus: the browser's caret at the start of the content. */
    function geckoFocusCaret(editor: EditorView): void {
      editor.dom.ownerDocument.getSelection()!.collapse(editor.contentDOM, 0);
    }

    function click(target: Element): void {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    }

    it('puts the caret on the tapped character when no caret change came', () => {
      const editor = mount(text);
      const focus = focusable(editor);
      const code = codeOf(editor);
      // Edit just opened: the state has its caret at the start of the note.
      expect(editor.state.selection.main.head).toBe(0);
      tap(code, { x: 50, y: 40 });
      focus.focus();
      geckoFocusCaret(editor);
      click(code);
      expect(editor.state.selection.main.empty).toBe(true);
      expect(editor.state.selection.main.head).toBe(text.indexOf('second') + 2);
    });

    it('keeps the tapped line under the finger', () => {
      const editor = mount(text);
      const focus = focusable(editor);
      const code = codeOf(editor);
      const requestMeasure = vi.spyOn(editor, 'requestMeasure');
      tap(code, { x: 50, y: 40 });
      focus.focus();
      geckoFocusCaret(editor);
      click(code);
      expect(requestMeasure.mock.calls.filter(([request]) => request)).toHaveLength(1);
    });

    it('leaves a browser caret that is still to be read to the caret filter', () => {
      const editor = mount(text);
      const focus = focusable(editor);
      const code = codeOf(editor);
      tap(code, { x: 50, y: 40 });
      focus.focus();
      // The browser put its caret elsewhere; CodeMirror reads it after the click.
      const intro = editor.contentDOM.querySelector('.cm-line')!.firstChild!;
      editor.dom.ownerDocument.getSelection()!.collapse(intro, 2);
      click(code);
      expect(editor.state.selection.main.head).toBe(0);
      browserCaret(editor, fence);
      expect(editor.state.selection.main.head).toBe(text.indexOf('second') + 2);
    });

    it('does nothing on the click of a tap into an editor that had focus', () => {
      const editor = mount(text);
      const focus = focusable(editor);
      const code = codeOf(editor);
      focus.focus();
      tap(code, { x: 50, y: 40 });
      geckoFocusCaret(editor);
      click(code);
      expect(editor.state.selection.main.head).toBe(0);
    });

    it('does nothing for a swipe, a late click or a changed note', () => {
      const editor = mount(text);
      const focus = focusable(editor);
      const code = codeOf(editor);

      tap(code, { x: 50, y: 40 }, { x: 50, y: 70 });
      focus.focus();
      geckoFocusCaret(editor);
      click(code);
      expect(editor.state.selection.main.head).toBe(0);

      focus.blur();
      tap(code, { x: 50, y: 40 });
      focus.focus();
      geckoFocusCaret(editor);
      now += 2000;
      click(code);
      expect(editor.state.selection.main.head).toBe(0);

      focus.blur();
      tap(code, { x: 50, y: 40 });
      editor.dispatch({ changes: { from: text.length, insert: 'more' } });
      focus.focus();
      geckoFocusCaret(editor);
      click(code);
      expect(editor.state.selection.main.head).toBe(0);
    });
  });
});
