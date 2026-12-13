import { requestPreviewRender } from './preview-blocks';
import { revealFolded } from './preview-heading-fold';

/**
 * Scroll a rendered heading into view by its anchor id.
 *
 * Used for in-note `#anchor` links and the outline panel (same MarkdownPreview
 * instance), and for cross-note `note:UUID#anchor` links once the target note
 * has re-rendered (the page consumes a pending anchor in its preview-render
 * callback). Ids are stamped on headings by MarkdownPreview from
 * {@link extractHeadings}, so the `slug` passed here matches a heading's `id`.
 *
 * We compare `element.id` directly (rather than `querySelector('#slug')`) to
 * avoid having to CSS-escape slugs that contain Unicode letters - Polish /
 * German / French / Spanish headings produce ids like `bezpieczeństwo`.
 *
 * A heading inside a folded section (collapsible sections, #582) has no box to
 * scroll to, so the preview is asked to open that section first. A heading not
 * rendered yet (a long note renders in pieces) is asked for the same way.
 *
 * @returns true when a matching heading was found and scrolled.
 */
export function scrollToHeading(container: HTMLElement | null, slug: string): boolean {
  if (!container || !slug) return false;
  let heading = findHeading(container, slug);
  if (!heading) {
    requestPreviewRender(container, slug);
    heading = findHeading(container, slug);
  }
  if (!heading) return false;
  revealFolded(heading);
  heading.scrollIntoView({ block: 'start', behavior: 'smooth' });
  return true;
}

function findHeading(container: HTMLElement, slug: string): HTMLElement | null {
  for (const heading of container.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')) {
    if (heading.id === slug) return heading;
  }
  return null;
}
