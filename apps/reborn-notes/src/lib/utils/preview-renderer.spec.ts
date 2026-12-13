// @vitest-environment jsdom
/**
 * The preview rendered in pieces (preview-renderer.ts): the same page as the
 * note rendered whole, slices that give the browser a turn, an update that
 * stops the previous one, edits that keep the blocks they did not touch, task
 * numbers and heading ids that stay right through all of it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Marked } from 'marked';

import { markExtraBlankLines } from './blank-lines';
import { assignHeadingSlugs, extractHeadings } from './heading-outline';
import { createMarkdownListRenderers } from './markdown-to-html';
import type { PreviewUnit } from './preview-blocks';
import {
  PreviewRenderer,
  type PreviewRendererOptions,
  type PreviewSlice
} from './preview-renderer';
import { sanitizePreviewFragment } from './preview-sanitize';
import { annotateTopLevelLines, stampSourceLines } from './source-line';

afterEach(() => {
  document.body.innerHTML = '';
});

function createMarked() {
  const md = new Marked({ gfm: true, breaks: true });
  const { renderer, reset } = createMarkdownListRenderers();
  md.use({ renderer });
  const lex = (source: string) => {
    const tokens = md.lexer(source);
    annotateTopLevelLines(tokens);
    markExtraBlankLines(tokens);
    return tokens;
  };
  return { md, reset, lex };
}

const sanitizeOptions = {
  imageLoadMode: 'ask' as const,
  sharedContent: false,
  translate: (key: string) => key
};

/** The preview before: the whole note parsed, sanitized and decorated at once. */
function renderWhole(source: string): HTMLElement {
  const { md, reset, lex } = createMarked();
  reset();
  const tokens = lex(source);
  const { fragment } = sanitizePreviewFragment(md.parser(tokens) as string, sanitizeOptions);
  const root = document.createElement('div');
  root.append(fragment);
  stampSourceLines([...root.children], tokens);
  const headings = [...root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')];
  const slugs = extractHeadings(source).map((h) => h.slug);
  const ids =
    slugs.length === headings.length
      ? slugs
      : assignHeadingSlugs(headings.map((h) => h.textContent ?? ''));
  headings.forEach((h, i) => (h.id = ids[i]));
  return root;
}

interface Harness {
  root: HTMLElement;
  renderer: PreviewRenderer;
  slices: PreviewSlice[];
  rendered: PreviewUnit[];
  /** Give the renderer its next turn and let it work. */
  turn(): Promise<void>;
  /** Turns until nothing is left. */
  drain(): Promise<void>;
  pendingTurns(): number;
  languages: Set<string>;
}

function harness(options: PreviewRendererOptions = {}): Harness {
  const { md, reset, lex } = createMarked();
  const root = document.createElement('div');
  document.body.appendChild(root);
  const slices: PreviewSlice[] = [];
  const rendered: PreviewUnit[] = [];
  const waiting: Array<() => void> = [];
  const languages = new Set<string>();
  let clock = 0;
  const renderer = new PreviewRenderer(
    root,
    {
      lex,
      render(unit) {
        rendered.push(unit);
        reset();
        let html = md.parser(unit.tokens) as string;
        // Stands in for the highlighter: a loaded language shows in the HTML.
        for (const info of unit.codeInfos) {
          if (languages.has(info)) html = html.replace('<pre>', `<pre data-lang="${info}">`);
        }
        return sanitizePreviewFragment(html, sanitizeOptions);
      },
      unitKey: (unit) => unit.codeInfos.map((info) => (languages.has(info) ? '1' : '0')).join(''),
      afterSlice: (slice) => slices.push(slice)
    },
    {
      // Every unit costs 1 ms: slices are counted in units.
      now: () => clock++,
      sliceMs: 3,
      firstSliceMs: 3,
      firstSliceChars: Infinity,
      yieldFn: () => new Promise<void>((resolve) => waiting.push(resolve)),
      ...options
    }
  );
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  return {
    root,
    renderer,
    slices,
    rendered,
    languages,
    pendingTurns: () => waiting.length,
    async turn() {
      waiting.shift()?.();
      await settle();
    },
    async drain() {
      for (let i = 0; i < 10_000 && (waiting.length || !renderer.complete); i++) {
        waiting.shift()?.();
        await settle();
      }
    }
  };
}

/** HTML without the source-line stamps (checked on their own). */
function html(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const el of copy.querySelectorAll('[data-source-line]')) {
    el.removeAttribute('data-source-line');
    el.removeAttribute('data-source-line-end');
  }
  return copy.innerHTML;
}

const tasks = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('li.task-list-item')].map((li) => [
    li.dataset.taskIndex,
    li.querySelector('input')?.checked ? 'x' : ' '
  ]);

const NOTE = [
  '# Notes',
  '',
  'Intro with a [reference][ref] and `code`.',
  '',
  '## Tasks',
  '',
  '- [ ] first',
  '- [x] second',
  '  - [ ] nested',
  '',
  '1. one',
  '2. two',
  '',
  '## Tasks',
  '',
  '> quoted',
  '> - [ ] task in a quote',
  '',
  '```bash',
  'echo hi',
  '```',
  '',
  '| a | b |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '',
  '',
  '<details>',
  '<summary>More</summary>',
  '',
  '- [ ] inside details',
  '',
  '</details>',
  '',
  '---',
  '',
  '![picture](https://example.com/p.png)',
  '',
  '[ref]: https://example.com/ref',
  '',
  '### End',
  '',
  '- [ ] last'
].join('\n');

describe('PreviewRenderer - the same page as the whole note rendered at once', () => {
  it('renders the same blocks, ids and task numbers', async () => {
    const h = harness();
    h.renderer.update(NOTE, NOTE, 'ctx');
    await h.drain();
    expect(html(h.root)).toBe(html(renderWhole(NOTE)));
    expect(tasks(h.root).map(([i]) => i)).toEqual(['0', '1', '2', '3', '4', '5']);
    expect([...h.root.querySelectorAll('h1, h2, h3')].map((el) => el.id)).toEqual([
      'notes',
      'tasks',
      'tasks-1',
      'end'
    ]);
  });

  it('stamps source lines per block, the ones after an HTML container too', async () => {
    const h = harness();
    h.renderer.update(NOTE, NOTE, 'ctx');
    await h.drain();
    const line = (selector: string) => h.root.querySelector(selector)?.getAttribute('data-source-line');
    expect(line('h1')).toBe('1');
    expect(line('details')).toBe('29');
    expect(line('hr')).toBe('36');
    expect(line('h3')).toBe('42');
  });

  it('counts the image placeholders of all blocks', async () => {
    const h = harness();
    h.renderer.update(NOTE, NOTE, 'ctx');
    await h.drain();
    expect(h.renderer.askPlaceholders).toBe(1);
  });
});

describe('PreviewRenderer - slices', () => {
  const long = Array.from({ length: 40 }, (_, i) => `## Part ${i}\n\n- [ ] task ${i}`).join('\n\n');

  it('renders the top right away and the rest a slice per turn', async () => {
    const h = harness();
    h.renderer.update(long, long, 'ctx');
    expect(h.slices).toHaveLength(1);
    expect(h.slices[0]).toMatchObject({ first: true, complete: false, mode: 'append' });
    const firstCount = h.root.children.length;
    expect(firstCount).toBeGreaterThan(0);
    expect(firstCount).toBeLessThan(80);
    expect(h.pendingTurns()).toBe(1);

    await h.turn();
    expect(h.root.children.length).toBeGreaterThan(firstCount);
    await h.drain();
    expect(h.renderer.complete).toBe(true);
    expect(h.slices[h.slices.length - 1]).toMatchObject({ first: false, complete: true });
    expect(html(h.root)).toBe(html(renderWhole(long)));
  });

  it('asks the browser to paint after the first slice only', async () => {
    const waiting: (() => void)[] = [];
    const asked: boolean[] = [];
    const h = harness({
      yieldFn: (paint) => {
        asked.push(paint);
        return new Promise<void>((resolve) => waiting.push(resolve));
      }
    });
    h.renderer.update(long, long, 'ctx');
    for (let i = 0; i < 4; i++) {
      waiting.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(asked.slice(0, 4)).toEqual([true, false, false, false]);
  });

  it('numbers tasks and headings right while the note is still coming', async () => {
    const h = harness();
    h.renderer.update(long, long, 'ctx');
    await h.turn();
    const shown = tasks(h.root).map(([i]) => i);
    expect(shown).toEqual(shown.map((_, i) => String(i)));
    const ids = [...h.root.querySelectorAll('h2')].map((el) => el.id);
    expect(ids).toEqual(ids.map((_, i) => `part-${i}`));
  });

  it('renders everything at once on request, or up to a line', async () => {
    const h = harness();
    h.renderer.update(long, long, 'ctx');
    const line = h.renderer.headingLine('part-20');
    expect(line).toBe(81);
    h.renderer.flush(line, 0);
    let ids = [...h.root.querySelectorAll('h2')].map((el) => el.id);
    expect(ids).toContain('part-20');
    expect(ids).not.toContain('part-21');
    // With a margin: some source after the target too, so a jump can scroll
    // the heading to the top.
    h.renderer.flush(line, 100);
    ids = [...h.root.querySelectorAll('h2')].map((el) => el.id);
    expect(ids).toContain('part-22');
    expect(ids).not.toContain('part-30');
    h.renderer.flush();
    expect(h.renderer.complete).toBe(true);
    expect(h.root.querySelectorAll('h2')).toHaveLength(40);
    // The waiting turn finds nothing left to do.
    await h.turn();
    expect(h.slices.filter((s) => s.complete)).toHaveLength(1);
  });

  it('stops the previous update when a new one comes (another note)', async () => {
    const h = harness();
    h.renderer.update(long, long, 'ctx');
    const other = '# Other\n\njust this';
    h.renderer.update(other, other, 'ctx');
    expect(h.renderer.complete).toBe(true);
    await h.drain();
    expect(html(h.root)).toBe(html(renderWhole(other)));
    expect(h.rendered.some((u) => u.raw.includes('Part 39'))).toBe(false);
  });

  it('carries on with an update that came while a turn was awaited', async () => {
    const h = harness();
    h.renderer.update(long, long, 'ctx');
    const longer = long + '\n\n## Part 40\n\n- [ ] task 40';
    h.renderer.update(longer, longer, 'ctx');
    await h.drain();
    expect(h.renderer.complete).toBe(true);
    expect(html(h.root)).toBe(html(renderWhole(longer)));
  });

  it('empties the page on destroy', async () => {
    const h = harness();
    h.renderer.update(long, long, 'ctx');
    h.renderer.destroy();
    await h.drain();
    expect(h.root.children).toHaveLength(0);
  });
});

describe('PreviewRenderer - edits keep the blocks they did not touch', () => {
  const base = [
    '# Title',
    '',
    'First paragraph.',
    '',
    '- [ ] one',
    '- [ ] two',
    '',
    '## Middle',
    '',
    'Second paragraph.',
    '',
    '- [ ] three',
    '',
    '## Middle',
    '',
    'Last paragraph.'
  ].join('\n');

  async function rendered(source: string) {
    const h = harness({ sliceMs: Infinity, firstSliceMs: Infinity });
    h.renderer.update(source, source, 'ctx');
    await h.drain();
    return h;
  }

  it('re-renders only the changed block (a ticked checkbox)', async () => {
    const h = await rendered(base);
    const before = [...h.root.children];
    h.rendered.length = 0;
    const ticked = base.replace('- [ ] two', '- [x] two');
    h.renderer.update(ticked, ticked, 'ctx');
    await h.drain();
    expect(h.rendered).toHaveLength(1);
    const after = [...h.root.children];
    expect(after.filter((el, i) => el === before[i])).toHaveLength(before.length - 1);
    expect(tasks(h.root)).toEqual([
      ['0', ' '],
      ['1', 'x'],
      ['2', ' ']
    ]);
    expect(h.slices[h.slices.length - 1].mode).toBe('insert');
  });

  it('renumbers tasks and moves source lines after an inserted block', async () => {
    const h = await rendered(base);
    const lastParagraph = h.root.lastElementChild;
    const edited = base.replace('First paragraph.', 'First paragraph.\n\n- [ ] inserted');
    h.renderer.update(edited, edited, 'ctx');
    await h.drain();
    expect(h.root.lastElementChild).toBe(lastParagraph);
    expect(lastParagraph?.getAttribute('data-source-line')).toBe('18');
    expect(tasks(h.root).map(([i]) => i)).toEqual(['0', '1', '2', '3']);
    expect(html(h.root)).toBe(html(renderWhole(edited)));
  });

  it('renumbers after a removed block', async () => {
    const h = await rendered(base);
    const edited = base.replace('- [ ] one\n- [ ] two\n\n', '');
    h.renderer.update(edited, edited, 'ctx');
    await h.drain();
    expect(tasks(h.root)).toEqual([['0', ' ']]);
    expect(html(h.root)).toBe(html(renderWhole(edited)));
  });

  it('gives heading ids again when a heading comes or goes before others', async () => {
    const h = await rendered(base);
    const edited = base.replace('# Title', '# Title\n\n## Middle');
    h.renderer.update(edited, edited, 'ctx');
    await h.drain();
    expect([...h.root.querySelectorAll('h2')].map((el) => el.id)).toEqual([
      'middle',
      'middle-1',
      'middle-2'
    ]);
  });

  it('typing at the end renders the last block only', async () => {
    const h = await rendered(base);
    h.rendered.length = 0;
    const edited = base + ' More.';
    h.renderer.update(edited, edited, 'ctx');
    await h.drain();
    expect(h.rendered.map((u) => u.raw)).toEqual(['Last paragraph. More.']);
    expect(h.slices[h.slices.length - 1].mode).toBe('append');
    expect(html(h.root)).toBe(html(renderWhole(edited)));
  });

  it('renders every block again where it stands when the context changes', async () => {
    const h = await rendered(base);
    const count = h.root.children.length;
    h.rendered.length = 0;
    h.renderer.update(base, base, 'other');
    expect(h.slices[h.slices.length - 1].mode).toBe('replace');
    // Never a gap: the old blocks stay until their new ones are in.
    expect(h.root.children.length).toBe(count);
    await h.drain();
    expect(h.root.children.length).toBe(count);
    expect(html(h.root)).toBe(html(renderWhole(base)));
  });

  it('does nothing for the same note and context', async () => {
    const h = await rendered(base);
    h.rendered.length = 0;
    h.renderer.update(base, base, 'ctx');
    expect(h.rendered).toHaveLength(0);
  });
});

describe('PreviewRenderer - refresh (a code language loaded)', () => {
  const source = '# Code\n\n```bash\nls\n```\n\ntext\n\n```python\nx = 1\n```\n\n- [ ] task';

  it('renders again only the blocks of that language, where they stand', async () => {
    const h = harness({ sliceMs: Infinity, firstSliceMs: Infinity });
    h.renderer.update(source, source, 'ctx');
    await h.drain();
    const before = [...h.root.children];
    h.rendered.length = 0;
    h.languages.add('bash');
    h.renderer.refresh();
    await h.drain();
    expect(h.rendered.map((u) => u.codeInfos)).toEqual([['bash']]);
    expect(h.root.querySelector('pre[data-lang="bash"]')).not.toBeNull();
    const after = [...h.root.children];
    expect(after).toHaveLength(before.length);
    expect(after.filter((el, i) => el !== before[i])).toHaveLength(1);
    expect(tasks(h.root)).toEqual([['0', ' ']]);
  });

  it('lets a render in progress carry on, with the language for the rest', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `para ${i}\n\n\`\`\`bash\nls ${i}\n\`\`\``).join(
      '\n\n'
    );
    const h = harness();
    h.renderer.update(many, many, 'ctx');
    await h.turn();
    h.languages.add('bash');
    h.renderer.refresh();
    await h.drain();
    const pres = [...h.root.querySelectorAll('pre')];
    expect(pres).toHaveLength(30);
    expect(pres.every((pre) => pre.getAttribute('data-lang') === 'bash')).toBe(true);
    expect(h.root.querySelectorAll('p')).toHaveLength(30);
  });

  it('notices a language loaded before an update', async () => {
    const h = harness({ sliceMs: Infinity, firstSliceMs: Infinity });
    h.renderer.update(source, source, 'ctx');
    await h.drain();
    h.languages.add('python');
    h.rendered.length = 0;
    h.renderer.update(source, source, 'ctx');
    await h.drain();
    expect(h.rendered.map((u) => u.codeInfos)).toEqual([['python']]);
  });
});
