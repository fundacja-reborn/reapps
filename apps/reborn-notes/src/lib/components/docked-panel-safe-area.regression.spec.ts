import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * The docked panel (pinned Outline / Linked notes) beside the editor.
 *
 * The native apps draw edge to edge, so the dock card starts under the status
 * bar like <main>. Every header in the app pads the top safe-area inset
 * itself; the dock header did not, and the pinned panel hid its title and
 * unpin button under the status bar (re/notes 1.2.1 TestFlight on iPad,
 * 2026-12-08). Source-level: +page.svelte pulls in browser-only modules.
 */

const page = readFileSync(resolve(__dirname, '../../routes/+page.svelte'), 'utf-8');

function dockHeaderClass(): string {
  const aside = page.indexOf('<aside');
  expect(aside, 'dock <aside> not found').toBeGreaterThan(-1);
  const header = page.slice(aside).match(/<div\s+class="([^"]*border-b[^"]*)"/);
  expect(header, 'dock header <div class="... border-b ..."> not found').not.toBeNull();
  return header![1];
}

describe('docked side panel - top safe-area inset', () => {
  it('pads the header by the top safe-area inset', () => {
    expect(dockHeaderClass()).toContain('pt-[calc(0.75rem+var(--rn-safe-top))]');
  });

  it('does not also set a vertical padding that would override the inset', () => {
    const cls = dockHeaderClass().split(/\s+/);
    expect(cls).not.toContain('py-3');
    expect(cls).not.toContain('pt-3');
  });
});
