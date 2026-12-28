import { describe, expect, it } from 'vitest';
import { quoteOperatorValue, replaceCaretToken, tokenAtCaret } from './completion';
import { parseQuery } from './parser';

/** `tag:wo|rk` -> the input without the bar, and the bar's offset as the caret. */
function at(marked: string) {
  const caret = marked.indexOf('|');
  if (caret === -1) throw new Error('mark the caret with |');
  const input = marked.slice(0, caret) + marked.slice(caret + 1);
  return { input, token: tokenAtCaret(input, caret) };
}

describe('tokenAtCaret', () => {
  it('returns an empty token for an empty input', () => {
    expect(tokenAtCaret('', 0)).toEqual({
      start: 0,
      end: 0,
      negated: false,
      key: null,
      typed: '',
      quoted: false
    });
  });

  it('returns an empty token when the caret sits after a space', () => {
    const { token } = at('meeting |');
    expect(token).toMatchObject({ start: 8, end: 8, key: null, typed: '' });
  });

  it('returns an empty token between two words', () => {
    const { token } = at('meeting  | prep');
    expect(token).toMatchObject({ start: 9, end: 9, key: null, typed: '' });
  });

  it('finds the word the caret is behind', () => {
    const { token } = at('meeting ta|');
    expect(token).toMatchObject({ start: 8, end: 10, key: null, typed: 'ta', negated: false });
  });

  it('covers the whole token but reports only what is typed before the caret', () => {
    const { token } = at('cat tag:wo|rk dog');
    expect(token).toMatchObject({ start: 4, end: 12, key: 'tag', typed: 'wo' });
  });

  it('reports the key once the colon is typed, with an empty value', () => {
    const { token } = at('tag:|');
    expect(token).toMatchObject({ start: 0, end: 4, key: 'tag', typed: '' });
  });

  it('lowercases the key and keeps the case of the value', () => {
    const { token } = at('TAG:Wo|');
    expect(token).toMatchObject({ key: 'tag', typed: 'Wo' });
  });

  it('sees a negated operator and a negated word', () => {
    expect(at('-tag:wo|').token).toMatchObject({ negated: true, key: 'tag', typed: 'wo' });
    expect(at('-dra|').token).toMatchObject({ negated: true, key: null, typed: 'dra' });
    expect(at('-|').token).toMatchObject({ negated: true, key: null, typed: '' });
  });

  it('keeps a quoted value with spaces in one token', () => {
    const { input, token } = at('tag:"side pro|');
    expect(token).toMatchObject({
      start: 0,
      end: input.length,
      key: 'tag',
      typed: 'side pro',
      quoted: true
    });
  });

  it('extends an open quote to the end of the input', () => {
    const { input, token } = at('folder:"my pro|jects and more');
    expect(token).toMatchObject({ start: 0, end: input.length, key: 'folder', typed: 'my pro' });
  });

  it('marks a quoted phrase, where a colon is plain text', () => {
    expect(at('"tag:wo|').token).toMatchObject({ key: null, typed: 'tag:wo', quoted: true });
    expect(at('-"foo|').token).toMatchObject({ negated: true, key: null, typed: 'foo', quoted: true });
  });

  it('does not treat a quoted dash as a negation', () => {
    expect(at('"-foo|').token).toMatchObject({ negated: false, typed: '-foo', quoted: true });
  });

  it('only the first unquoted colon splits key from value', () => {
    expect(at('created:2026-01-01..2026-02|').token).toMatchObject({
      key: 'created',
      typed: '2026-01-01..2026-02'
    });
    expect(at('tag:a:b|').token).toMatchObject({ key: 'tag', typed: 'a:b' });
  });

  it('parentheses end a token', () => {
    expect(at('(tag:wo|').token).toMatchObject({ start: 1, end: 7, key: 'tag', typed: 'wo' });
    expect(at('(tag:work)|').token).toMatchObject({ start: 10, end: 10, typed: '' });
    expect(at('-(|').token).toMatchObject({ start: 2, end: 2, typed: '' });
  });

  it('clamps a caret outside the input', () => {
    expect(tokenAtCaret('tag:wo', 99)).toMatchObject({ start: 0, end: 6, key: 'tag', typed: 'wo' });
    expect(tokenAtCaret('tag:wo', -5)).toMatchObject({ start: 0, end: 6, key: null, typed: '' });
  });
});

describe('quoteOperatorValue', () => {
  it('leaves a simple name bare', () => {
    expect(quoteOperatorValue('work')).toBe('work');
    expect(quoteOperatorValue('Projects/Active')).toBe('Projects/Active');
    expect(quoteOperatorValue('c++')).toBe('c++');
    expect(quoteOperatorValue('a:b')).toBe('a:b');
  });

  it('quotes whitespace and parentheses', () => {
    expect(quoteOperatorValue('side projects')).toBe('"side projects"');
    expect(quoteOperatorValue('Q2 (draft)')).toBe('"Q2 (draft)"');
    expect(quoteOperatorValue('a(b')).toBe('"a(b"');
  });

  it('gives up on a name with a double quote, and on an empty one', () => {
    expect(quoteOperatorValue('5" disk')).toBeNull();
    expect(quoteOperatorValue('')).toBeNull();
  });

  it('writes values the parser reads back as one operator', () => {
    const names = ['work', 'side projects', 'Q2 (draft)', 'OR', 'AND', '-minus', 'a:b', 'żółć ąę'];
    for (const name of names) {
      const ast = parseQuery(`tag:${quoteOperatorValue(name)}`);
      expect(ast.root, name).toEqual({
        kind: 'leaf-filter',
        filter: { kind: 'tag', value: name.toLowerCase(), negated: false }
      });
    }
    expect(parseQuery(`-folder:${quoteOperatorValue('My Projects/Active (2026)')}`).root).toEqual({
      kind: 'leaf-filter',
      filter: { kind: 'folder', value: 'my projects/active (2026)', negated: true }
    });
  });
});

describe('replaceCaretToken', () => {
  it('finishes a token with one space and puts the caret behind it', () => {
    const { input, token } = at('tag:wo|');
    expect(replaceCaretToken(input, token, 'tag:work', { complete: true })).toEqual({
      value: 'tag:work ',
      caret: 9
    });
  });

  it('reuses the space that is already there', () => {
    const { input, token } = at('cat tag:wo|rk dog');
    expect(replaceCaretToken(input, token, 'tag:"side projects"', { complete: true })).toEqual({
      value: 'cat tag:"side projects" dog',
      caret: 24
    });
  });

  it('adds a space in front of a parenthesis', () => {
    const { input, token } = at('(tag:wo|)');
    expect(replaceCaretToken(input, token, 'tag:work', { complete: true })).toEqual({
      value: '(tag:work )',
      caret: 10
    });
  });

  it('leaves an unfinished token open, caret directly behind it', () => {
    const { input, token } = at('meeting ta|');
    expect(replaceCaretToken(input, token, 'tag:', { complete: false })).toEqual({
      value: 'meeting tag:',
      caret: 12
    });
  });

  it('inserts at the caret when there is no token under it', () => {
    const { input, token } = at('meeting |');
    expect(replaceCaretToken(input, token, 'is:starred', { complete: true })).toEqual({
      value: 'meeting is:starred ',
      caret: 19
    });
  });

  it('replaces an open quoted value up to the end of the input', () => {
    const { input, token } = at('cat tag:"side pro|');
    expect(replaceCaretToken(input, token, 'tag:"side projects"', { complete: true })).toEqual({
      value: 'cat tag:"side projects" ',
      caret: 24
    });
  });
});

describe('tokenAtCaret agrees with the parser', () => {
  // One token per input: what the scan reports at the end of the token has to
  // be what the parser makes of the whole of it.
  const cases: { input: string; key: string | null; value: string; negated: boolean }[] = [
    { input: 'tag:work', key: 'tag', value: 'work', negated: false },
    { input: '-tag:"in progress"', key: 'tag', value: 'in progress', negated: true },
    { input: 'folder:"a (b)/c"', key: 'folder', value: 'a (b)/c', negated: false },
    { input: '"tag:work"', key: null, value: 'tag:work', negated: false },
    { input: '-"angry mouse"', key: null, value: 'angry mouse', negated: true },
    { input: 'plain', key: null, value: 'plain', negated: false }
  ];

  for (const c of cases) {
    it(c.input, () => {
      const token = tokenAtCaret(c.input, c.input.length);
      expect(token).toMatchObject({ start: 0, end: c.input.length, key: c.key, negated: c.negated });
      expect(token.typed.toLowerCase()).toBe(c.value);

      const root = parseQuery(c.input).root;
      if (c.key === null) {
        expect(root).toEqual({ kind: 'leaf-text', value: c.value, negated: c.negated });
      } else {
        expect(root).toEqual({
          kind: 'leaf-filter',
          filter: { kind: c.key, value: c.value, negated: c.negated }
        });
      }
    });
  }
});
