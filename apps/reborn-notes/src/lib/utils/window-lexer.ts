/**
 * marked's lexer on a long note, a few thousand characters at a time
 * (long notes in WebKit without a regex JIT, 2026-12-13).
 *
 * Why: marked's block lexer tries about a dozen anchored regular expressions
 * (`^...`) on the rest of the note at every block and then cuts the block off
 * the front (`src = src.substring(n)`). An engine that compiles regular
 * expressions answers a failed `^` match at once. JavaScriptCore without its
 * regex JIT (Lockdown Mode on iPhone, iPad and Mac turns the JIT off) does
 * not: a failed match costs time in proportion to the length of the string,
 * about 5 ns a character. The lexer of a whole note is then quadratic:
 * measured with `jsc --useRegExpJIT=false`, 0.36 s for 50 000 characters,
 * 2.3 s for 200 000 and 7.1 s for 391 000, against 0.05 s with the JIT. All
 * of it ran before the first block of the note reached the page.
 *
 * What: the same lexer, the same tokens, but the block pass reads the note
 * through windows of {@link LEX_WINDOW_CHARS}, so no regular expression ever
 * sees more than a window: 0.5 s for the 391 000 characters above. The
 * inline pass runs after the last window, as in marked, so reference links
 * (`[text][label]`) see every definition. With the JIT the windows cost a
 * little instead (55-65 ms against 46 ms: the end of each window is lexed
 * twice), so {@link lexNote} uses them only where a failed match is measured
 * to cost the length of the text ({@link failedMatchCostsLength}); everyone
 * else keeps marked's own lexer on the whole note.
 *
 * Where a window may end. A block lexed in a window is the block marked finds
 * in the whole note only if nothing after the window's end could have changed
 * it, and some blocks look far ahead (a link definition's title on the next
 * lines, a table's second row, a list item going on after an empty line). So
 * a window's tokens are kept only up to a cut that is safe by construction:
 *  - the source before the cut ends with a blank line, which ends every block
 *    that cannot hold one (paragraph, heading, table, block quote, link
 *    definition); the blocks that can (a code fence or an HTML block without
 *    its end, a list still going) reach the end of the window instead, and
 *    the last token of a window is never kept;
 *  - at least one whole line follows the cut inside the window: whether a
 *    list goes on after a blank line is decided by the next line, and a line
 *    cut in half could be read both ways;
 *  - the token after the cut is not a `space` token (marked glues a lone
 *    newline to the token before it, which the next window would not have).
 * Tokens after the cut are dropped and lexed again by the next window, with
 * what they left in the lexer (queued inline text, link definitions) taken
 * out. A window without such a cut (one long block) is lexed again twice as
 * long.
 *
 * The result is checked against marked itself in window-lexer.spec.ts
 * (generated notes, small windows): it relies on marked's `Lexer` internals
 * (`blockTokens`, `inlineQueue`, `tokens.links`, the private `tokenizer`), so
 * that spec is the guard when marked is updated. Token positions come from
 * the `space` rule, which marked asks first at every step of its block loop
 * (see `lexInWindows`): if marked stopped asking it first,
 * no cut would be found and a window would grow to the whole note: the same
 * tokens, at the old cost, and the spec's length check fails.
 */
import { Lexer, type Marked, type Token, type Tokenizer, type TokensList } from 'marked';

/** Characters per window: the fastest sizes measured without the regex JIT were 2000-8000. */
export const LEX_WINDOW_CHARS = 4096;

/** Shorter notes go to marked's lexer whole: nothing to gain below a few windows. */
export const LEX_WHOLE_MAX_CHARS = 16_384;

const PROBE_CHARS = 200_000;
const PROBE_SLOW_MS = 0.25;
let slowFailedMatch: boolean | undefined;

/**
 * Whether a failed anchored match costs this engine time in proportion to the
 * length of the text (see the file comment): measured once, on a rule like
 * marked's heading rule and a text no rule matches. About 1 ms a try on a Mac
 * without the regex JIT, under 0.001 ms with it; the threshold sits between,
 * with room for a clock that ticks once a millisecond (WebKit).
 */
export function failedMatchCostsLength(now: () => number = () => performance.now()): boolean {
  if (slowFailedMatch !== undefined) return slowFailedMatch;
  const text = 'x'.repeat(PROBE_CHARS);
  const rule = /^ {0,3}(#{1,6})(?=\s|$)(.*)(?:\n+|$)/;
  rule.exec(text);
  const start = now();
  let tries = 0;
  do {
    rule.exec(text);
    tries++;
  } while (tries < 50 && now() - start < 4);
  slowFailedMatch = (now() - start) / tries > PROBE_SLOW_MS;
  return slowFailedMatch;
}

/** For tests: measure again. */
export function resetFailedMatchProbe(): void {
  slowFailedMatch = undefined;
}

interface NestedToken {
  type: string;
  tag?: string;
  tokens?: Token[];
  items?: Token[];
  header?: { tokens: Token[] }[];
  rows?: { tokens: Token[] }[][];
}

/**
 * What `token` left in the lexer besides itself: the arrays its inline text
 * will be lexed into, and the link definitions it registered. Walks the
 * blocks inside it (list items, block quotes, table cells).
 */
function collectSideEffects(token: Token, arrays: Set<unknown>, defs: string[]): void {
  const t = token as unknown as NestedToken;
  if (t.type === 'def' && typeof t.tag === 'string') defs.push(t.tag);
  if (Array.isArray(t.tokens)) {
    arrays.add(t.tokens);
    for (const child of t.tokens) collectSideEffects(child, arrays, defs);
  }
  if (Array.isArray(t.items)) for (const item of t.items) collectSideEffects(item, arrays, defs);
  if (t.type === 'table') {
    for (const cell of t.header ?? []) arrays.add(cell.tokens);
    for (const row of t.rows ?? []) for (const cell of row) arrays.add(cell.tokens);
  }
}

/** Take out of the lexer what the dropped tokens of a window left in it. */
function undo(lexer: Lexer, dropped: readonly Token[], queueStart: number): void {
  if (dropped.length === 0) return;
  const arrays = new Set<unknown>();
  const defs: string[] = [];
  for (const token of dropped) collectSideEffects(token, arrays, defs);
  // A `def` token exists only for the definition that registered its label
  // (marked skips a second one), so the label is this token's to take back.
  for (const tag of defs) delete lexer.tokens.links[tag];
  // The queue is in document order: everything from the first entry of a
  // dropped token on belongs to dropped tokens.
  const queue = lexer.inlineQueue;
  for (let i = queueStart; i < queue.length; i++) {
    if (arrays.has(queue[i].tokens)) {
      queue.length = i;
      break;
    }
  }
}

/** `text` up to `offset` ends with a blank line (a newline, spaces or tabs, a newline). */
function endsWithBlankLine(text: string, offset: number): boolean {
  let i = offset - 1;
  if (i < 1 || text.charCodeAt(i) !== 10) return false;
  for (i--; i >= 0; i--) {
    const c = text.charCodeAt(i);
    if (c === 10) return true;
    if (c !== 32 && c !== 9) return false;
  }
  return false;
}

/**
 * How many tokens of a window that does not reach the end of the note can be
 * kept (0: none, lex a longer window), and the source they cover. Rules: the
 * file comment. `starts[k]` is where token `k` starts in `chunk`.
 */
function safeCut(
  tokens: readonly Token[],
  starts: readonly (number | undefined)[],
  chunk: string
): { keep: number; length: number } {
  for (let k = tokens.length - 1; k >= 1; k--) {
    const start = starts[k];
    if (
      start !== undefined &&
      tokens[k].type !== 'space' &&
      endsWithBlankLine(chunk, start) &&
      chunk.indexOf('\n', start) !== -1
    ) {
      return { keep: k, length: start };
    }
  }
  return { keep: 0, length: 0 };
}

/**
 * The tokens of a note: marked's lexer, through windows where that is the
 * faster way (a long note in an engine whose failed matches cost its length).
 * Everywhere else it is `md.lexer(source)` itself.
 */
export function lexNote(md: Marked, source: string): TokensList {
  if (source.length <= LEX_WHOLE_MAX_CHARS || !failedMatchCostsLength()) return md.lexer(source);
  return lexInWindows(md, source);
}

/**
 * `md.lexer(source)`, with the block pass in windows of `windowChars`
 * (the same tokens, including `links`). `md` must not use block-level
 * extensions with a `start` hook: marked then joins paragraphs across the
 * hook's cut, which a window start would not see.
 */
export function lexInWindows(md: Marked, source: string, windowChars = LEX_WINDOW_CHARS): TokensList {
  const src = source.replace(/\r\n|\r/g, '\n');
  const lexer = new Lexer(md.defaults);
  const tokens = lexer.tokens;

  // Where each top-level token of the window starts. Not from the tokens'
  // `raw`: marked uses up source without leaving a token (a link definition
  // for a label that already has one) and glues a lone newline after it to
  // the token before, so the `raw`s do not add up to the source. marked asks
  // the `space` rule first at every step of its block loop, with the source
  // still to read: the last step seen with `k` tokens is the one that made
  // token `k`. `depth` tells the window's own loop from the loops inside it
  // (list items, block quotes).
  // `tokenizer` is private in marked's types; the spec guards its use.
  const tokenizer = (lexer as unknown as { tokenizer: Tokenizer }).tokenizer;
  const space = tokenizer.space;
  const blockTokens = lexer.blockTokens;
  let depth = 0;
  let local: Token[] = [];
  let starts: (number | undefined)[] = [];
  let chunkLength = 0;
  tokenizer.space = function (this: Tokenizer, text: string) {
    if (depth === 1) starts[local.length] = chunkLength - text.length;
    return space.call(this, text);
  };
  lexer.blockTokens = function (this: Lexer, ...args: Parameters<Lexer['blockTokens']>) {
    depth++;
    try {
      return blockTokens.apply(this, args);
    } finally {
      depth--;
    }
  };

  try {
    let pos = 0;
    let size = windowChars;
    while (pos < src.length) {
      const end = Math.min(src.length, pos + size);
      const chunk = src.slice(pos, end);
      const queueStart = lexer.inlineQueue.length;
      local = [];
      starts = [];
      chunkLength = chunk.length;
      lexer.blockTokens(chunk, local);
      if (end === src.length) {
        for (const token of local) tokens.push(token);
        break;
      }
      const cut = safeCut(local, starts, chunk);
      undo(lexer, local.slice(cut.keep), queueStart);
      if (cut.keep === 0) {
        size *= 2;
        continue;
      }
      for (let i = 0; i < cut.keep; i++) tokens.push(local[i]);
      pos += cut.length;
      size = windowChars;
    }
  } finally {
    // The tokenizer may be one object shared by every lexer of `md`.
    tokenizer.space = space;
  }

  for (let i = 0; i < lexer.inlineQueue.length; i++) {
    const next = lexer.inlineQueue[i];
    lexer.inlineTokens(next.src, next.tokens);
  }
  lexer.inlineQueue = [];
  return tokens;
}
