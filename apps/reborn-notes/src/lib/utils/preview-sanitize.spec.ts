// @vitest-environment jsdom
/**
 * The Markdown preview's sanitizing step (preview-sanitize.ts). jsdom 29 does
 * NOT escape `<` / `>` in serialized attribute values - like the older engines
 * the S2 finding of security audit 015 is about - so the attribute cases below
 * fail on a pipeline that edits the sanitized string.
 */
import { describe, it, expect } from 'vitest';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';

import { applyBlockDirection, createMarkdownListRenderers } from './markdown-to-html';
import { applyBlockDirectionToTree, sanitizePreviewHtml } from './preview-sanitize';

function markdown(source: string): string {
  const md = new Marked({ gfm: true, breaks: true });
  const { renderer, reset } = createMarkdownListRenderers();
  md.use({ renderer });
  reset();
  return md.parse(source) as string;
}

/** Parses the preview's output the way `{@html}` will. */
function dom(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

describe('sanitizePreviewHtml - tables', () => {
  it('this engine leaves `<` unescaped in attribute values (the S2 precondition)', () => {
    const probe = document.createElement('div');
    probe.innerHTML = '<p title="&lt;table&gt;"></p>';
    expect(probe.innerHTML).toBe('<p title="<table>"></p>');
  });

  it('wraps a Markdown table in a scroll container, one top-level node', () => {
    const root = dom(sanitizePreviewHtml(markdown('| a | b |\n| - | - |\n| 1 | 2 |')));
    expect(root.children.length).toBe(1);
    const wrap = root.firstElementChild!;
    expect(wrap.matches('div.table-wrap')).toBe(true);
    expect(wrap.children.length).toBe(1);
    expect(wrap.firstElementChild!.tagName).toBe('TABLE');
    expect(root.querySelector('table')!.getAttribute('dir')).toBe('auto');
  });

  it('wraps tables written as HTML too, nested ones included', () => {
    const root = dom(
      sanitizePreviewHtml('<table class="x"><tr><td><table><tr><td>in</td></tr></table></td></tr></table>')
    );
    expect(root.querySelectorAll('div.table-wrap > table').length).toBe(2);
  });

  it('a link title holding <table> stays text inside the attribute', () => {
    const html = sanitizePreviewHtml(
      markdown(
        '[read](https://a.example "<table> <meta http-equiv=refresh content=0;url=https://b.example/>")'
      )
    );
    const root = dom(html);
    expect(root.querySelector('meta, .table-wrap, table')).toBeNull();
    const link = root.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('https://a.example');
    expect(link.getAttribute('title')).toContain('<table> <meta http-equiv=refresh');
    expect(link.textContent).toBe('read');
  });

  it('a raw HTML title holding </table> or <table> adds no elements', () => {
    const root = dom(
      sanitizePreviewHtml(
        '<p><span title="</table><img src=x>">a</span><span title="<table><img src=y>">b</span></p>'
      )
    );
    expect(root.querySelectorAll('img, table, .table-wrap').length).toBe(0);
    expect(root.querySelectorAll('span').length).toBe(2);
  });
});

describe('applyBlockDirectionToTree', () => {
  /** The `dir` of every element, in document order. */
  function dirs(html: string): string[] {
    return [...dom(html).querySelectorAll('*')].map(
      (el) => `${el.localName}:${el.getAttribute('dir') ?? ''}`
    );
  }

  function onTree(html: string): string {
    const fragment = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true })!;
    applyBlockDirectionToTree(fragment);
    const holder = document.createElement('div');
    holder.append(fragment);
    return holder.innerHTML;
  }

  it('gives the same directions as applyBlockDirection (PDF export)', () => {
    const samples = [
      markdown('# مرحبا\n\nParagraph\n\n- one\n  - two\n\n1. first\n\n> quote\n>\n> more\n\n| a | b |\n| - | - |\n| 1 | 2 |'),
      markdown('- one\n\n- two'),
      '<blockquote><p>a</p></blockquote><p>b</p>',
      '<p dir="rtl">x</p><div dir="ltr"><p>y</p></div><p>z</p>',
      '<p><img alt="a <p> b">x</p><p>y</p>',
      '<div class="code-block" dir="ltr"><pre><code>x</code></pre></div>',
      '<pre><code>x</code></pre><svg><path d="M0"/></svg><hr>'
    ];
    for (const html of samples) {
      const clean = DOMPurify.sanitize(html);
      expect(dirs(onTree(clean)), html).toEqual(dirs(applyBlockDirection(clean)));
    }
  });
});
