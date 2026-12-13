/**
 * The rendered preview, block by block (long notes, 2026-12-13).
 *
 * A note used to be rendered in one piece: lex, parse, sanitize and insert the
 * whole note, then measure it. For a 400 KB note that blocked the page for
 * half a second on a Mac and for seconds on a phone, at every opening, every
 * ticked checkbox and every key typed in split view. The preview now works in
 * units - one top-level Markdown block each - that are rendered and inserted
 * in pieces and kept between renders (`preview-renderer.ts`).
 *
 * This module holds the parts that do not touch the page:
 *  - {@link splitPreviewUnits}: the units of a lexed note,
 *  - {@link HeadingIds}: the anchor id of each rendered heading,
 *  - {@link commonEnds}: what an edit changed,
 *  - {@link mayHaveExternalImages}: whether the "Load all images" bar may be
 *    needed before the units that need it are rendered,
 *  - the request a consumer sends when it needs blocks not rendered yet
 *    ({@link requestPreviewRender}).
 */
import type { Token } from 'marked';
import { extractHeadings, slugifyHeading } from './heading-outline';
import { rendersNothing, type AnnotatedToken } from './source-line';

/** One or more top-level tokens rendered, sanitized and kept together. */
export interface PreviewUnit {
  tokens: AnnotatedToken[];
  /** The unit's Markdown source: the tokens' `raw`, joined. */
  raw: string;
  /** First and last source line (1-based) of the unit. */
  startLine: number;
  endLine: number;
  /** Renders nothing: a plain block break (`space`) or a link definition. */
  empty: boolean;
  /** Info strings of the fenced code blocks in the unit, at any depth. */
  codeInfos: string[];
}

/**
 * Raw HTML elements that can hold Markdown blocks between their opening and
 * closing lines, e.g. GitHub's
 *
 *     <details>
 *     <summary>More</summary>
 *
 *     **Markdown** inside
 *
 *     </details>
 *
 * marked lexes the opening line, the paragraph and the closing line as three
 * tokens. Rendered and sanitized one by one, the `<details>` would close
 * empty, so a unit that leaves one of these open takes the following tokens
 * in until it is closed. Elements outside the list (`<b>`, `<span>`, `<a>`,
 * `<p>`, ...) do not hold blocks: left open, they end with their unit.
 */
const BLOCK_CONTAINERS: ReadonlySet<string> = new Set([
  'address', 'article', 'aside', 'blockquote', 'center', 'details', 'dialog', 'div', 'dl',
  'fieldset', 'figure', 'footer', 'form', 'header', 'main', 'menu', 'nav', 'ol', 'section',
  'table', 'ul'
]);

/**
 * A comment, or a start / end tag whose quoted attribute values are consumed
 * with it (a `<div` inside `title="..."` is not a tag). Same shape as `TAG`
 * in markdown-to-html.ts.
 */
const TAG =
  /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;

/** Every token in `token`'s subtree, `token` included. */
function walkTokens(token: Token, visit: (t: Token) => void): void {
  visit(token);
  const t = token as Token & {
    tokens?: Token[];
    items?: Token[];
    header?: Array<{ tokens: Token[] }>;
    rows?: Array<Array<{ tokens: Token[] }>>;
  };
  if (Array.isArray(t.tokens)) for (const child of t.tokens) walkTokens(child, visit);
  if (Array.isArray(t.items)) for (const child of t.items) walkTokens(child, visit);
  if (t.type === 'table') {
    for (const cell of t.header ?? []) for (const child of cell.tokens) walkTokens(child, visit);
    for (const row of t.rows ?? []) {
      for (const cell of row) for (const child of cell.tokens) walkTokens(child, visit);
    }
  }
}

/** Open block containers after `token`, given `depth` open before it. */
function containerDepthAfter(depth: number, token: Token): number {
  let d = depth;
  walkTokens(token, (t) => {
    if (t.type !== 'html') return;
    for (const match of t.raw.matchAll(TAG)) {
      const [, closing, name, , selfClosing] = match;
      if (name === undefined) continue; // comment
      if (!BLOCK_CONTAINERS.has(name.toLowerCase())) continue;
      if (closing) d = Math.max(0, d - 1);
      else if (!selfClosing) d++;
    }
  });
  return d;
}

function makeUnit(tokens: AnnotatedToken[]): PreviewUnit {
  const codeInfos: string[] = [];
  for (const token of tokens) {
    walkTokens(token, (t) => {
      if (t.type === 'code') {
        const info = ((t as { lang?: string }).lang ?? '').trim();
        if (info) codeInfos.push(info);
      }
    });
  }
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  return {
    tokens,
    raw: tokens.length === 1 ? (first.raw ?? '') : tokens.map((t) => t.raw ?? '').join(''),
    startLine: first._line ?? 1,
    endLine: last._endLine ?? last._line ?? 1,
    empty: tokens.length === 1 && rendersNothing(first),
    codeInfos
  };
}

/**
 * The render units of a lexed note: one per top-level token, except that a
 * raw HTML block container left open takes the following tokens in until it
 * closes (see {@link BLOCK_CONTAINERS}). Run after `annotateTopLevelLines`
 * and `markExtraBlankLines`.
 */
export function splitPreviewUnits(tokens: readonly AnnotatedToken[]): PreviewUnit[] {
  const units: PreviewUnit[] = [];
  let i = 0;
  while (i < tokens.length) {
    const group = [tokens[i]];
    let depth = containerDepthAfter(0, tokens[i]);
    i++;
    while (depth > 0 && i < tokens.length) {
      group.push(tokens[i]);
      depth = containerDepthAfter(depth, tokens[i]);
      i++;
    }
    units.push(makeUnit(group));
  }
  return units;
}

/**
 * Anchor ids of the rendered headings. A unit's headings take the slugs
 * {@link extractHeadings} gives the headings in its lines - the outline, the
 * table of contents and `note:UUID#slug` links use the same - when the two
 * agree on how many there are; so the ids are right whatever is rendered yet.
 * Where they do not (an underlined heading, one inside a quote or a list,
 * raw HTML), the unit's headings are slugified from their text and numbered
 * past the ids already taken, in document order.
 *
 * Before: the same rule for the whole note at once - one heading the outline
 * did not know turned every id in the note into a slug of its text. Where the
 * two agree, the ids are the same as before.
 */
export class HeadingIds {
  private readonly outline: { line: number; slug: string }[];
  private readonly lineBySlug = new Map<string, number>();
  private taken = new Set<string>();

  constructor(source: string) {
    this.outline = extractHeadings(source).map((h) => ({ line: h.line, slug: h.slug }));
    for (const heading of this.outline) {
      if (!this.lineBySlug.has(heading.slug)) this.lineBySlug.set(heading.slug, heading.line);
    }
    this.restart();
  }

  /** Forget the ids given to other headings; call before a pass over all of them. */
  restart(): void {
    this.taken = new Set(this.lineBySlug.keys());
  }

  /** Source line of the heading with this slug, when the outline knows it. */
  lineOf(slug: string): number | undefined {
    return this.lineBySlug.get(slug);
  }

  /**
   * Ids for the headings rendered from one unit (document order), whose
   * source spans `startLine`..`endLine`. Call unit by unit, in document order.
   */
  forUnit(headings: readonly Element[], startLine: number, endLine: number): string[] {
    if (headings.length === 0) return [];
    const known = this.outlineBetween(startLine, endLine);
    if (known.length === headings.length) return known;
    return headings.map((heading) => {
      const base = slugifyHeading(heading.textContent ?? '') || 'section';
      let id = base;
      for (let n = 1; this.taken.has(id); n++) id = `${base}-${n}`;
      this.taken.add(id);
      return id;
    });
  }

  private outlineBetween(startLine: number, endLine: number): string[] {
    // First outline heading at or after startLine (binary search: notes can
    // have hundreds of headings and this runs per unit).
    let lo = 0;
    let hi = this.outline.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.outline[mid].line < startLine) lo = mid + 1;
      else hi = mid;
    }
    const slugs: string[] = [];
    for (let i = lo; i < this.outline.length && this.outline[i].line <= endLine; i++) {
      slugs.push(this.outline[i].slug);
    }
    return slugs;
  }
}

/**
 * What an update changed: how many units at the start (`prefix`) and at the
 * end (`suffix`) of the old list are the same in the new one. `same(o, n)`
 * compares old unit `o` with new unit `n`; it answers false for an old unit
 * that is not in the page yet.
 */
export function commonEnds(
  oldLength: number,
  newLength: number,
  same: (oldIndex: number, newIndex: number) => boolean
): { prefix: number; suffix: number } {
  const max = Math.min(oldLength, newLength);
  let prefix = 0;
  while (prefix < max && same(prefix, prefix)) prefix++;
  let suffix = 0;
  while (suffix < max - prefix && same(oldLength - 1 - suffix, newLength - 1 - suffix)) suffix++;
  return { prefix, suffix };
}

const MEDIA_TAG = /<(?:img|video|audio|picture)\b/i;

/**
 * True when the note has an image or media file from outside the page, as
 * Markdown or as raw HTML. The "Load all images" bar sits above the note: it
 * shows from the start when this is true, so it does not push the text down
 * when the block that needs it is rendered, and goes away at the end if no
 * placeholder came out after all.
 */
export function mayHaveExternalImages(tokens: readonly Token[]): boolean {
  let found = false;
  for (const token of tokens) {
    walkTokens(token, (t) => {
      if (found) return;
      if (t.type === 'image') {
        found = !(t as { href?: string }).href?.startsWith('data:');
      } else if (t.type === 'html') {
        found = MEDIA_TAG.test(t.raw);
      }
    });
    if (found) return true;
  }
  return false;
}

/**
 * Asked of the preview when blocks it has not rendered yet are needed now: a
 * jump to a heading (`slug` set: render up to it), or a search, "Select all",
 * "Load all images" (no slug: render everything). The preview handles it
 * synchronously, so the blocks are there when the dispatch returns.
 */
export const PREVIEW_RENDER_REQUEST_EVENT = 'rn-preview-render-request';

export interface PreviewRenderRequest {
  slug?: string;
}

/** Ask the preview that holds `el` (or is `el`) to render what is missing. */
export function requestPreviewRender(el: Element | null | undefined, slug?: string): void {
  el?.dispatchEvent(
    new CustomEvent<PreviewRenderRequest>(PREVIEW_RENDER_REQUEST_EVENT, {
      bubbles: true,
      detail: { slug }
    })
  );
}

/**
 * Work done since the browser last had a frame to paint, beyond which the
 * next turn waits for one. Chromium runs `scheduler.yield()` continuations
 * before rendering, so turns alone left frames of 130-170 ms while a long
 * note rendered: input was handled at once, but nothing moved on screen.
 * Work plus the layout of what it added keeps a frame under about 50 ms.
 */
const FRAME_BUDGET_MS = 24;
/** A hidden tab or a paused WebView has no frames: carry on after this. */
const FRAME_WAIT_MAX_MS = 100;
let workSince = -1;

/** A task of its own, without the 4 ms floor nested timers get. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/** After the next frame is painted (or after a while without frames). */
function afterNextFrame(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // From a task, not from the frame callback: that runs before the paint.
      void nextTask().then(resolve);
    };
    const timer = setTimeout(go, FRAME_WAIT_MAX_MS);
    requestAnimationFrame(go);
  });
}

/**
 * Give the browser a turn between two pieces of work: input, and a frame to
 * paint at least every {@link FRAME_BUDGET_MS} of work, or now with `paint`
 * (the top of a note just rendered). `scheduler.yield()` where there is one
 * (Chromium), a message to ourselves elsewhere (WebKit, older Android
 * WebViews).
 */
export function yieldToMain(paint = false): Promise<void> {
  const now = performance.now();
  if (workSince < 0) workSince = now;
  if (
    (paint || now - workSince >= FRAME_BUDGET_MS) &&
    typeof requestAnimationFrame === 'function'
  ) {
    workSince = -1;
    return afterNextFrame();
  }
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (typeof scheduler?.yield === 'function') return scheduler.yield();
  return nextTask();
}
