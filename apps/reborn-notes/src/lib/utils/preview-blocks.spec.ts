// @vitest-environment jsdom
/**
 * The units a note is rendered in (preview-blocks.ts): how a lexed note is
 * split, heading ids by unit, what an edit keeps, and the render request.
 */
import { describe, expect, it, vi } from 'vitest';
import { Marked } from 'marked';

import { markExtraBlankLines } from './blank-lines';
import {
  commonEnds,
  HeadingIds,
  mayHaveExternalImages,
  PREVIEW_RENDER_REQUEST_EVENT,
  requestPreviewRender,
  splitPreviewUnits,
  yieldToMain,
  type PreviewRenderRequest
} from './preview-blocks';
import { annotateTopLevelLines } from './source-line';

function lex(source: string) {
  const md = new Marked({ gfm: true, breaks: true });
  const tokens = md.lexer(source);
  annotateTopLevelLines(tokens);
  markExtraBlankLines(tokens);
  return tokens;
}

const units = (source: string) => splitPreviewUnits(lex(source));
const raws = (source: string) => units(source).map((u) => u.raw);

describe('splitPreviewUnits', () => {
  it('makes one unit per top-level block, the source kept whole', () => {
    const source = '# Title\n\nText\n\n- a\n- b\n\n```js\nx\n```\n';
    const list = units(source);
    expect(list.map((u) => u.raw).join('')).toBe(source);
    expect(list.filter((u) => !u.empty).map((u) => u.tokens[0].type)).toEqual([
      'heading',
      'paragraph',
      'list',
      'code'
    ]);
  });

  it('marks block breaks and link definitions as rendering nothing', () => {
    const list = units('Text [x]\n\n[x]: https://example.com\n\nMore');
    const empty = list.filter((u) => u.empty).map((u) => u.tokens[0].type);
    expect(empty).toContain('def');
    expect(empty).toContain('space');
  });

  it('keeps kept blank lines as a unit of their own that renders', () => {
    const list = units('A\n\n\n\nB');
    const spacer = list.find((u) => u.tokens[0].type === 'space');
    expect(spacer?.empty).toBe(false);
  });

  it('keeps an HTML block container open across the Markdown inside it', () => {
    const source = 'Before\n\n<details>\n<summary>More</summary>\n\n**Inside**\n\n</details>\n\nAfter';
    expect(raws(source)).toEqual([
      'Before',
      '\n\n',
      '<details>\n<summary>More</summary>\n\n**Inside**\n\n</details>',
      '\n\n',
      'After'
    ]);
  });

  it('counts nested containers and ignores tags in comments and attributes', () => {
    const source =
      '<div title="<section>">\n<div>\n\ninner\n\n</div>\n<!-- </div> -->\n\nstill inside\n\n</div>\n\nout';
    const list = raws(source);
    expect(list[list.length - 1]).toBe('out');
    expect(list[0]).toContain('still inside');
    expect(list[0].endsWith('</div>')).toBe(true);
  });

  it('does not merge for elements that hold no blocks or close themselves', () => {
    expect(raws('<b>bold\n\nnext').length).toBeGreaterThan(1);
    expect(raws('<p>para\n\nnext').length).toBeGreaterThan(1);
    expect(raws('<div/>\n\nnext').length).toBeGreaterThan(1);
  });

  it('ends a container left open at the end of the note with the note', () => {
    const list = units('<details>\n\nopen to the end\n\n- item');
    expect(list).toHaveLength(1);
    expect(list[0].raw).toContain('- item');
  });

  it('gives each unit its source lines', () => {
    const list = units('# A\n\npara\nline 2\n\n```\nx\ny\n```');
    const blocks = list.filter((u) => !u.empty);
    expect(blocks.map((u) => [u.startLine, u.endLine])).toEqual([
      [1, 1],
      [3, 4],
      [6, 9]
    ]);
  });

  it('lists the code languages of a unit, nested ones too', () => {
    const list = units('```bash\nls\n```\n\n- item\n\n  ```python\n  x\n  ```\n\n```\nplain\n```');
    expect(list.filter((u) => !u.empty).map((u) => u.codeInfos)).toEqual([['bash'], ['python'], []]);
  });
});

describe('HeadingIds', () => {
  const heading = (text: string) => {
    const el = document.createElement('h2');
    el.textContent = text;
    return el;
  };

  it('takes the outline slugs of the headings in the unit lines', () => {
    const ids = new HeadingIds('# Intro\n\ntext\n\n## Intro\n\n## Other');
    expect(ids.forUnit([heading('Intro')], 1, 1)).toEqual(['intro']);
    expect(ids.forUnit([heading('Intro')], 5, 5)).toEqual(['intro-1']);
    expect(ids.forUnit([heading('Other')], 7, 7)).toEqual(['other']);
    expect(ids.lineOf('intro-1')).toBe(5);
    expect(ids.lineOf('missing')).toBeUndefined();
  });

  it('slugifies headings the outline does not know, past the ids taken', () => {
    // An underlined heading: marked renders it, the outline skips it.
    const ids = new HeadingIds('# Setup\n\nSetup\n-----\n\ntext');
    expect(ids.forUnit([heading('Setup')], 3, 4)).toEqual(['setup-1']);
    expect(ids.forUnit([heading('Setup')], 3, 4)).toEqual(['setup-2']);
    ids.restart();
    expect(ids.forUnit([heading('Setup')], 3, 4)).toEqual(['setup-1']);
  });

  it('falls back to "section" for a heading without letters', () => {
    const ids = new HeadingIds('');
    expect(ids.forUnit([heading('!!!')], 1, 1)).toEqual(['section']);
    expect(ids.forUnit([heading('???')], 2, 2)).toEqual(['section-1']);
  });

  it('keeps the outline slugs of a heading inside an HTML container unit', () => {
    const source = '<details>\n\n## Hidden part\n\ntext\n\n</details>';
    const ids = new HeadingIds(source);
    expect(ids.forUnit([heading('Hidden part')], 1, 7)).toEqual(['hidden-part']);
  });
});

describe('commonEnds', () => {
  const ends = (a: (string | null)[], b: string[]) =>
    commonEnds(a.length, b.length, (o, n) => a[o] !== null && a[o] === b[n]);

  it('finds the unchanged start and end', () => {
    expect(ends(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd'])).toEqual({ prefix: 1, suffix: 2 });
    expect(ends(['a', 'b'], ['a', 'b', 'c'])).toEqual({ prefix: 2, suffix: 0 });
    expect(ends(['a', 'b', 'c'], ['a', 'c'])).toEqual({ prefix: 1, suffix: 1 });
  });

  it('never counts a unit twice', () => {
    expect(ends(['a', 'a'], ['a', 'a', 'a'])).toEqual({ prefix: 2, suffix: 0 });
  });

  it('keeps nothing of units not in the page yet', () => {
    expect(ends(['a', null, null], ['a', 'b', 'c'])).toEqual({ prefix: 1, suffix: 0 });
  });
});

describe('mayHaveExternalImages', () => {
  it('finds Markdown and HTML images, not inline data or code', () => {
    expect(mayHaveExternalImages(lex('text ![x](https://example.com/a.png)'))).toBe(true);
    expect(mayHaveExternalImages(lex('- item <img src="https://example.com/a.png">'))).toBe(true);
    expect(mayHaveExternalImages(lex('<video src="x.mp4"></video>'))).toBe(true);
    expect(mayHaveExternalImages(lex('![x](data:image/png;base64,AAAA)'))).toBe(false);
    expect(mayHaveExternalImages(lex('`![x](https://example.com/a.png)`'))).toBe(false);
    expect(mayHaveExternalImages(lex('| a |\n| - |\n| ![x](https://e.com/a.png) |'))).toBe(true);
  });
});

describe('requestPreviewRender', () => {
  it('bubbles to the preview with the slug', () => {
    const preview = document.createElement('div');
    const body = document.createElement('div');
    preview.appendChild(body);
    const seen: PreviewRenderRequest[] = [];
    preview.addEventListener(PREVIEW_RENDER_REQUEST_EVENT, (e) =>
      seen.push((e as CustomEvent<PreviewRenderRequest>).detail)
    );
    requestPreviewRender(body, 'intro');
    requestPreviewRender(preview);
    requestPreviewRender(null);
    expect(seen).toEqual([{ slug: 'intro' }, { slug: undefined }]);
  });
});

describe('yieldToMain', () => {
  it('uses scheduler.yield where there is one, and waits for a frame now and then', async () => {
    const yieldFn = vi.fn(() => Promise.resolve());
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('scheduler', { yield: yieldFn });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    let clock = 1000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      await yieldToMain();
      clock += 10;
      await yieldToMain();
      expect(yieldFn).toHaveBeenCalledTimes(2);
      expect(frames).toHaveLength(0);

      // 24 ms of work since the last frame: the next turn waits for one.
      clock += 14;
      const waiting = yieldToMain();
      expect(frames).toHaveLength(1);
      frames[0](clock);
      await waiting;
      expect(yieldFn).toHaveBeenCalledTimes(2);

      // Asked to paint: waits for a frame however little was done.
      clock += 1;
      await yieldToMain();
      const painting = yieldToMain(true);
      expect(frames).toHaveLength(2);
      frames[1](clock);
      await painting;
      expect(yieldFn).toHaveBeenCalledTimes(3);
    } finally {
      now.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('does not wait for a frame that never comes (hidden tab)', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    let clock = 5000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      await yieldToMain();
      clock += 100;
      await expect(yieldToMain()).resolves.toBeUndefined();
    } finally {
      now.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('resolves without scheduler.yield', async () => {
    await expect(yieldToMain()).resolves.toBeUndefined();
  });
});
