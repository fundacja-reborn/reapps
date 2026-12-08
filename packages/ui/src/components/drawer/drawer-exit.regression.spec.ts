import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Regression (2026-12-08, re/task on iOS): after Save in the time drawer the
 * drawer sometimes slid away, popped back up for a moment and vanished again
 * (Safari and the iOS app, not Chrome).
 *
 * vaul's exit animations (slideToBottom, fadeOut) have no fill mode, and
 * bits-ui unmounts the drawer only once animation.finished has resolved. At
 * that moment the drawer stood at its open place again with the overlay fully
 * dark (measured in Chrome: transform "none", overlay opacity 1); whenever
 * WebKit painted a frame before the unmount, that frame showed. The shared
 * stylesheet holds the last exit frame instead, as Radix Presence does.
 */
const css = readFileSync(resolve(__dirname, '../../styles/global.css'), 'utf-8');

describe('drawer exit animation (regression, iOS flash after close)', () => {
	it('holds the closing frame of both the drawer and its overlay', () => {
		const rule = css.match(/([^{}]+)\{\s*animation-fill-mode:\s*forwards;\s*\}/);
		expect(rule, 'no animation-fill-mode: forwards rule in global.css').not.toBeNull();
		// The text before the brace starts with the comment above the rule.
		const prelude = rule?.[1] ?? '';
		const selectors = prelude
			.slice(prelude.lastIndexOf('*/') + 2)
			.split(',')
			.map((s) => s.trim().replace(/"/g, "'"));
		expect(selectors).toContain("[data-vaul-drawer][data-state='closed']");
		expect(selectors).toContain("[data-vaul-overlay][data-state='closed']");
	});

	it('sits at the top level, not in @layer or a media query (vaul ships its CSS unlayered)', () => {
		const at = css.indexOf("[data-vaul-drawer][data-state='closed']");
		expect(at, 'rule not found').toBeGreaterThan(-1);
		const before = css.slice(0, at);
		const depth = [...before].reduce((d, c) => d + (c === '{' ? 1 : c === '}' ? -1 : 0), 0);
		expect(depth, 'the rule sits inside a block').toBe(0);
	});
});
