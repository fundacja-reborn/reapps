/**
 * Sanitizing the HTML of the Markdown preview (`MarkdownPreview.svelte`: the
 * owner's preview, version history and the shared note view).
 *
 * marked's output - with the note's own raw HTML in it - goes through a
 * DOMPurify instance of its own and comes back as nodes in DOMPurify's inert
 * scratch document (nothing there loads or runs). Everything the preview adds
 * after sanitizing is done on those nodes:
 *  - the horizontal-scroll wrapper around each table,
 *  - per-block text direction (`dir="auto"`),
 * and the result is serialized once, at the end.
 *
 * Never rewrite sanitized HTML as text (`.replace` on the string). Engines
 * that do not escape `<` / `>` in serialized attribute values (older WebKit,
 * old Android WebView) leave markup-looking text inside an attribute such as a
 * link title, and a text edit that matches it there can close the attribute
 * and turn the rest of the value into real elements (security audit 015, S2).
 */
import DOMPurify, { type DOMPurify as Purifier } from 'dompurify';
import { AUTO_DIR_BLOCKS } from './markdown-to-html';

// `note:UUID` with an optional `#heading-slug` anchor. Group 1 = UUID,
// group 2 = anchor (without the `#`), undefined when there is none.
export const NOTE_LINK_RE =
  /^note:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:#(.+))?$/i;

/** DOMPurify's default URI allowlist plus the app's own `note:` scheme. */
export const PREVIEW_ALLOWED_URI =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|note):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i; // eslint-disable-line no-useless-escape

let purifier: Purifier | null = null;

/**
 * The preview's own DOMPurify instance, created on first use. Its hooks stay
 * on it - the shared default instance (PDF export, the TOC widget) is left
 * without them.
 */
function getPurifier(): Purifier {
  if (purifier) return purifier;
  const instance = DOMPurify(window);
  instance.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A' && NOTE_LINK_RE.test(node.getAttribute('href') || '')) {
      node.setAttribute('data-note-link', 'true');
    }
  });
  purifier = instance;
  return instance;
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

/**
 * Sanitizes the preview's HTML and applies the preview's own changes on the
 * sanitized nodes (see the module comment). Returns the HTML for `{@html}`.
 */
export function sanitizePreviewHtml(html: string): string {
  const fragment = getPurifier().sanitize(html, {
    USE_PROFILES: { html: true, svg: true },
    ALLOWED_URI_REGEXP: PREVIEW_ALLOWED_URI,
    RETURN_DOM_FRAGMENT: true
  });
  if (!fragment) return '';
  wrapTables(fragment);
  applyBlockDirectionToTree(fragment);
  const holder = fragment.ownerDocument.createElement('div');
  holder.append(fragment);
  return holder.innerHTML;
}
