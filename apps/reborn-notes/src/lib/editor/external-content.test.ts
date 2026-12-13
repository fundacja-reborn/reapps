import { describe, expect, it } from 'vitest';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { undo, undoDepth } from '@codemirror/commands';
import {
  clearHistory,
  createHistoryCompartment,
  externalContentChange,
  historyExtension
} from './external-content';

function editor(doc: string) {
  const compartment = createHistoryCompartment();
  let state = EditorState.create({ doc, extensions: [historyExtension(compartment)] });
  const apply = (spec: TransactionSpec | null) => {
    if (spec) state = state.update(spec).state;
  };
  const type = (text: string) =>
    apply({ changes: { from: state.doc.length, insert: text }, userEvent: 'input.type' });
  const pressUndo = () =>
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state;
      }
    });
  return {
    compartment,
    apply,
    type,
    pressUndo,
    get state() {
      return state;
    }
  };
}

describe('externalContentChange', () => {
  it('replaces the whole document and stays out of the undo history', () => {
    const ed = editor('');
    ed.apply(externalContentChange(ed.state, 'Note B text'));
    expect(ed.state.doc.toString()).toBe('Note B text');
    expect(undoDepth(ed.state)).toBe(0);
  });

  it('returns null when the document already holds the text', () => {
    const ed = editor('same');
    expect(externalContentChange(ed.state, 'same')).toBeNull();
  });

  it('undo after opening another note does not bring back the previous note (control: plain replace does)', () => {
    // The bug: a reloaded editor starts empty, the first note arrives as a
    // plain replace, the next note too - and Cmd+Z in that note undid them.
    const buggy = editor('');
    buggy.apply({ changes: { from: 0, insert: 'Note B text' } });
    buggy.apply({ changes: { from: 0, to: buggy.state.doc.length, insert: 'Note C text' } });
    buggy.pressUndo();
    expect(buggy.state.doc.toString()).not.toBe('Note C text');

    const fixed = editor('');
    fixed.apply(externalContentChange(fixed.state, 'Note B text'));
    fixed.apply(externalContentChange(fixed.state, 'Note C text'));
    fixed.pressUndo();
    expect(fixed.state.doc.toString()).toBe('Note C text');
  });
});

describe('clearHistory', () => {
  it('empties the undo history while keeping the document', () => {
    const ed = editor('Note B');
    ed.type(' edited');
    expect(undoDepth(ed.state)).toBe(1);
    for (const spec of clearHistory(ed.compartment)) ed.apply(spec);
    expect(undoDepth(ed.state)).toBe(0);
    expect(ed.state.doc.toString()).toBe('Note B edited');
  });

  it('edits of the previous note cannot be undone into the next one, also when both texts are equal', () => {
    // Two empty notes: the switch changes no text, so only the cleared
    // history keeps Cmd+Z in the second note from replaying the first one.
    const ed = editor('');
    ed.type('typed in the first note');
    ed.apply(externalContentChange(ed.state, ''));
    for (const spec of clearHistory(ed.compartment)) ed.apply(spec);
    ed.pressUndo();
    expect(ed.state.doc.toString()).toBe('');
  });

  it('undo still works for edits made after the switch', () => {
    const ed = editor('');
    ed.apply(externalContentChange(ed.state, 'Note C'));
    for (const spec of clearHistory(ed.compartment)) ed.apply(spec);
    ed.type(' edited');
    ed.pressUndo();
    expect(ed.state.doc.toString()).toBe('Note C');
  });
});
