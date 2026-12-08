import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Regression (2026-12-08, Safari on iPhone): a double tap on a header or a field
 * zoomed the whole app in. `touch-action: manipulation` on the root element
 * turns double-tap zoom off for every element below it and keeps panning and
 * pinch zoom (WCAG 1.4.4). The zoom into a focused small field is handled in
 * @reborn/utils (focus-zoom.ts).
 */
const css = readFileSync(resolve(__dirname, 'global.css'), 'utf-8');

describe('double-tap zoom (regression, Safari on iPhone)', () => {
  it('sets touch-action: manipulation on the root element', () => {
    expect(css).toMatch(/(?:^|\n)\s*html\s*\{\s*touch-action:\s*manipulation;\s*\}/);
  });

  it('never blocks pinch zoom for the whole page', () => {
    // `none` or a pan-only value on html or body would take pinch zoom away.
    const rootRules = [...css.matchAll(/(?:^|\n)\s*(?:html|body)\s*\{([^}]*)\}/g)].map((m) => m[1]);
    for (const body of rootRules) {
      const value = /touch-action:\s*([^;]+);/.exec(body)?.[1].trim();
      if (value) expect(['auto', 'manipulation']).toContain(value);
    }
  });
});
