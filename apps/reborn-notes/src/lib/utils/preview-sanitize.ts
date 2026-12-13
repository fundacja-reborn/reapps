/**
 * Sanitizing the HTML of the Markdown preview (`MarkdownPreview.svelte`: the
 * owner's preview, version history and the shared note view).
 *
 * marked's output - with the note's own raw HTML in it - goes through a
 * DOMPurify instance of its own and comes back as nodes in DOMPurify's inert
 * scratch document (nothing there loads or runs). Everything the preview adds
 * after sanitizing is done on those nodes:
 *  - the image gate: unless images load always, nothing in the note's own HTML
 *    fetches from the network before the reader asks for it (see
 *    `gateExternalResources`),
 *  - the horizontal-scroll wrapper around each table,
 *  - per-block text direction (`dir="auto"`),
 * The preview inserts the resulting nodes as they are
 * ({@link sanitizePreviewFragment}): no serializing and parsing again, so
 * nothing changes on the way into the page. {@link sanitizePreviewHtml}
 * serializes them once, for callers that need a string.
 *
 * CSS from a note: `<style>` never renders - it would apply to the whole app
 * while the note is shown, not just to the preview (decision 2026-12-07,
 * security audit 015, S1). The `style` attribute stays in the owner's own
 * notes (coloured text) and is dropped from someone else's (`sharedContent`).
 *
 * Never rewrite sanitized HTML as text (`.replace` on the string). Engines
 * that do not escape `<` / `>` in serialized attribute values (older WebKit,
 * old Android WebView) leave markup-looking text inside an attribute such as a
 * link title, and a text edit that matches it there can close the attribute
 * and turn the rest of the value into real elements (security audit 015, S2).
 */
import DOMPurify, { type DOMPurify as Purifier } from 'dompurify';
import type { ImageLoadMode } from '@reborn/storage';
import { AUTO_DIR_BLOCKS, IMAGE_ICON_SVG } from './markdown-to-html';

// `note:UUID` with an optional `#heading-slug` anchor. Group 1 = UUID,
// group 2 = anchor (without the `#`), undefined when there is none.
export const NOTE_LINK_RE =
  /^note:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:#(.+))?$/i;

/** DOMPurify's default URI allowlist plus the app's own `note:` scheme. */
export const PREVIEW_ALLOWED_URI =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|note):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i; // eslint-disable-line no-useless-escape

/**
 * The preview's own DOMPurify instances, created on first use: one for the
 * owner's notes, one for someone else's (`sharedContent`, `style` dropped).
 * Their hooks stay on them - the shared default instance (PDF export, the TOC
 * widget) is left without them. The configuration is set once per instance
 * (`setConfig`): a long note is sanitized block by block, and DOMPurify would
 * otherwise parse the same configuration again for every block.
 */
const purifiers = new Map<boolean, Purifier>();

function getPurifier(sharedContent: boolean): Purifier {
  const existing = purifiers.get(sharedContent);
  if (existing) return existing;
  const instance = DOMPurify(window);
  instance.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A' && NOTE_LINK_RE.test(node.getAttribute('href') || '')) {
      node.setAttribute('data-note-link', 'true');
    }
  });
  instance.setConfig({
    USE_PROFILES: { html: true, svg: true },
    ALLOWED_URI_REGEXP: PREVIEW_ALLOWED_URI,
    FORBID_TAGS: ['style'],
    FORBID_ATTR: sharedContent ? ['style'] : [],
    RETURN_DOM_FRAGMENT: true
  });
  purifiers.set(sharedContent, instance);
  return instance;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * CSS that can make the browser fetch something: `url(...)` other than a
 * reference into the page (`url(#id)`), the image functions that take a plain
 * string, `@import`, and any backslash - a CSS escape can spell `url` so that
 * a plain search would miss it. Erring on the side of "fetches" costs at most
 * a dropped style.
 */
const CSS_FETCH =
  /url\s*\(\s*(?!['"]?\s*#)|(?:image-set|image|cross-fade|element|src)\s*\(|@import|\\/i;

export function cssFetches(css: string): boolean {
  return CSS_FETCH.test(css);
}

/** `data:` and `blob:` sources are already in the page: nothing to fetch. */
function isInlineSource(url: string): boolean {
  return /^\s*(?:data|blob):/i.test(url);
}

/** The first URL of a `srcset`, or '' when it has none the allowlist passes. */
function firstSrcsetUrl(srcset: string | null): string {
  const first = (srcset ?? '').trim().split(/\s+/)[0]?.replace(/,$/, '') ?? '';
  return first && PREVIEW_ALLOWED_URI.test(first) ? first : '';
}

type PlaceholderKind = 'img' | 'video' | 'audio';

/**
 * The click-to-load placeholder the Markdown image renderer shows
 * (`createMarkdownImageRenderer`), built on nodes. A `span` - it often sits
 * inside a paragraph, where a `div` would split the paragraph when the
 * browser parses the HTML again; the classes give it the same look.
 */
function buildPlaceholder(
  doc: Document,
  url: string,
  details: { alt: string; title: string; kind: PlaceholderKind },
  loadLabel: string | null
): HTMLElement {
  const box = doc.createElement('span');
  box.className = 'image-placeholder';
  box.setAttribute('data-src', url);
  if (details.alt) box.setAttribute('data-alt', details.alt);
  if (details.title) box.setAttribute('data-title', details.title);
  if (details.kind !== 'img') box.setAttribute('data-kind', details.kind);
  const icon = doc.createElement('span');
  icon.className = 'image-placeholder-icon';
  icon.innerHTML = IMAGE_ICON_SVG; // trusted constant
  const label = doc.createElement('span');
  label.className = 'image-placeholder-url';
  label.textContent = url;
  box.append(icon, label);
  if (loadLabel !== null) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'image-placeholder-load';
    button.textContent = loadLabel;
    box.append(button);
  }
  return box;
}

/**
 * The image gate for the note's own HTML (security audit 015, S1). The
 * Markdown image syntax is gated by the image renderer; this covers what
 * marked passes through as raw HTML. In `ask` and `never` mode:
 *  - `<img>` (`src` or `srcset`), `<video>` and `<audio>` become the
 *    placeholder - with the Load button in `ask` mode;
 *  - `<source>` and `<track>` go (the placeholder loads one URL);
 *  - the `src` of `<input type="image">` and every `background` attribute go;
 *  - SVG references outside the page (`<image href>`, `<use href>`) and SVG
 *    attributes with fetching CSS go (links in `<svg><a>` stay);
 *  - a `style` attribute with fetching CSS goes.
 * `data:` and `blob:` sources stay: they are already in the page.
 * Returns how many placeholders with a Load button it added.
 */
function gateExternalResources(
  root: DocumentFragment,
  mode: ImageLoadMode,
  translate: (key: string) => string
): number {
  if (mode === 'always') return 0;
  const doc = root.ownerDocument;
  const loadLabel = mode === 'ask' ? translate('editor.image_load') : null;
  let withLoad = 0;
  const gate = (el: Element, url: string, kind: PlaceholderKind) => {
    const details = {
      alt: el.getAttribute('alt') ?? '',
      title: el.getAttribute('title') ?? '',
      kind
    };
    el.replaceWith(buildPlaceholder(doc, url, details, loadLabel));
    if (loadLabel !== null) withLoad++;
  };

  // Document order: a <video> comes before its <source> children, so it reads
  // them before they go. Elements already replaced are simply detached.
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const style = el.getAttribute('style');
    if (style !== null && cssFetches(style)) el.removeAttribute('style');
    el.removeAttribute('background');

    if (el.namespaceURI === SVG_NS) {
      for (const name of el.getAttributeNames()) {
        const value = el.getAttribute(name) ?? '';
        const outsideRef =
          (name === 'href' || name === 'xlink:href') &&
          el.localName !== 'a' &&
          !value.trim().startsWith('#');
        if (outsideRef || cssFetches(value)) el.removeAttribute(name);
      }
      continue;
    }

    switch (el.localName) {
      case 'img': {
        const src = el.getAttribute('src') ?? '';
        const url = src && !isInlineSource(src) ? src : firstSrcsetUrl(el.getAttribute('srcset'));
        if (url) gate(el, url, 'img');
        else el.removeAttribute('srcset');
        break;
      }
      case 'video':
      case 'audio': {
        const src =
          el.getAttribute('src') || el.querySelector('source[src]')?.getAttribute('src') || '';
        if (src && !isInlineSource(src)) {
          gate(el, src, el.localName === 'video' ? 'video' : 'audio');
        } else {
          el.removeAttribute('poster');
        }
        break;
      }
      case 'source':
      case 'track':
        el.remove();
        break;
      case 'input':
        el.removeAttribute('src');
        break;
    }
  }
  return withLoad;
}

/**
 * Wraps each table in a horizontally scrollable `.table-wrap`, so a wide table
 * (long unbreakable identifiers like `MAX_ENCRYPTED_FOO_BYTES`) gets its own
 * scrollbar next to it instead of scrolling the whole preview, with the
 * scrollbar at the bottom of the note. Mirrors the `<pre>` overflow pattern.
 */
function wrapTables(root: DocumentFragment): void {
  for (const table of Array.from(root.querySelectorAll('table'))) {
    const wrap = table.ownerDocument.createElement('div');
    wrap.className = 'table-wrap';
    table.before(wrap);
    wrap.append(table);
  }
}

/**
 * `dir="auto"` on the OUTERMOST block elements (paragraphs, headings, lists,
 * quotes, tables); blocks nested in them inherit. Same rule as
 * `applyBlockDirection` in markdown-to-html.ts (see there why outermost
 * only), done on nodes. An explicit `dir` in the note's own HTML is kept and
 * its subtree left alone; code blocks carry `dir="ltr"` from the code renderer.
 */
export function applyBlockDirectionToTree(root: ParentNode): void {
  const stack: Array<{ el: Element; directed: boolean }> = [];
  for (const el of Array.from(root.children)) stack.push({ el, directed: false });
  while (stack.length > 0) {
    const { el, directed } = stack.pop()!;
    let childrenDirected = directed || el.hasAttribute('dir');
    if (!childrenDirected && AUTO_DIR_BLOCKS.has(el.localName)) {
      el.setAttribute('dir', 'auto');
      childrenDirected = true;
    }
    for (const child of Array.from(el.children)) {
      stack.push({ el: child, directed: childrenDirected });
    }
  }
}

export interface PreviewSanitizeOptions {
  /** The image setting. Anything but `always` gates the note's own HTML too. */
  imageLoadMode: ImageLoadMode;
  /**
   * The content is someone else's (a shared note): `style` attributes are
   * dropped as well. The owner's own notes keep them.
   */
  sharedContent: boolean;
  /** Resolves i18n keys (the placeholder's Load button). */
  translate: (key: string) => string;
}

export interface PreviewHtml {
  /** The sanitized HTML, serialized. */
  html: string;
  /** Placeholders with a Load button the gate added (for "Load all images"). */
  askPlaceholders: number;
}

export interface PreviewFragment {
  /**
   * The sanitized nodes, in DOMPurify's inert document (nothing in it loads
   * or runs). Inserting them into the page moves them there as they are.
   */
  fragment: DocumentFragment;
  /** Placeholders with a Load button the gate added (for "Load all images"). */
  askPlaceholders: number;
}

/**
 * Sanitizes the preview's HTML and applies the preview's own changes on the
 * sanitized nodes (see the module comment). Returns the nodes.
 */
export function sanitizePreviewFragment(
  html: string,
  options: PreviewSanitizeOptions
): PreviewFragment {
  const purifier = getPurifier(options.sharedContent);
  // Typed loosely by DOMPurify when the configuration comes from setConfig.
  const fragment = purifier.sanitize(html) as unknown as DocumentFragment | null;
  if (!fragment || typeof fragment === 'string') {
    return { fragment: document.createDocumentFragment(), askPlaceholders: 0 };
  }
  const askPlaceholders = gateExternalResources(
    fragment,
    options.imageLoadMode,
    options.translate
  );
  wrapTables(fragment);
  applyBlockDirectionToTree(fragment);
  return { fragment, askPlaceholders };
}

/** {@link sanitizePreviewFragment}, serialized once at the end. */
export function sanitizePreviewHtml(html: string, options: PreviewSanitizeOptions): PreviewHtml {
  const { fragment, askPlaceholders } = sanitizePreviewFragment(html, options);
  const holder = fragment.ownerDocument.createElement('div');
  holder.append(fragment);
  return { html: holder.innerHTML, askPlaceholders };
}
