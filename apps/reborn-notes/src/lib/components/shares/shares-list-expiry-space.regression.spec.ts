import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * "Active shares" list: the expiry date and the relative time after it.
 *
 * Svelte drops whitespace at the start of a block, so
 * `{#if expRel} ({expRel.text}){/if}` rendered "Expires: 2027-01-03(in 7 days)"
 * with no space (seen on the web and in the native apps, 2026-12-27). The
 * space is now part of one expression, which the compiler cannot trim.
 * Source-level: the component pulls in stores and browser-only modules.
 */

const source = readFileSync(resolve(__dirname, 'SharesList.svelte'), 'utf-8');

describe('shares list - space before the relative expiry', () => {
  it('keeps the space and the relative time in one expression', () => {
    expect(source).toContain("{expRel && !expRel.expired ? ` (${expRel.text})` : ''}");
  });

  it('has no inline block that starts with a bare space before its text', () => {
    // A block opening followed on the same line by a space and then text or an
    // expression: the compiler trims that space.
    const offenders = source
      .split('\n')
      .filter((line) => !line.includes('<!--'))
      .filter((line) => /\{(?:#if|:else)[^}]*\} [({\w]/.test(line));
    expect(offenders).toEqual([]);
  });
});
