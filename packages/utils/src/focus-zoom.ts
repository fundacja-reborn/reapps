/**
 * Safari on iPhone and iPad zooms the page into a text field that takes focus
 * when the field's text is smaller than 16 px, and the page stays zoomed after
 * the keyboard closes (seen 2026-12-08 in re/task: the sidebar search at 12 px,
 * "Add task" at 14 px). A viewport with maximum-scale=1 stops that. Safari
 * ignores the limit for the user's own pinch (since iOS 10, for accessibility),
 * so pinch zoom keeps working there.
 *
 * Only Safari. Chrome, Firefox, Edge and in-app browsers on iOS run WebKit in a
 * WKWebView that applies the limit to pinch zoom too, so there maximum-scale=1
 * would take pinch zoom away from the user (WCAG 1.4.4). They keep zooming into
 * small fields, as before. Android and desktop browsers are not touched.
 *
 * The native shells already ship maximum-scale=1 (app.native.html, made by
 * scripts/gen-native-template.mjs); there this finds the limit and does nothing.
 * Done from the bundle rather than an inline script in app.html, so the CSP and
 * the native template stay as they are. The apps render on the client only, so
 * no field can take focus before this runs.
 */

/** What the check reads from `navigator`. */
export interface FocusZoomNavigator {
  userAgent: string;
  maxTouchPoints: number;
  /** iOS only: true in a web app opened from the Home Screen. */
  standalone?: boolean;
}

/** Tokens that other iOS browsers add to a Safari-like user agent. */
const OTHER_IOS_BROWSER = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|YaBrowser|Ddg\/|DuckDuckGo/;

/**
 * iPhone, iPod touch or iPad. iPadOS Safari reports a Mac by default; a Mac has
 * no touch points, an iPad has five.
 */
export function isIosDevice(nav: FocusZoomNavigator): boolean {
  if (/iPhone|iPad|iPod/.test(nav.userAgent)) return true;
  return /Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1;
}

/**
 * Safari on iOS or iPadOS, including a web app added to the Home Screen (it
 * runs in Safari's own runtime, and its user agent has no `Safari/`).
 */
export function isIosSafari(nav: FocusZoomNavigator): boolean {
  if (!isIosDevice(nav)) return false;
  if (nav.standalone === true) return true;
  const ua = nav.userAgent;
  return /Version\/\d/.test(ua) && /Safari\//.test(ua) && !OTHER_IOS_BROWSER.test(ua);
}

/** The viewport content with maximum-scale=1, unless it sets a maximum scale already. */
export function viewportWithoutFocusZoom(content: string): string {
  if (/(?:^|[\s,;])maximum-scale\s*=/i.test(content)) return content;
  const rest = content.trim();
  return rest ? `${rest}, maximum-scale=1` : 'maximum-scale=1';
}

/**
 * Adds maximum-scale=1 to the page's viewport in Safari on iOS. Returns true
 * when it changed the viewport.
 */
export function preventSafariFocusZoom(
  doc: Document | null = typeof document === 'undefined' ? null : document,
  nav: FocusZoomNavigator | null = typeof navigator === 'undefined' ? null : navigator
): boolean {
  if (!doc || !nav || !isIosSafari(nav)) return false;
  const meta = doc.querySelector('meta[name="viewport"]');
  const content = meta?.getAttribute('content');
  if (!meta || content == null) return false;
  const next = viewportWithoutFocusZoom(content);
  if (next === content) return false;
  meta.setAttribute('content', next);
  return true;
}
