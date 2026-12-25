// @vitest-environment jsdom
/**
 * The Markdown preview's sanitizing step (preview-sanitize.ts): the image gate
 * for the note's own HTML (security audit 015, S1) and the changes made on the
 * sanitized nodes (S2). S2 is about engines that do NOT escape `<` / `>` in
 * serialized attribute values (older WebKit, old Android WebView). jsdom was
 * one of them with parse5 8.0; from parse5 8.1.1 (entities 9) it follows the
 * current HTML standard and escapes both. `serializeLikeOlderEngines` puts the
 * old behaviour back for this file, so the attribute cases still fail on a
 * pipeline that edits the sanitized string.
 */
import { describe, it, expect } from 'vitest';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import type { ImageLoadMode } from '@reborn/storage';

import { applyBlockDirection, createMarkdownListRenderers } from './markdown-to-html';
import {
  applyBlockDirectionToTree,
  cssFetches,
  sanitizePreviewHtml,
  type PreviewSanitizeOptions
} from './preview-sanitize';

/**
 * Makes `innerHTML` / `outerHTML` in this file's jsdom write `<` and `>` in
 * attribute values as they are, like the engines S2 is about. The rest is the
 * engine's own output. Done tag by tag: the engine escapes `<` / `>` in text
 * and in attribute values, so every `<...>` run in its output is one tag and
 * an escape inside it can only come from an attribute value. (Comments and
 * raw-text elements such as `<script>` would break that; the sanitizer leaves
 * none.)
 */
function serializeLikeOlderEngines(): void {
  for (const property of ['innerHTML', 'outerHTML'] as const) {
    const native = Object.getOwnPropertyDescriptor(Element.prototype, property);
    if (!native?.get) throw new Error(`Element.prototype.${property} has no getter to wrap`);
    const nativeGet = native.get;
    Object.defineProperty(Element.prototype, property, {
      ...native,
      get(this: Element): string {
        const html = nativeGet.call(this) as string;
        return html.replace(/<[^<>]+>/g, (tag) => tag.replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      }
    });
  }
}

serializeLikeOlderEngines();

function preview(html: string, options: Partial<PreviewSanitizeOptions> = {}) {
  return sanitizePreviewHtml(html, {
    imageLoadMode: 'ask',
    sharedContent: false,
    translate: (key) => `t:${key}`,
    ...options
  });
}

const sanitizePreviewHtmlAsk = (html: string): string => preview(html).html;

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
  it('serializes `<` unescaped in attribute values, as older engines do (the S2 precondition)', () => {
    const probe = document.createElement('div');
    probe.innerHTML = '<p title="&lt;table&gt;">a &lt; b &amp;lt; c</p>';
    expect(probe.innerHTML).toBe('<p title="<table>">a &lt; b &amp;lt; c</p>');
    expect(probe.firstElementChild!.outerHTML).toBe('<p title="<table>">a &lt; b &amp;lt; c</p>');
  });

  it('wraps a Markdown table in a scroll container, one top-level node', () => {
    const root = dom(sanitizePreviewHtmlAsk(markdown('| a | b |\n| - | - |\n| 1 | 2 |')));
    expect(root.children.length).toBe(1);
    const wrap = root.firstElementChild!;
    expect(wrap.matches('div.table-wrap')).toBe(true);
    expect(wrap.children.length).toBe(1);
    expect(wrap.firstElementChild!.tagName).toBe('TABLE');
    expect(root.querySelector('table')!.getAttribute('dir')).toBe('auto');
  });

  it('wraps tables written as HTML too, nested ones included', () => {
    const root = dom(
      sanitizePreviewHtmlAsk('<table class="x"><tr><td><table><tr><td>in</td></tr></table></td></tr></table>')
    );
    expect(root.querySelectorAll('div.table-wrap > table').length).toBe(2);
  });

  it('a link title holding <table> stays text inside the attribute', () => {
    const html = sanitizePreviewHtmlAsk(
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
      sanitizePreviewHtmlAsk(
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

/**
 * Every place in the output that would make the browser fetch something on
 * render. Empty = the note's HTML cannot reach the network before a click.
 */
function fetchingSpots(root: HTMLElement): string[] {
  const spots: string[] = [];
  for (const el of root.querySelectorAll('*')) {
    const name = el.localName;
    for (const attr of el.getAttributeNames()) {
      const value = el.getAttribute(attr) ?? '';
      const fetches =
        (['src', 'srcset', 'poster', 'background'].includes(attr) &&
          !/^\s*(data|blob):/i.test(value)) ||
        ((attr === 'href' || attr === 'xlink:href') &&
          el.namespaceURI === 'http://www.w3.org/2000/svg' &&
          name !== 'a' &&
          !value.startsWith('#')) ||
        cssFetches(value);
      if (fetches) spots.push(`${name}[${attr}]`);
    }
    if (name === 'style') spots.push('style element');
  }
  return spots;
}

const RAW_HTML = [
  '<p>before</p>',
  '<img src="https://x.example/p.gif" alt="pixel" title="T">',
  '<picture><source srcset="https://x.example/a.png"><img src="https://x.example/b.png" srcset="https://x.example/c.png 2x"></picture>',
  '<img srcset="https://x.example/only.png 1x, https://x.example/only2.png 2x">',
  '<video poster="https://x.example/v.png" src="https://x.example/v.mp4"></video>',
  '<video poster="https://x.example/v2.png"><source src="https://x.example/v2.mp4"><track src="https://x.example/t.vtt"></video>',
  '<audio src="https://x.example/a.mp3"></audio>',
  '<svg><image href="https://x.example/s.png"></image><image xlink:href="https://x.example/s2.png"></image><rect fill="url(https://x.example/f.svg#p)"></rect><a href="https://x.example/link"><text>t</text></a></svg>',
  '<style>body{background:url(https://x.example/st.png)}</style>',
  '<div style="background:url(https://x.example/inline.png)">inline</div>',
  '<div style="background:\\75rl(https://x.example/escaped.png)">escaped</div>',
  '<div style="background-image:image-set(\'https://x.example/set.png\' 1x)">set</div>',
  '<table background="https://x.example/bg.png"><tr><td background="https://x.example/td.png">a</td></tr></table>',
  '<input type="image" src="https://x.example/in.png">',
  '<p>after</p>'
].join('\n');

describe('sanitizePreviewHtml - image gate for the note HTML (S1)', () => {
  it('this HTML does fetch without the gate (the S1 precondition)', () => {
    expect(fetchingSpots(dom(preview(RAW_HTML, { imageLoadMode: 'always' }).html))).not.toEqual([]);
  });

  for (const mode of ['ask', 'never'] as ImageLoadMode[]) {
    it(`in "${mode}" mode nothing in the output fetches on render`, () => {
      const root = dom(preview(RAW_HTML, { imageLoadMode: mode }).html);
      expect(fetchingSpots(root)).toEqual([]);
      expect(root.textContent).toContain('before');
      expect(root.textContent).toContain('after');
      expect(root.querySelector('svg a')?.getAttribute('href')).toBe('https://x.example/link');
    });
  }

  it('turns raw images, video and audio into the placeholder with a Load button in "ask" mode', () => {
    const { html, askPlaceholders } = preview(RAW_HTML, { imageLoadMode: 'ask' });
    const root = dom(html);
    const boxes = [...root.querySelectorAll<HTMLElement>('.image-placeholder')];
    expect(boxes.map((b) => [b.dataset.src, b.dataset.kind ?? 'img'])).toEqual([
      ['https://x.example/p.gif', 'img'],
      ['https://x.example/b.png', 'img'],
      ['https://x.example/only.png', 'img'],
      ['https://x.example/v.mp4', 'video'],
      ['https://x.example/v2.mp4', 'video'],
      ['https://x.example/a.mp3', 'audio']
    ]);
    expect(askPlaceholders).toBe(6);
    expect(boxes[0].dataset.alt).toBe('pixel');
    expect(boxes[0].dataset.title).toBe('T');
    expect(boxes[0].querySelector('.image-placeholder-url')!.textContent).toBe('https://x.example/p.gif');
    expect(boxes[0].querySelector('button.image-placeholder-load')!.textContent).toBe(
      't:editor.image_load'
    );
    expect(root.querySelectorAll('img, video, audio, source, track').length).toBe(0);
  });

  it('shows the placeholder without a Load button in "never" mode', () => {
    const { html, askPlaceholders } = preview('<img src="https://x.example/p.gif">', {
      imageLoadMode: 'never'
    });
    const root = dom(html);
    expect(root.querySelector('.image-placeholder')).not.toBeNull();
    expect(root.querySelector('.image-placeholder-load')).toBeNull();
    expect(askPlaceholders).toBe(0);
  });

  it('keeps a placeholder inside its paragraph (no split when parsed again)', () => {
    const root = dom(preview(markdown('Text <img src="https://x.example/p.gif"> more')).html);
    expect(root.children.length).toBe(1);
    expect(root.querySelector('p > .image-placeholder')).not.toBeNull();
  });

  it('leaves the HTML as written in "always" mode, except <style>', () => {
    const { html, askPlaceholders } = preview(RAW_HTML, { imageLoadMode: 'always' });
    const root = dom(html);
    expect(askPlaceholders).toBe(0);
    expect(root.querySelector('.image-placeholder')).toBeNull();
    expect(root.querySelector('img')!.getAttribute('src')).toBe('https://x.example/p.gif');
    expect(root.querySelector('video')!.getAttribute('poster')).toBe('https://x.example/v.png');
    expect(root.querySelector('div[style]')!.getAttribute('style')).toContain('url(');
    expect(root.querySelector('style')).toBeNull();
  });

  it('keeps images that are already in the page (data:)', () => {
    const src = 'data:image/png;base64,iVBORw0KGgo=';
    const root = dom(preview(`<img src="${src}" alt="inline">`).html);
    expect(root.querySelector('img')!.getAttribute('src')).toBe(src);
  });

  it('keeps references inside the page in SVG', () => {
    const root = dom(
      preview(
        '<svg><defs><linearGradient id="g"></linearGradient></defs><rect fill="url(#g)"></rect><use href="#g"></use></svg>'
      ).html
    );
    expect(root.querySelector('rect')!.getAttribute('fill')).toBe('url(#g)');
  });
});

describe('sanitizePreviewHtml - CSS from the note', () => {
  it('never renders <style>, in any mode and wherever it stands', () => {
    for (const mode of ['ask', 'never', 'always'] as ImageLoadMode[]) {
      for (const html of [
        '<p>a</p><style>p { color: red }</style>',
        '<style>p { color: red }</style><p>a</p>',
        '<svg><style>rect { fill: red }</style></svg>'
      ]) {
        expect(dom(preview(html, { imageLoadMode: mode }).html).querySelector('style')).toBeNull();
      }
    }
  });

  it('keeps a style attribute that fetches nothing in the owner\'s notes', () => {
    const root = dom(preview('<span style="color: red">red</span>').html);
    expect(root.querySelector('span')!.getAttribute('style')).toBe('color: red');
  });

  it('drops every style attribute from shared content', () => {
    for (const mode of ['ask', 'always'] as ImageLoadMode[]) {
      const root = dom(
        preview('<span style="color: red">red</span><svg style="fill: red"></svg>', {
          imageLoadMode: mode,
          sharedContent: true
        }).html
      );
      expect(root.querySelectorAll('[style]').length).toBe(0);
    }
  });
});

describe('cssFetches', () => {
  it('spots CSS that loads something', () => {
    for (const css of [
      'background: url(https://x.example/a.png)',
      'background: URL( "x.png" )',
      "cursor: url('c.cur'), auto",
      'background-image: image-set("a.png" 1x)',
      'background-image: -webkit-image-set(url(a.png) 1x)',
      'background: \\75rl(a.png)',
      '@import "x.css";',
      'mask: url(/m.svg#a)'
    ]) {
      expect(cssFetches(css), css).toBe(true);
    }
  });

  it('lets through CSS without one, and references inside the page', () => {
    for (const css of ['color: red', 'fill: url(#grad)', "fill: url('#grad')", 'font-weight: 700']) {
      expect(cssFetches(css), css).toBe(false);
    }
  });
});
