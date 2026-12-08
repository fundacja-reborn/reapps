import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cn } from '../../utils/cn';

/**
 * Regression (2026-12-08, re/notes 1.2.0 on iPad): the side panels (Outline,
 * Linked notes, Version history) hid the top of their header, with the pin and
 * the close button, under the status bar. The native shells draw edge to edge
 * and the app layout puts a brand strip over the status bar, while the sheet
 * started at the top of the screen. Every app header pads the top safe-area
 * inset itself; the side sheets did not.
 *
 * Side sheets now start below `--rn-safe-top` (0 on the web). The mobile
 * sidebar keeps the full height with `top-0`, because its content (icon rail,
 * list header) already pads the inset and would pad it twice.
 */
const sheet = readFileSync(resolve(__dirname, 'sheet-content.svelte'), 'utf-8');
const sidebar = readFileSync(resolve(__dirname, '../sidebar/sidebar.svelte'), 'utf-8');

function variant(side: 'left' | 'right'): string {
	const line = sheet.match(new RegExp(`^\\s*${side}: "([^"]+)",`, 'm'));
	expect(line, `no ${side} variant in sheet-content.svelte`).not.toBeNull();
	return line?.[1] ?? '';
}

describe('side sheets and the top safe-area inset (regression, iPad header under the status bar)', () => {
	for (const side of ['left', 'right'] as const) {
		it(`${side} sheet starts below the top inset and reaches the bottom`, () => {
			const classes = variant(side).split(/\s+/);
			expect(classes).toContain('top-(--rn-safe-top)');
			expect(classes).toContain('bottom-0');
			// Either would put the top edge back at 0 or stretch the sheet past
			// the bottom of the screen by the inset.
			expect(classes).not.toContain('inset-y-0');
			expect(classes).not.toContain('top-0');
			expect(classes).not.toContain('h-full');
		});
	}

	it('the mobile sidebar opts out with top-0, and the merge keeps it', () => {
		const content = sidebar.match(/<Sheet\.Content[^>]*?class="([^"]+)"/s);
		expect(content, 'no Sheet.Content with a class in sidebar.svelte').not.toBeNull();
		const own = content?.[1] ?? '';
		expect(own.split(/\s+/)).toContain('top-0');
		const merged = cn(variant('left'), own).split(/\s+/);
		expect(merged).toContain('top-0');
		expect(merged).not.toContain('top-(--rn-safe-top)');
	});

	it('a sheet that sets no top keeps the safe-area offset after the merge', () => {
		const merged = cn(variant('right'), 'flex w-80 flex-col gap-0 p-0 sm:max-w-sm').split(/\s+/);
		expect(merged).toContain('top-(--rn-safe-top)');
	});
});
