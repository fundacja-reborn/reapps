/**
 * Renders the preview of a note in pieces and keeps what it rendered
 * (long notes, 2026-12-13; units and the rest of the background in
 * preview-blocks.ts).
 *
 * `update()` lexes the whole note (cheap: ~30 ms for 400 KB on a Mac), splits
 * it into units and compares them with the units already in the page:
 *  - units that did not change stay in the page as they are (a ticked
 *    checkbox or a typed key re-renders one unit, not the note),
 *  - the rest is rendered in slices of a few milliseconds: the first slice
 *    right away (the top of the note shows in the same frame as the title),
 *    the others after giving the browser a turn ({@link yieldToMain}), so
 *    taps, scrolling and painting go on while a long note renders,
 *  - a new `update()` (another note, an edit) stops the slices of the
 *    previous one at the next turn.
 *
 * Consumers that need blocks not rendered yet call {@link PreviewRenderer.flush};
 * {@link PreviewRenderer.refresh} renders again, where they stand, the units
 * whose rendering changed without the note changing (a code language loaded).
 *
 * Every rendered block gets `data-source-line` (scroll-sync), every heading
 * its id (outline, links, table of contents) and every task item its
 * `data-task-index` (checkbox clicks) here; the component adds what only the
 * owner's preview has through the hooks.
 */
import {
  commonEnds,
  HeadingIds,
  splitPreviewUnits,
  yieldToMain,
  type PreviewUnit
} from './preview-blocks';
import { stampSourceLines, type AnnotatedToken } from './source-line';

export interface RenderedUnit {
  fragment: DocumentFragment;
  /** Placeholders with a Load button (for "Load all images"). */
  askPlaceholders: number;
}

/**
 * How the units of an update reach the page:
 *  - `append`: after the kept units at the start (all of the note when
 *    nothing was kept), top to bottom - the slice's blocks are the last ones;
 *  - `insert`: between kept units, in place of the ones that changed;
 *  - `replace`: the same units, rendered again where they stand (a code
 *    language loaded, a setting changed); old blocks stay until replaced.
 */
export type PreviewRenderMode = 'append' | 'insert' | 'replace';

export interface PreviewSlice {
  /** Top-level elements added in this slice, in document order. */
  added: HTMLElement[];
  /** Blocks were taken out of the page in this slice. */
  removed: boolean;
  /** The first slice of an update. */
  first: boolean;
  /** Nothing is left to render. */
  complete: boolean;
  mode: PreviewRenderMode;
}

export interface PreviewRendererHooks {
  /** marked's lexer on the source, with `annotateTopLevelLines` (and blank lines) done. */
  lex(source: string): AnnotatedToken[];
  /** One unit as sanitized nodes. */
  render(unit: PreviewUnit): RenderedUnit;
  /**
   * What a unit's rendering depends on besides its source and the context
   * passed to `update()` (e.g. whether its code language is loaded). Cheap:
   * it runs for every unit at every update.
   */
  unitKey?(unit: PreviewUnit): string;
  /** A heading got its id (new heading, or worked out again). */
  onHeading?(heading: HTMLElement, id: string): void;
  /** After every slice. */
  afterSlice?(slice: PreviewSlice): void;
}

/** Source rendered past the target of `flush(line)`: a few screens. */
const FLUSH_MARGIN_CHARS = 12_000;

export interface PreviewRendererOptions {
  /** Work per slice after the first, in ms. */
  sliceMs?: number;
  /** The first slice ends after this much work (ms)... */
  firstSliceMs?: number;
  /** ...or once this much source is rendered, whichever comes first. */
  firstSliceChars?: number;
  /**
   * Clock and yield, replaceable in tests. `paint`: the yield right after
   * the first slice, which should let the browser paint the top of the note.
   */
  now?: () => number;
  yieldFn?: (paint: boolean) => Promise<void>;
}

interface Entry {
  unit: PreviewUnit;
  /** Context of the update and {@link PreviewRendererHooks.unitKey} it was rendered with. */
  context: string;
  extra: string;
  /** In the page, in order; null while the unit waits to be rendered. */
  nodes: Node[] | null;
  /** Rendered, but its new version waits: the old nodes stay until replaced. */
  stale: boolean;
  askPlaceholders: number;
  /** Its blocks hold a heading or a task item. */
  numbered: boolean;
}

const HEADINGS = 'h1, h2, h3, h4, h5, h6';
const TASKS = 'li.task-list-item[data-task-index]';
const NUMBERED = `${HEADINGS}, ${TASKS}`;

function isElement(node: Node): node is HTMLElement {
  return node.nodeType === 1;
}

/** Some of `nodes` is or holds a heading or a task item. */
function hasNumbered(nodes: readonly Node[] | null): boolean {
  if (!nodes) return false;
  for (const node of nodes) {
    if (!isElement(node)) continue;
    if (node.matches(NUMBERED) || node.querySelector(NUMBERED)) return true;
  }
  return false;
}

/** Elements of `nodes` matching `selector`, themselves or inside, in document order. */
function collect(nodes: readonly Node[], selector: string): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const node of nodes) {
    if (!isElement(node)) continue;
    if (node.matches(selector)) found.push(node);
    for (const el of node.querySelectorAll<HTMLElement>(selector)) found.push(el);
  }
  return found;
}

export class PreviewRenderer {
  private entries: Entry[] = [];
  /** Indexes into `entries` still to (re)render, ascending; `queuePos` is next. */
  private queue: number[] = [];
  private queuePos = 0;
  /** Units in the page to render again where they stand ({@link refresh}). */
  private stale: Entry[] = [];
  /** A slice loop is waiting for its next turn. */
  private running = false;
  /** `insert` mode: inserted units go before this node (null: at the end). */
  private insertBefore: Node | null = null;
  private mode: PreviewRenderMode = 'append';
  private firstSliceDone = false;
  /** Blocks went out of the page in `update()`, reported with the first slice. */
  private removedOnUpdate = false;
  /**
   * `insert` / `replace`: a heading or a task item came or went, so the ids
   * and task numbers of the whole page are worked out again after the slice.
   */
  private renumber = false;
  private generation = 0;
  private headingIds = new HeadingIds('');
  /** `append`: task items numbered so far. */
  private taskCount = 0;
  /** Context of the latest update (with the note's link definitions). */
  private context = '';

  private readonly sliceMs: number;
  private readonly firstSliceMs: number;
  private readonly firstSliceChars: number;
  private readonly now: () => number;
  private readonly yieldFn: (paint: boolean) => Promise<void>;
  /** The next yield follows a first slice: let the browser paint it. */
  private paintPending = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly hooks: PreviewRendererHooks,
    options: PreviewRendererOptions = {}
  ) {
    this.sliceMs = options.sliceMs ?? 8;
    this.firstSliceMs = options.firstSliceMs ?? 40;
    this.firstSliceChars = options.firstSliceChars ?? 6000;
    this.now = options.now ?? (() => performance.now());
    this.yieldFn = options.yieldFn ?? yieldToMain;
  }

  /** Nothing is left to render. */
  get complete(): boolean {
    return this.queuePos >= this.queue.length && this.stale.length === 0;
  }

  /** Load-button placeholders in the blocks in the page. */
  get askPlaceholders(): number {
    let n = 0;
    for (const e of this.entries) if (e.nodes) n += e.askPlaceholders;
    return n;
  }

  /** The units of the latest update. */
  get units(): readonly PreviewUnit[] {
    return this.entries.map((e) => e.unit);
  }

  /** Source line of a heading slug, from the outline of the latest update. */
  headingLine(slug: string): number | undefined {
    return this.headingIds.lineOf(slug);
  }

  /**
   * Render `source`. `headingSource` is the note's own text, for the heading
   * ids (the preview may render a changed copy, with the same lines).
   * `context` is everything else the rendering depends on (labels, image
   * setting, ...): a unit renders again when it changes. `reset` drops what
   * is in the page first (another note).
   */
  update(source: string, headingSource: string, context: string, reset = false): void {
    const generation = ++this.generation;
    const tokens = this.hooks.lex(source);
    const links = (tokens as AnnotatedToken[] & { links?: object }).links;
    // Reference links are resolved into the tokens: a changed definition
    // changes the blocks that use it, so the definitions count as context.
    const linksKey = links && Object.keys(links).length ? JSON.stringify(links) : '';
    const ctx = linksKey ? `${context}\u0000${linksKey}` : context;
    if (ctx !== this.context) this.context = ctx;
    const units = splitPreviewUnits(tokens);
    const extras = units.map((u) => this.hooks.unitKey?.(u) ?? '');
    this.headingIds = new HeadingIds(headingSource);
    this.stale = [];

    this.removedOnUpdate = false;
    if (reset && this.entries.length) {
      this.clear();
      this.removedOnUpdate = true;
    }
    const old = this.entries;
    const same = (o: number, n: number) => this.isCurrent(old[o], units[n], extras[n]);
    const { prefix, suffix } = commonEnds(old.length, units.length, same);
    const oldEnd = old.length - suffix;
    const newEnd = units.length - suffix;

    // The same units, all of them in the page: rendered again where they stand.
    let replace = oldEnd - prefix === newEnd - prefix && newEnd > prefix;
    for (let i = prefix; i < newEnd && replace; i++) {
      replace = old[i].nodes !== null && old[i].unit.raw === units[i].raw;
    }
    this.mode = replace ? 'replace' : suffix === 0 ? 'append' : 'insert';

    const entries: Entry[] = new Array(units.length);
    for (let i = 0; i < prefix; i++) {
      entries[i] = old[i];
      entries[i].unit = units[i];
    }
    for (let k = 1; k <= suffix; k++) {
      const e = old[old.length - k];
      const unit = units[units.length - k];
      // Lines above it changed in number: the blocks get their new lines.
      if (e.unit.startLine !== unit.startLine && e.nodes) {
        stampSourceLines(e.nodes.filter(isElement), unit.tokens);
      }
      e.unit = unit;
      entries[units.length - k] = e;
    }
    for (let i = prefix; i < newEnd; i++) {
      const unit = units[i];
      if (replace) {
        const e = old[i];
        if (this.isCurrent(e, unit, extras[i])) {
          if (e.unit.startLine !== unit.startLine && e.nodes) {
            stampSourceLines(e.nodes.filter(isElement), unit.tokens);
          }
          e.unit = unit;
          entries[i] = e;
        } else {
          entries[i] = { ...e, unit, stale: true };
        }
      } else {
        entries[i] = {
          unit,
          context: '',
          extra: '',
          nodes: null,
          stale: false,
          askPlaceholders: 0,
          numbered: false
        };
      }
    }

    this.renumber = false;
    if (!replace) {
      for (let i = prefix; i < oldEnd; i++) {
        if (!old[i].nodes) continue;
        if (old[i].numbered) this.renumber = true;
        this.removeNodes(old[i]);
        this.removedOnUpdate = true;
      }
      this.insertBefore = null;
      for (let k = suffix; k > 0 && !this.insertBefore; k--) {
        const nodes = old[old.length - k].nodes;
        if (nodes && nodes.length) this.insertBefore = nodes[0];
      }
    }

    this.entries = entries;
    this.queue = [];
    this.queuePos = 0;
    for (let i = prefix; i < newEnd; i++) {
      const e = entries[i];
      if (e.nodes === null || e.stale) this.queue.push(i);
    }
    this.firstSliceDone = false;

    if (this.mode === 'append') {
      // The kept units at the start keep their numbers (nothing above them
      // changed); the new ones continue after them.
      this.headingIds.restart();
      this.taskCount = 0;
      for (let i = 0; i < prefix; i++) this.decorateEntry(entries[i]);
    }

    this.slice(this.firstSliceMs, this.firstSliceChars);
    this.paintPending = true;
    this.scheduleRest(generation);
  }

  /**
   * Render again, where they stand, the units in the page whose
   * {@link PreviewRendererHooks.unitKey} changed since they were rendered
   * (a code language loaded). The rest of the page stays as it is.
   */
  refresh(): void {
    let found = false;
    for (const e of this.entries) {
      if (!e.nodes || e.stale) continue;
      if ((this.hooks.unitKey?.(e.unit) ?? '') === e.extra) continue;
      e.stale = true;
      this.stale.push(e);
      found = true;
    }
    if (found) this.scheduleRest(this.generation);
  }

  /**
   * Render what is left now, or - with `untilLine` - up to and including the
   * unit that holds that source line, and `marginChars` of source after it.
   * For consumers that need blocks not rendered yet (a jump to a heading,
   * search, "Select all"). The margin is a few screens below the target: a
   * page that ended right under a heading could not scroll it to the top,
   * and the jump stopped short (2026-12-13 smoke: 680 px).
   */
  flush(untilLine?: number, marginChars = FLUSH_MARGIN_CHARS): void {
    if (this.complete) return;
    if (untilLine === undefined) {
      this.slice(Infinity, Infinity);
      return;
    }
    let last = this.queuePos;
    while (last < this.queue.length && this.entries[this.queue[last]].unit.startLine <= untilLine) {
      last++;
    }
    for (let after = 0; last < this.queue.length && after < marginChars; last++) {
      after += this.entries[this.queue[last]].unit.raw.length;
    }
    if (last > this.queuePos) this.slice(Infinity, Infinity, last);
  }

  /** Stop and empty the page. */
  destroy(): void {
    this.generation++;
    this.clear();
  }

  /** `entry` is in the page as `unit` renders now. */
  private isCurrent(entry: Entry, unit: PreviewUnit, extra: string): boolean {
    return (
      entry.nodes !== null &&
      !entry.stale &&
      entry.context === this.context &&
      entry.extra === extra &&
      entry.unit.raw === unit.raw
    );
  }

  private clear(): void {
    this.entries = [];
    this.queue = [];
    this.queuePos = 0;
    this.stale = [];
    this.root.replaceChildren();
  }

  private removeNodes(entry: Entry): void {
    if (!entry.nodes) return;
    for (const node of entry.nodes) node.parentNode?.removeChild(node);
    entry.nodes = null;
  }

  private scheduleRest(generation: number): void {
    if (this.complete || this.running) return;
    this.running = true;
    void this.continueLater(generation);
  }

  private async continueLater(generation: number): Promise<void> {
    try {
      while (!this.complete) {
        const paint = this.paintPending;
        this.paintPending = false;
        await this.yieldFn(paint);
        // A newer update (or destroy) took over; or a flush finished the work.
        if (generation !== this.generation || this.complete) return;
        this.slice(this.sliceMs, Infinity);
      }
    } finally {
      this.running = false;
      // An update during the wait found this loop still running: carry on
      // with its work.
      if (generation !== this.generation) this.scheduleRest(this.generation);
    }
  }

  /** Render queued units until the budget is used (or the queue reaches `stopAt`). */
  private slice(budgetMs: number, budgetChars: number, stopAt = Infinity): void {
    const start = this.now();
    let chars = 0;
    const added: HTMLElement[] = [];
    let spent = false;
    // Units to render again where they stand go first: they are in the page
    // already, mostly near the top (a code language loaded while the note
    // was rendering), and a full flush covers them too.
    while (this.stale.length && stopAt === Infinity && !spent) {
      const entry = this.stale.shift()!;
      if (!entry.stale || !this.entries.includes(entry)) continue;
      this.renderEntry(entry, added);
      chars += entry.unit.raw.length;
      spent = this.now() - start >= budgetMs || chars >= budgetChars;
    }
    while (!spent && this.queuePos < this.queue.length && this.queuePos < stopAt) {
      const entry = this.entries[this.queue[this.queuePos]];
      const wasStale = entry.stale;
      this.renderEntry(entry, added);
      this.queuePos++;
      if (this.mode === 'append' && !wasStale) this.decorateEntry(entry);
      chars += entry.unit.raw.length;
      spent = this.now() - start >= budgetMs || chars >= budgetChars;
    }
    if (this.renumber) this.decorateAll();
    const first = !this.firstSliceDone;
    this.firstSliceDone = true;
    this.hooks.afterSlice?.({
      added,
      removed: first && this.removedOnUpdate,
      first,
      complete: this.complete,
      mode: this.mode
    });
  }

  private renderEntry(entry: Entry, added: HTMLElement[]): void {
    // Read before the render: a code language may load in between, and the
    // unit is then rendered with it.
    const extra = this.hooks.unitKey?.(entry.unit) ?? '';
    const { fragment, askPlaceholders } = this.hooks.render(entry.unit);
    const nodes = Array.from(fragment.childNodes);
    const elements = nodes.filter(isElement);
    stampSourceLines(elements, entry.unit.tokens);

    let before: Node | null;
    if (entry.stale) {
      before = entry.nodes && entry.nodes.length ? entry.nodes[0] : this.nextNode(entry);
    } else {
      before = this.insertBefore;
    }
    const numbered = hasNumbered(elements);
    if ((this.mode !== 'append' || entry.stale) && (numbered || (entry.stale && entry.numbered))) {
      this.renumber = true;
    }
    this.root.insertBefore(fragment, before);
    if (entry.stale) {
      for (const node of entry.nodes ?? []) node.parentNode?.removeChild(node);
    }
    entry.nodes = nodes;
    entry.stale = false;
    entry.askPlaceholders = askPlaceholders;
    entry.context = this.context;
    entry.extra = extra;
    entry.numbered = numbered;
    for (const el of elements) added.push(el);
  }

  /** First node of the next unit in the page after `entry`, or null (the end). */
  private nextNode(entry: Entry): Node | null {
    for (let i = this.entries.indexOf(entry) + 1; i < this.entries.length; i++) {
      const nodes = this.entries[i].nodes;
      if (nodes && nodes.length) return nodes[0];
    }
    return null;
  }

  /** Ids and task numbers of every unit in the page, from the top. */
  private decorateAll(): void {
    this.renumber = false;
    this.headingIds.restart();
    this.taskCount = 0;
    for (const entry of this.entries) if (entry.nodes) this.decorateEntry(entry);
  }

  /** Ids of a unit's headings and numbers of its task items; units in order. */
  private decorateEntry(entry: Entry): void {
    const nodes = entry.nodes;
    if (!nodes || !entry.numbered) return;
    const headings = collect(nodes, HEADINGS);
    const ids = this.headingIds.forUnit(headings, entry.unit.startLine, entry.unit.endLine);
    headings.forEach((heading, i) => {
      if (heading.id !== ids[i]) heading.id = ids[i];
      this.hooks.onHeading?.(heading, ids[i]);
    });
    for (const task of collect(nodes, TASKS)) {
      const value = String(this.taskCount++);
      if (task.getAttribute('data-task-index') !== value) task.setAttribute('data-task-index', value);
    }
  }
}
