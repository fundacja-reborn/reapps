import { cubicOut } from 'svelte/easing';
import { prefersReducedMotion } from 'svelte/motion';
import { fade, slide, type TransitionConfig } from 'svelte/transition';

/** How long a row added from the quick-add field takes to grow into place. */
export const QUICK_ADD_ROW_IN_MS = 200;

/**
 * Entry of a task row. A row the quick-add field just pinned (quick-add-pins.ts)
 * grows into place while it fades in, so the rows next to it slide instead of
 * jumping. Other rows fade for `fadeMs` (0 = appear at once). No motion when
 * the system asks for reduced motion.
 */
export function taskRowIn(
	node: Element,
	{ pinned, fadeMs = 0 }: { pinned: boolean; fadeMs?: number }
): TransitionConfig {
	if (prefersReducedMotion.current) return { duration: 0 };
	if (!pinned) return fadeMs > 0 ? fade(node, { duration: fadeMs }) : { duration: 0 };

	const grow = slide(node, { duration: QUICK_ADD_ROW_IN_MS, easing: cubicOut });
	return {
		...grow,
		// slide() shows the row almost at once; fade it in over the whole growth.
		css: (t, u) => `${grow.css?.(t, u) ?? ''};opacity: ${t}`
	};
}

/** Scroll behaviour that respects reduced motion. */
export function gentleScroll(): ScrollBehavior {
	return prefersReducedMotion.current ? 'auto' : 'smooth';
}
