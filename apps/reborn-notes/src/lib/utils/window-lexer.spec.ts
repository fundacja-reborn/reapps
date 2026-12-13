import { afterEach, describe, expect, it, vi } from 'vitest';
import { Marked } from 'marked';
import {
  failedMatchCostsLength,
  lexInWindows,
  lexNote,
  LEX_WHOLE_MAX_CHARS,
  LEX_WINDOW_CHARS,
  resetFailedMatchProbe
} from './window-lexer';

// The preview's marked (MarkdownPreview.svelte): the lexer does not depend on
// the renderer the component adds.
const md = new Marked({ gfm: true, breaks: true });

/** Tokens and link definitions as text: what `md.parser` goes by. */
function snapshot(tokens: ReturnType<typeof md.lexer>): string {
  return JSON.stringify({ tokens, links: tokens.links });
}

function expectSameAsMarked(source: string, windowChars: number): void {
  const expected = snapshot(md.lexer(source));
  // The windows did the work: no fallback to marked's lexer on the whole note.
  const whole = vi.spyOn(md, 'lexer');
  const windowed = snapshot(lexInWindows(md, source, windowChars));
  expect(whole).not.toHaveBeenCalled();
  whole.mockRestore();
  expect(windowed).toBe(expected);
}

/** Deterministic pseudo-random numbers (the failing seed is in the test name). */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const WORDS = [
  'note', 'text', 'a', 'of', 'step', 'open', 'page', 'x', 'long-word-with-dashes', 'check',
  '`code`', '**bold**', '_em_', '[link](https://example.org/a?b=c)', '[ref][one]', '[two]',
  '<span>inline</span>', 'a|b', '#tag', '1.', '-', '>', '![img](pic.png)', 'https://example.org'
];

function words(rnd: () => number, min: number, max: number): string {
  const n = min + Math.floor(rnd() * (max - min + 1));
  let out = '';
  for (let i = 0; i < n; i++) out += (i ? ' ' : '') + WORDS[Math.floor(rnd() * WORDS.length)];
  return out;
}

/** One block of Markdown, with the blank lines (or not) that follow it. */
const BLOCKS: ((rnd: () => number) => string)[] = [
  (r) => `${'#'.repeat(1 + Math.floor(r() * 4))} ${words(r, 1, 5)}\n`,
  (r) => `${words(r, 3, 30)}\n`,
  (r) => `${words(r, 3, 12)}\n${words(r, 2, 12)}\n${words(r, 1, 8)}\n`,
  (r) => `${words(r, 2, 6)}\n${r() < 0.5 ? '===' : '---'}\n`,
  (r) => `- ${words(r, 1, 6)}\n- ${words(r, 1, 6)}\n  - ${words(r, 1, 4)}\n- ${words(r, 1, 4)}\n`,
  (r) => `- ${words(r, 1, 6)}\n\n- ${words(r, 1, 6)}\n\n  ${words(r, 2, 8)}\n\n- ${words(r, 1, 4)}\n`,
  (r) => `1. ${words(r, 1, 6)}\n2. ${words(r, 1, 6)}\n\n   ${words(r, 1, 6)}\n3. ${words(r, 1, 3)}\n`,
  (r) => `- [ ] ${words(r, 1, 5)}\n- [x] ${words(r, 1, 5)}\n  continued ${words(r, 1, 3)}\n`,
  (r) => `* ${words(r, 1, 4)}\n\n  \`\`\`\n  code in an item\n\n  after a blank line\n  \`\`\`\n* ${words(r, 1, 3)}\n`,
  (r) => `> ${words(r, 2, 8)}\n> ${words(r, 1, 6)}\nlazy ${words(r, 1, 4)}\n`,
  (r) => `> - ${words(r, 1, 4)}\n> - ${words(r, 1, 4)}\n>\n> ${words(r, 1, 6)}\n`,
  (r) => `\`\`\`js\nconst a = 1;\n\n// ${words(r, 1, 4)}\n\n\nreturn a;\n\`\`\`\n`,
  () => `~~~\n# not a heading\n\n- not a list\n~~~\n`,
  (r) => `    indented ${words(r, 1, 3)}\n\n    more code\n`,
  (r) => `| a | b |\n|---|:-:|\n| ${words(r, 1, 3)} | ${words(r, 1, 3)} |\n| 1 | 2 |\n`,
  (r) => `<div class="x">\n${words(r, 1, 6)}\n</div>\n`,
  (r) => `<!-- ${words(r, 1, 5)}\n\nstill the comment\n-->\n`,
  () => `<!-- toc -->\n- [One](#one)\n- [Two](#two)\n<!-- /toc -->\n`,
  (r) => `<pre>\nraw ${words(r, 1, 3)}\n\nafter a blank line\n</pre>\n`,
  (r) => `[one]: https://example.org/one "${words(r, 1, 3).replace(/"/g, '')}"\n`,
  () => `[two]: <https://example.org/two>\n  'title on\n  two lines'\n`,
  () => `[three]: /three\n'a title\n# with a heading-like line\nand more'\n`,
  () => `---\n`,
  () => `***\n`,
  (r) => `${words(r, 1, 4)}  \n${words(r, 1, 4)}\\\n${words(r, 1, 4)}\n`,
  (r) => `Term ${words(r, 1, 3)}\n: not a definition list\n`,
  (r) => `${'x'.repeat(20 + Math.floor(r() * 400))}\n`
];

function generate(seed: number, blocks: number): string {
  const rnd = prng(seed);
  let out = '';
  for (let i = 0; i < blocks; i++) {
    out += BLOCKS[Math.floor(rnd() * BLOCKS.length)](rnd);
    // Mostly one blank line between blocks; sometimes none (the next block
    // interrupts or joins this one), sometimes several, sometimes spaces in it.
    const gap = rnd();
    if (gap < 0.12) out += '';
    else if (gap < 0.75) out += '\n';
    else if (gap < 0.88) out += '\n\n\n';
    else out += '  \n\t\n';
  }
  return out;
}

describe('lexInWindows', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the default window below the length the windows start at', () => {
    expect(LEX_WINDOW_CHARS).toBeLessThan(LEX_WHOLE_MAX_CHARS);
  });

  describe('gives the tokens of marked', () => {
    for (const windowChars of [40, 96, 300, 1500]) {
      for (let seed = 1; seed <= 40; seed++) {
        it(`generated note ${seed}, windows of ${windowChars}`, () => {
          expectSameAsMarked(generate(seed * 7919 + windowChars, 60), windowChars);
        });
      }
    }

    it('with Windows and old Mac line ends', () => {
      const source = generate(11, 40).replace(/\n/g, '\r\n') + generate(12, 20).replace(/\n/g, '\r');
      expectSameAsMarked(source, 120);
    });

    it('without a newline at the end', () => {
      expectSameAsMarked(generate(13, 40).trimEnd(), 120);
    });
  });

  describe('at a window end that cuts a block', () => {
    // Every case is lexed with every window size in a range, so the end of a
    // window passes through every character of the block in question.
    function everyWindow(source: string, from = 8, to = 160): void {
      for (let windowChars = from; windowChars <= to; windowChars++) {
        expectSameAsMarked(source, windowChars);
      }
    }

    it('a link definition whose title goes on over block-like lines', () => {
      everyWindow(
        "Intro [x][three] here.\n\n[three]: /three\n'a title\n# with a heading-like line\n- and a list-like line\nand more'\n\nAfter.\n\nEnd [x][three].\n"
      );
    });

    it('a definition used before and after it, far away', () => {
      const filler = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} with [a ref][far].`).join('\n\n');
      everyWindow(`${filler}\n\n[far]: https://example.org/far "Far"\n\n${filler}\n`, 20, 200);
    });

    it('a second definition of a label (the first one wins)', () => {
      everyWindow('[a]: /first\n\nText [x][a].\n\n[a]: /second\n\nMore [y][a].\n\n[b]: /b\n\n[z][b]\n');
    });

    it('a dropped second definition between blank lines (marked joins the newline after it to the space before)', () => {
      everyWindow('[a]: /first\n\nText.\n\n\n\n[a]: /second\n\nMore [y][a].\n\nText\n\n[a]: /third\n[a]: /fourth\n\n\nEnd.\n\nLast.\n');
    });

    it('a code fence with blank lines, closed and not closed', () => {
      everyWindow('Before.\n\n```\none\n\n\ntwo\n\nthree\n```\n\nBetween.\n\n```\nnever\n\nclosed\n\n# heading\n');
    });

    it('a loose list whose items go on after blank lines', () => {
      everyWindow(
        '- one\n\n  still one\n\n- two\n\n      code in two\n\n- three\n\n1. other list\n\n   goes on\n\nParagraph.\n\n- again\n'
      );
    });

    it('a list followed by a line that is not part of it', () => {
      everyWindow('- a\n- b\n\n**bold** not a bullet\n\n- c\n\n---\n\n* d\n\n*emphasis* text\n');
    });

    it('a table, a setext heading and a paragraph before a rule', () => {
      everyWindow('| h1 | h2 |\n|----|----|\n| a | b |\n\nTitle\n=====\n\nText\ntext\n---\n\nText\n\n---\n\nEnd\n');
    });

    it('HTML blocks: a comment and a <pre> across blank lines, a <div> that ends at one', () => {
      everyWindow(
        'A\n\n<!-- one\n\ntwo -->\n\nB\n\n<pre>\nx\n\ny\n</pre>\n\nC\n\n<div>\ninside\n\noutside\n\n<!-- never closed\n\nD\n'
      );
    });

    it('a block quote with a lazy line and a nested list', () => {
      everyWindow('> quote\nlazy\n\n> - a\n> - b\n>\n> text\n\nafter\n\n> one\n\n> two\n');
    });

    it('indented code across blank lines, after a paragraph and after a list', () => {
      everyWindow('Text\n\n    code\n\n    more\n\nText\n    not code\n\n- item\n\n      code in item\n\n    top-level?\n');
    });

    it('blank lines with spaces and tabs, and many of them', () => {
      everyWindow('A\n \n\t\nB\n\n\n\n\nC\n  \n  \nD\n\n# H\n\n\n\nE\n');
    });

    it('one block longer than several windows', () => {
      const long = `${'word '.repeat(400)}\n\n- ${'item '.repeat(300)}\n\nEnd.\n`;
      for (const windowChars of [16, 64, 256, 1024]) expectSameAsMarked(long, windowChars);
    });
  });

  it('never shows the block lexer more than a few windows of a note made of short blocks', () => {
    const source = generate(4242, 600);
    const windowChars = 512;
    let longest = 0;
    const exec = RegExp.prototype.exec;
    vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, text: string) {
      // The anchored rules are the ones that pay for the length of the text.
      if (this.source.startsWith('^') && text.length > longest) longest = text.length;
      return exec.call(this, text);
    });
    const tokens = lexInWindows(md, source, windowChars);
    vi.restoreAllMocks();
    expect(source.length).toBeGreaterThan(windowChars * 20);
    // The longest generated block is under one window; a window grows by
    // doubling only when it holds no safe cut.
    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(windowChars * 4);
    expect(snapshot(tokens)).toBe(snapshot(md.lexer(source)));
  });

  it('does not go by the tokens\' raw text (a tokenizer may rewrite it)', () => {
    const odd = new Marked({ gfm: true, breaks: true });
    odd.use({
      tokenizer: {
        hr(src: string) {
          const match = /^(?:---|\*\*\*)\n+/.exec(src);
          return match ? { type: 'hr', raw: match[0].replace(/[-*]/g, '_') } : undefined;
        }
      }
    });
    const source = `${generate(5, 80)}\n\n---\n\n${generate(6, 80)}`;
    const expected = snapshot(odd.lexer(source));
    const whole = vi.spyOn(odd, 'lexer');
    expect(snapshot(lexInWindows(odd, source, 200))).toBe(expected);
    expect(whole).not.toHaveBeenCalled();
  });

  it('leaves a tokenizer shared by the lexers of a Marked as it was', () => {
    const shared = new Marked({ gfm: true, breaks: true });
    shared.use({ tokenizer: {} });
    const before = shared.defaults.tokenizer?.space;
    lexInWindows(shared, generate(7, 80), 200);
    expect(shared.defaults.tokenizer?.space).toBe(before);
  });
});

describe('lexNote', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetFailedMatchProbe();
  });

  /** A clock on which every look takes `stepMs`: the probe's tries cost that much. */
  function clock(stepMs: number): () => number {
    let t = 0;
    return () => (t += stepMs);
  }

  it('measures a failed match once', () => {
    expect(failedMatchCostsLength(clock(1))).toBe(true);
    // Already measured: the clock is not read again.
    expect(failedMatchCostsLength(clock(0))).toBe(true);
    resetFailedMatchProbe();
    expect(failedMatchCostsLength(clock(0.001))).toBe(false);
  });

  it('does not take one slow tick of a coarse clock for a slow engine', () => {
    // WebKit's clock moves in whole milliseconds: 50 tries inside one tick.
    let reads = 0;
    expect(failedMatchCostsLength(() => (reads++ < 30 ? 0 : 1))).toBe(false);
  });

  it('uses marked\'s own lexer where failed matches are cheap, whatever the length', () => {
    failedMatchCostsLength(clock(0.001));
    const source = generate(21, 700);
    expect(source.length).toBeGreaterThan(LEX_WHOLE_MAX_CHARS);
    const whole = vi.spyOn(md, 'lexer');
    lexNote(md, source);
    expect(whole).toHaveBeenCalledTimes(1);
    expect(whole).toHaveBeenCalledWith(source);
  });

  it('uses the windows for a long note where failed matches cost the length', () => {
    failedMatchCostsLength(clock(1));
    const source = generate(22, 700);
    const expected = snapshot(md.lexer(source));
    const whole = vi.spyOn(md, 'lexer');
    expect(snapshot(lexNote(md, source))).toBe(expected);
    expect(whole).not.toHaveBeenCalled();
  });

  it('hands a short note to marked whole there too', () => {
    failedMatchCostsLength(clock(1));
    const source = '# Title\n\nText\n';
    const whole = vi.spyOn(md, 'lexer');
    lexNote(md, source);
    expect(whole).toHaveBeenCalledWith(source);
  });
});
