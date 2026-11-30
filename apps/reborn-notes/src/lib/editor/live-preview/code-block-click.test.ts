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
  });

  function mount(text: string): EditorView {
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
