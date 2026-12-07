/**
 * The URL a link in the rendered note opens in a new tab, or null when the
 * preview leaves the click to the browser (a same-origin path, `mailto:`,
 * `tel:`). Note links and in-note anchors are handled before this is asked.
 *
 * Every link that resolves to another origin opens in a new tab - also one
 * written without a scheme (`//host/path`) or with backslashes, which the URL
 * parser resolves to another host just the same (security audit 015, O89).
 * Before, only links starting with `http://` / `https://` did, and the others
 * replaced the page in the current tab. A link written with its scheme still
 * opens in a new tab when it points at this origin, as before.
 */
export function newTabLinkUrl(href: string, pageUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(href, pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.origin !== new URL(pageUrl).origin || /^\s*https?:/i.test(href)) return url.href;
  return null;
}
