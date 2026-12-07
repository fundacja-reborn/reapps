import { describe, it, expect, vi } from 'vitest';
import { panelButtonAction, visibleDockPanel, type DockContext } from './side-panel-dock';

/**
 * One dock slot beside the editor (desktop): the outline or the linked notes.
 * Once a panel is docked, the panel buttons choose what the dock shows; the
 * button of the panel in the dock undocks it.
 */

function ctx(overrides: Partial<DockContext> = {}): DockContext {
  return {
    isMobile: false,
    dockedPanel: null,
    dockAvailable: true,
    hasHeadings: () => true,
    ...overrides
  };
}

describe('visibleDockPanel', () => {
  it('shows nothing while no panel is docked', () => {
    expect(visibleDockPanel(ctx())).toBeNull();
  });

  it.each(['outline', 'linked'] as const)('shows the docked %s', (panel) => {
    expect(visibleDockPanel(ctx({ dockedPanel: panel }))).toBe(panel);
  });

  it.each(['outline', 'linked'] as const)(
    'hides the docked %s in the phone layout and while history or no note is open',
    (panel) => {
      expect(visibleDockPanel(ctx({ dockedPanel: panel, isMobile: true }))).toBeNull();
      expect(visibleDockPanel(ctx({ dockedPanel: panel, dockAvailable: false }))).toBeNull();
    }
  );

  it('hides a docked outline for a note without headings', () => {
    expect(visibleDockPanel(ctx({ dockedPanel: 'outline', hasHeadings: () => false }))).toBeNull();
  });

  it('keeps the docked linked notes for a note without links or headings', () => {
    const hasHeadings = vi.fn(() => false);
    expect(visibleDockPanel(ctx({ dockedPanel: 'linked', hasHeadings }))).toBe('linked');
    // The note is not parsed for headings when the outline is not docked.
    expect(hasHeadings).not.toHaveBeenCalled();
  });
});

describe('panelButtonAction', () => {
  it.each(['outline', 'linked'] as const)(
    'opens the %s drawer while nothing is docked',
    (panel) => {
      expect(panelButtonAction(panel, ctx())).toBe('drawer');
    }
  );

  it.each(['outline', 'linked'] as const)('undocks the %s from its own button', (panel) => {
    expect(panelButtonAction(panel, ctx({ dockedPanel: panel }))).toBe('undock');
  });

  it('switches the dock to the other panel instead of opening a drawer over it', () => {
    expect(panelButtonAction('linked', ctx({ dockedPanel: 'outline' }))).toBe('dock');
    expect(panelButtonAction('outline', ctx({ dockedPanel: 'linked' }))).toBe('dock');
  });

  it('brings the dock back from version history instead of undocking', () => {
    const history = { dockAvailable: false };
    expect(panelButtonAction('linked', ctx({ dockedPanel: 'linked', ...history }))).toBe('dock');
    expect(panelButtonAction('outline', ctx({ dockedPanel: 'outline', ...history }))).toBe('dock');
  });

  it('shows the linked notes in the dock on a note where a docked outline hid itself', () => {
    const noHeadings = { dockedPanel: 'outline' as const, hasHeadings: () => false };
    expect(panelButtonAction('linked', ctx(noHeadings))).toBe('dock');
  });

  it('opens the outline drawer for a note without headings, docked or not', () => {
    const hasHeadings = () => false;
    // The dock would vanish at once; the drawer says there are no headings.
    expect(panelButtonAction('outline', ctx({ dockedPanel: 'linked', hasHeadings }))).toBe(
      'drawer'
    );
    expect(panelButtonAction('outline', ctx({ dockedPanel: 'outline', hasHeadings }))).toBe(
      'drawer'
    );
  });

  it.each(['outline', 'linked'] as const)(
    'always opens the %s drawer in the phone layout, whatever is docked',
    (panel) => {
      expect(panelButtonAction(panel, ctx({ isMobile: true, dockedPanel: 'outline' }))).toBe(
        'drawer'
      );
      expect(panelButtonAction(panel, ctx({ isMobile: true, dockedPanel: 'linked' }))).toBe(
        'drawer'
      );
    }
  );
});
