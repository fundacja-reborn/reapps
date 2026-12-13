/**
 * Text that reaches the editor from outside the user's typing: opening
 * another note, a pull from the server, a file from a synced folder, a
 * restored version.
 *
 * The editor is created once and reused for every note, so its undo history
 * outlives a note switch. Before this module the switch itself was an
 * undoable change: Cmd+Z in the newly opened note brought back the previous
 * note's text (or an empty document after a reload) and the editor saved it
 * as an edit of the open note. Two rules close that:
 *
 * - an outside change never enters the undo history (`externalContentChange`);
 * - opening another note starts the history from scratch (`clearHistory`), so
 *   the user's edits of the previous note cannot be undone into this one -
 *   also when both notes hold the same text (two empty notes).
 */
import {
  Compartment,
  Transaction,
  type EditorState,
  type TransactionSpec
} from '@codemirror/state';
import { history } from '@codemirror/commands';

/**
 * The undo history of one editor, in a compartment of its own so that
 * `clearHistory` can drop it. Create one per editor instance.
 */
export function createHistoryCompartment(): Compartment {
  return new Compartment();
}

/** The history extension wrapped in its compartment, for the editor's extensions. */
export function historyExtension(compartment: Compartment) {
  return compartment.of(history());
}

/**
 * Replace the whole document with `content` as an outside change: it is left
 * out of the undo history. Null when the document already holds `content`.
 */
export function externalContentChange(state: EditorState, content: string): TransactionSpec | null {
  const current = state.doc.toString();
  if (current === content) return null;
  return {
    changes: { from: 0, to: current.length, insert: content },
    annotations: Transaction.addToHistory.of(false)
  };
}

/**
 * The two transactions that empty the undo history: the history field is
 * reconfigured away and back, so it starts fresh. One reconfigure to a new
 * `history()` would keep the old stack (the field stays in the config).
 */
export function clearHistory(compartment: Compartment): [TransactionSpec, TransactionSpec] {
  return [
    { effects: compartment.reconfigure([]) },
    { effects: compartment.reconfigure(history()) }
  ];
}
