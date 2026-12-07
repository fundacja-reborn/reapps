import type { DockPanel } from '$lib/stores/device-prefs.store';

/**
 * Rules of the desktop dock beside the editor (one slot, see `DockPanel`),
 * kept apart from the page so they can be tested. The page owns the state:
 * the docked panel (device prefs), the drawer flags and version history.
 */

export interface DockContext {
  /** Phone layout: no dock, the panels are always drawers. */
  isMobile: boolean;
  /** The panel docked on this device (`null` = none). */
  dockedPanel: DockPanel | null;
  /** A note is open and version history is closed (history owns the main area). */
  dockAvailable: boolean;
  /**
   * Whether the open note has headings (a docked outline auto-hides without
   * them). A function: parsing runs only when the outline is concerned, not on
   * every keystroke while the linked notes are docked.
   */
  hasHeadings: () => boolean;
}

/** What the dock shows right now, or `null` when it is not on screen. */
export function visibleDockPanel(ctx: DockContext): DockPanel | null {
  if (ctx.isMobile || !ctx.dockAvailable || ctx.dockedPanel === null) return null;
  if (ctx.dockedPanel === 'outline' && !ctx.hasHeadings()) return null;
  return ctx.dockedPanel;
}

/**
 * What a panel's button does (the header toggle, or the note menu entry):
 * - `undock`: the panel is in the dock on screen - a docked panel has no
 *   transient per-note "hide", so its button undocks it;
 * - `dock`: a panel is docked on this device - the dock shows this one
 *   (switching from the other panel, or back from version history). Not for
 *   an outline without headings: the dock would vanish at once, the drawer
 *   says there are none;
 * - `drawer`: no dock (or the phone layout) - the overlay drawer.
 */
export function panelButtonAction(
  panel: DockPanel,
  ctx: DockContext
): 'undock' | 'dock' | 'drawer' {
  if (visibleDockPanel(ctx) === panel) return 'undock';
  if (ctx.isMobile || ctx.dockedPanel === null) return 'drawer';
  if (panel === 'outline' && !ctx.hasHeadings()) return 'drawer';
  return 'dock';
}
