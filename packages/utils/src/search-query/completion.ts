/**
 * Caret-aware helpers for search box suggestions.
 *
 * Pure string work, no stores and no DOM: which token the caret sits in
 * (`tokenAtCaret`), how to write a name as an operator value
 * (`quoteOperatorValue`) and how to swap the token for a completed one
 * (`replaceCaretToken`). Each app builds its own list of suggestions on top
 * (re/notes: `$lib/search/search-suggestions.ts`).
 *
 * The scan follows the tokenizer in `parser.ts` rule for rule: whitespace and
 * `(` / `)` end a token outside quotes, `"` toggles quoting and is not part of
 * the text, the first unquoted `:` splits key from value, and only a `-` typed
 * outside quotes negates. `completion.test.ts` pins the two against each other.
 */

export interface CaretToken {
  /** Offset in the input where the token under the caret starts. */
  start: number;
  /** Offset where it ends (exclusive). Equal to `start` when the caret sits between tokens. */
  end: number;
  /** The token opens with a `-` typed outside quotes (`-tag:wo`). */
  negated: boolean;
  /**
   * Operator key in front of the caret, lowercased (`tag` in `tag:wo|`), or
   * null while the caret is still in the first part of the token. Not checked
   * against the known operators: the caller decides what a key means.
   */
  key: string | null;
  /**
   * What is typed for the part under the caret, up to the caret, quotes
   * removed: the value so far when `key` is set, otherwise the word so far
   * (without the negating `-`).
   */
  typed: string;
  /** The part under the caret opens with a double quote (a phrase, or a quoted value). */
  quoted: boolean;
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/**
 * The token the caret is in or directly behind. `caret` is an offset into
 * `input` (an input's `selectionStart`); out-of-range values are clamped.
 */
export function tokenAtCaret(input: string, caret: number): CaretToken {
  const at = Math.max(0, Math.min(caret, input.length));
  let i = 0;
  while (i < input.length) {
    while (i < input.length && isWhitespace(input[i])) i++;
    if (i >= input.length || i > at) break;

    if (input[i] === '(' || input[i] === ')') {
      i++;
      continue;
    }

    const start = i;
    let inQuotes = false;
    while (i < input.length) {
      const c = input[i];
      if (!inQuotes && (isWhitespace(c) || c === '(' || c === ')')) break;
      if (c === '"') inQuotes = !inQuotes;
      i++;
    }
    if (at >= start && at <= i) return describeToken(input, start, i, at);
  }
  return { start: at, end: at, negated: false, key: null, typed: '', quoted: false };
}

function describeToken(input: string, start: number, end: number, caret: number): CaretToken {
  let text = '';
  let colonIdx = -1;
  let inQuotes = false;
  let negated = false;
  // Whether the word (before any colon) / the value (after it) opens with a quote.
  let wordQuoted = false;
  let valueQuoted = false;

  for (let i = start; i < caret; i++) {
    const c = input[i];
    if (c === '"') {
      if (colonIdx === -1 && text.length === (negated ? 1 : 0)) wordQuoted = true;
      if (colonIdx !== -1 && text.length === colonIdx + 1) valueQuoted = true;
      inQuotes = !inQuotes;
      continue;
    }
    if (c === ':' && !inQuotes && colonIdx === -1) colonIdx = text.length;
    if (text.length === 0 && c === '-' && !inQuotes) negated = true;
    text += c;
  }

  const keyStart = negated ? 1 : 0;
  if (colonIdx > keyStart) {
    return {
      start,
      end,
      negated,
      key: text.slice(keyStart, colonIdx).toLowerCase(),
      typed: text.slice(colonIdx + 1),
      quoted: valueQuoted
    };
  }
  return { start, end, negated, key: null, typed: text.slice(keyStart), quoted: wordQuoted };
}

/**
 * Write `value` (a tag name, a folder path, a list name) the way the parser
 * reads it back as one operator value: quoted when it holds whitespace or
 * parentheses, bare otherwise. Null when it cannot be written at all - the
 * grammar has no escape for a double quote - or is empty.
 */
export function quoteOperatorValue(value: string): string | null {
  if (!value || value.includes('"')) return null;
  for (const c of value) {
    if (isWhitespace(c) || c === '(' || c === ')') return `"${value}"`;
  }
  return value;
}

/**
 * Swap the token under the caret for `replacement`.
 *
 * `complete: true` - the token is finished: it ends with exactly one space
 * (the one already there is reused) and the caret lands behind that space,
 * ready for the next term. `complete: false` - more is to come (`tag:` waiting
 * for a name): no space, the caret stays directly behind the replacement.
 */
export function replaceCaretToken(
  input: string,
  token: Pick<CaretToken, 'start' | 'end'>,
  replacement: string,
  options: { complete: boolean }
): { value: string; caret: number } {
  const before = input.slice(0, token.start);
  const after = input.slice(token.end);
  if (!options.complete) {
    return { value: before + replacement + after, caret: before.length + replacement.length };
  }
  const spacer = after.length > 0 && isWhitespace(after[0]) ? '' : ' ';
  return {
    value: before + replacement + spacer + after,
    caret: before.length + replacement.length + 1
  };
}
